/**
 * Deposit quote helpers (quote before PIN, API 2.2.1).
 *
 * The quote comes from POST /payment/crypto/deposit/initiate without a PIN:
 *   data: { intentId, expiresAtUtc, amountToPayLocal, localCurrency,
 *     estimatedNetCryptoAmount, coin, chain,
 *     feeBreakdown: { providerRate, grossAmountUsd,
 *       fees: [{ code, label, amount, currency, amountLocal }],
 *       totalFeesLocal, youReceive, coin } }
 */

/**
 * expiresAtUtc comes as "2026-12-17T03:15:00", with no "Z". JavaScript reads
 * that as the server's local time, so mark it UTC first. A value that
 * already has Z or an offset is left alone. Returns an ISO string, or null.
 */
export function utcIso(value) {
  if (!value) return null;
  const s = String(value).trim();
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(s);
  const t = Date.parse(hasZone ? s : `${s}Z`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** "04:15 AM" in Lagos time, or "" when the time is missing or bad. */
export function lagosTime(value) {
  const iso = utcIso(value);
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("en-NG", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "Africa/Lagos",
  });
}

const has = (v) => v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v));

/** ₦145,000 or ₦728.40: whole numbers without decimals, else two. */
export function naira(v, { fixed = false } = {}) {
  const n = Number(v);
  const whole = Number.isInteger(n) && !fixed;
  return `₦${n.toLocaleString("en-US", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/** What the customer is credited: the API's figure, never recomputed. */
export function youReceive(d = {}) {
  const fb = d.feeBreakdown || {};
  return has(d.estimatedNetCryptoAmount) ? d.estimatedNetCryptoAmount : fb.youReceive;
}

/**
 * The VIXA fee only, as { amount, currency, amountLocal }, or null.
 *
 * API 2.2.2: the VIXA fee is the feeBreakdown line coded VIXA_FEE (in USD,
 * with amountLocal in naira; YellowCard collects it for VIXA). Before 2.2.2
 * that line was PROVIDER_PARTNER and a separate VIXA_DEPOSIT line carried
 * VIXA's own fee in the coin. VIXA_DEPOSIT is now sent only if that fee is
 * set above 0, and the top-level vixaFee is 0, so a zero is never shown as
 * the fee.
 */
export function vixaFee(d = {}) {
  const fees = Array.isArray(d.feeBreakdown?.fees) ? d.feeBreakdown.fees : [];
  const byCode = (code) => fees.find((x) => String(x?.code || "").toUpperCase() === code);
  const positive = (v) => has(v) && Number(v) > 0;
  const coin = d.coin || d.feeBreakdown?.coin || "";

  for (const code of ["VIXA_FEE", "VIXA_DEPOSIT"]) {
    const f = byCode(code);
    if (f && positive(f.amount)) {
      return {
        amount: f.amount,
        currency: f.currency || coin,
        amountLocal: has(f.amountLocal) ? f.amountLocal : null,
      };
    }
  }
  if (positive(d.vixaFee)) return { amount: d.vixaFee, currency: coin, amountLocal: null };
  return null;
}

/**
 * The quote card, in the product's simple layout:
 *
 *   💱 *Deposit Quote*
 *
 *   You pay: ₦145,000
 *   You'll receive: 93.16757406 USDT
 *   Fee: 0.96 USD (₦1,456.80)
 *   Rate: 1 USDT ≈ ₦1,518
 *
 *   ⏳ Quote valid until: 04:15 am (Lagos time)
 *
 * "Fee" is the VIXA fee only. YellowCard's fees and the fee total are left
 * out for now (product decision); feeBreakdown still carries them. The
 * rate is the quote's own quotedUnitPrice (naira per coin). Every figure
 * comes from the response, and lines with no value are dropped.
 */
export function buildDepositQuoteText(d = {}) {
  const coin = d.coin || d.feeBreakdown?.coin || "";
  const lines = [];

  if (has(d.amountToPayLocal)) lines.push(`You pay: ${naira(d.amountToPayLocal)}`);

  const receive = youReceive(d);
  if (has(receive)) lines.push(`You'll receive: ${coinAmount(receive)} ${coin}`.trim());

  const fee = vixaFee(d);
  if (fee) {
    const local = fee.amountLocal !== null ? ` (${naira(fee.amountLocal, { fixed: true })})` : "";
    lines.push(`Fee: ${coinAmount(fee.amount)} ${fee.currency}`.trim() + local);
  }

  if (Number(d.quotedUnitPrice) > 0 && coin) {
    const rate = Number(d.quotedUnitPrice).toLocaleString("en-US", { maximumFractionDigits: 0 });
    lines.push(`Rate: 1 ${coin} ≈ ₦${rate}`);
  }

  let text = `💱 *Deposit Quote*\n\n${lines.join("\n") || "Your quote is ready."}`;
  const until = lagosTime(d.expiresAtUtc);
  if (until) text += `\n\n⏳ Quote valid until: ${until} (Lagos time)`;
  return text;
}

/** A coin amount as the API gives it: up to 8 decimals, no padding. */
function coinAmount(v) {
  return Number(v).toLocaleString("en-US", { maximumFractionDigits: 8 });
}

/** The backend's message from an error body, or "" for transport strings. */
function apiMessage(error) {
  if (!error || typeof error !== "object") return "";
  return String(error.message || error.title || "").trim();
}

/**
 * What to do with an authorize refusal:
 *   "pin"      wrong, missing or badly formatted PIN -> ask again
 *   "expired"  quote past expiresAtUtc or deposit failed -> new quote
 *   "notFound" 404, not this customer's deposit -> start again
 *   "other"    anything else
 */
export function classifyAuthorizeError(status, error) {
  const m = apiMessage(error);
  if (status === 404 || /deposit not found/i.test(m)) return "notFound";
  if (/expired|start a new deposit/i.test(m)) return "expired";
  // Validation errors come as { errors: { pin: [...] } } (or "Pin").
  const errs = error && typeof error === "object" ? error.errors : null;
  const pinError = errs && Object.keys(errs).some((k) => k.toLowerCase() === "pin");
  if (/invalid pin/i.test(m) || pinError) return "pin";
  return "other";
}

/**
 * A message fit for the customer. The backend's own text is shown, without
 * the "Some error occured:" prefix; transport errors (timeouts, network)
 * get a generic line instead of raw text.
 */
export function depositErrorMessage(error, fallback = "Something went wrong with your deposit. Please try again.") {
  const m = apiMessage(error).replace(/^some error occ?urr?ed:\s*/i, "");
  return m || fallback;
}
