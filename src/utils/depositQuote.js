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

/** 0.48, 0.00, 0.94108661: at least two decimals, at most eight. */
export function fiatOrCoin(v) {
  return Number(v).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 8,
  });
}

/** What the customer is credited: the API's figure, never recomputed. */
export function youReceive(d = {}) {
  const fb = d.feeBreakdown || {};
  return has(d.estimatedNetCryptoAmount) ? d.estimatedNetCryptoAmount : fb.youReceive;
}

/**
 * The quote card. Every figure comes from the response; fee lines loop over
 * feeBreakdown.fees (the list can change). Lines with no value are dropped
 * instead of printing "undefined".
 */
export function buildDepositQuoteText(d = {}) {
  const fb = d.feeBreakdown || {};
  const coin = d.coin || fb.coin || "";
  const lines = [];

  if (has(d.amountToPayLocal)) lines.push(`You pay: *${naira(d.amountToPayLocal)}*`);
  if (has(fb.providerRate)) lines.push(`Rate: 1 USD = ${naira(fb.providerRate, { fixed: true })}`);

  const fees = Array.isArray(fb.fees) ? fb.fees.filter((f) => f && f.label) : [];
  if (fees.length) {
    lines.push("", "*Fees*");
    for (const f of fees) {
      const amt = has(f.amount) ? `${fiatOrCoin(f.amount)} ${f.currency || ""}`.trim() : "";
      const local = has(f.amountLocal) ? naira(f.amountLocal, { fixed: true }) : "";
      const value = amt && local ? `${amt} (${local})` : amt || local;
      if (value) lines.push(`${f.label}: ${value}`);
    }
  }
  if (has(fb.totalFeesLocal)) lines.push(`Total fees: ${naira(fb.totalFeesLocal, { fixed: true })}`);

  const receive = youReceive(d);
  if (has(receive)) lines.push("", `You will receive: *${fiatOrCoin(receive)} ${coin}*`.trim());

  const until = lagosTime(d.expiresAtUtc);
  if (until) lines.push(`Quote valid until: ${until} (Lagos time)`);

  return `📊 *Deposit Quote*\n\n${lines.join("\n")}`;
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
