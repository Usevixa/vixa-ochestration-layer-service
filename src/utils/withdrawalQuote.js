import { chainLabel } from "./chainNames.js";
import { isQuoteExpiredError, isQuoteStale } from "./quoteExpiry.js";

/**
 * Quote message for POST /withdrawal/quote. Response `data`:
 *   { quoteId, coin, chain, coinAmount, availableBalance, hasEnoughBalance,
 *     shortfall, usdtEquivalent, swapRate, networkFee, vixaFee, providerFee,
 *     providerFeeLocal, totalFees, finalUsdtAmount, rate, estimatedFiat,
 *     fiatCurrency, quoteExpiresAt }
 *
 * Same simple layout as the deposit quote (product decision):
 *
 *   📊 *Withdrawal Quote*
 *
 *   You send: 2 USDT
 *   You'll receive: ≈ ₦2,758.40
 *   Fee: 0.02 USDT
 *   Rate: 1 USDT ≈ ₦1,477
 *   Network: Polygon (POS)
 *
 *   ⏳ Quote valid until: 01:17 pm (Lagos time)
 *
 * "Fee" is the VIXA fee only. The network fee, YellowCard's payout fee and
 * the fee total are left out for now; the response still carries them, and
 * "You'll receive" (estimatedFiat) is already after every fee. Older field
 * names (totalDebit, expiresAt) are still read. Missing fields drop their
 * line instead of printing "undefined".
 */
export function buildWithdrawalQuoteText(q = {}, { network, ask = true } = {}) {
  const has = (v) => v !== undefined && v !== null && v !== "";
  const coin = q.coin || "";
  const fiat = q.fiatCurrency || "";
  // toFixed(8) trims float noise (0.016 + 0.025564 = 0.041564000000000005).
  const crypto = (v) => Number(Number(v).toFixed(8));

  const lines = [];
  const sending = has(q.coinAmount) ? q.coinAmount : q.totalDebit;
  if (has(sending)) lines.push(`You send: ${crypto(sending)} ${coin}`.trim());

  if (has(q.estimatedFiat)) lines.push(`You'll receive: ≈ ${fiatMoney(q.estimatedFiat, fiat)}`);

  // A coin swapped to USDT first is charged its fees in USDT.
  const feeCoin =
    coin && coin.toUpperCase() !== "USDT" && has(q.usdtEquivalent) ? "USDT" : coin;
  const fee = withdrawalFeeLine(q, feeCoin);
  if (fee) lines.push(fee);

  if (Number(q.rate) > 0 && coin) {
    lines.push(`Rate: 1 ${coin} ≈ ${fiatMoney(q.rate, fiat, { whole: true })}`);
  }

  const chain = q.chain || network;
  if (chain) lines.push(`Network: ${chainLabel(chain)}`);

  // Coin + chain with no custody wallet: the backend swaps to USDT first.
  if (coin && coin.toUpperCase() !== "USDT" && has(q.usdtEquivalent)) {
    lines.push(`Swapped to: ≈ ${crypto(q.usdtEquivalent)} USDT`);
  }

  if (q.hasEnoughBalance === false) {
    const where = chain ? ` on ${chainLabel(chain)}` : "";
    const by = has(q.shortfall) ? ` You're short by ${crypto(q.shortfall)} ${coin}.` : "";
    const bal = has(q.availableBalance)
      ? ` Available: ${crypto(q.availableBalance)} ${coin}.`
      : "";
    lines.push("", `⚠️ Not enough balance${where}.${by}${bal}`);
  }

  if (!lines.length) lines.push("Your quote is ready.");

  let text = `📊 *Withdrawal Quote*\n\n${lines.join("\n")}`;

  const expiresAt = q.quoteExpiresAt || q.expiresAt;
  if (has(expiresAt)) {
    const expiry = new Date(expiresAt);
    if (!isNaN(expiry)) {
      const until = expiry.toLocaleTimeString("en-NG", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
        timeZone: "Africa/Lagos",
      });
      text += `\n\n⏳ Quote valid until: ${until} (Lagos time)`;
    }
  }

  return ask ? `${text}\n\nDo you want to proceed?` : text;
}

/**
 * ₦2,758.40 for naira (two decimals), "1,234.5 GHS" for other currencies.
 * `whole`: rounded to a whole number (for the rate), as on the deposit card.
 */
function fiatMoney(v, fiat, { whole = false } = {}) {
  const n = Number(v);
  const fmt = whole
    ? { maximumFractionDigits: 0 }
    : fiat === "NGN"
      ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
      : { maximumFractionDigits: 2 };
  const amount = n.toLocaleString("en-US", fmt);
  return fiat === "NGN" ? `₦${amount}` : `${amount} ${fiat}`.trim();
}

/**
 * "Fee: 0.02 USDT": the VIXA fee only, for the quote and the "Withdrawal
 * Submitted" receipt, so the two always match. null when there is no VIXA
 * fee above 0.
 */
export function withdrawalFeeLine(r = {}, feeCoin = "") {
  const v = Number(r?.vixaFee);
  if (r?.vixaFee === null || r?.vixaFee === undefined || r?.vixaFee === "" || !(v > 0)) return null;
  return `Fee: ${Number(v.toFixed(8))} ${feeCoin}`.trim();
}

export { isQuoteExpiredError };

/** isQuoteStale for the withdraw session ({ quoteExpiresAt, quoteFetchedAt }). */
export function isWithdrawalQuoteStale(w = {}, now = Date.now()) {
  return isQuoteStale(w.quoteExpiresAt, w.quoteFetchedAt, now);
}
