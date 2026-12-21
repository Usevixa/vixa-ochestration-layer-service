// node tests/withdrawalQuote.unit.mjs
import {
  buildWithdrawalQuoteText,
  isQuoteExpiredError,
  isWithdrawalQuoteStale,
  withdrawalFeeLine,
} from "../src/utils/withdrawalQuote.js";

let failed = 0;
const check = (label, ok, got) => {
  if (!ok) failed++;
  console.log(`${ok ? "✅" : "❌"} ${label}${ok ? "" : "\n   GOT: " + JSON.stringify(got)}`);
};

const ok = buildWithdrawalQuoteText({
  quoteId: 1, coin: "USDT", chain: "solana", coinAmount: 50, totalFees: 0.5,
  estimatedFiat: 75000, fiatCurrency: "NGN", rate: 1500, hasEnoughBalance: true,
});
check("shows network from quote chain", /Network: Solana \(SPL\)/.test(ok), ok);
check("shows you send (coinAmount)", /You send: 50 USDT/.test(ok), ok);
check("asks to proceed", /Do you want to proceed\?/.test(ok), ok);
check("no undefined", !/undefined/.test(ok), ok);

const swap = buildWithdrawalQuoteText({ coin: "SOL", chain: "solana", coinAmount: 0.5, usdtEquivalent: 70.12 });
check("swap line for non-USDT", /Swapped to: ≈ 70.12 USDT/.test(swap), swap);

const short = buildWithdrawalQuoteText(
  { coin: "USDT", chain: "solana", coinAmount: 60, hasEnoughBalance: false, shortfall: 10, availableBalance: 50 },
  { ask: false },
);
check("shortfall line", /Not enough balance on Solana \(SPL\)\. You're short by 10 USDT\. Available: 50 USDT\./.test(short), short);
check("shortfall doesn't ask to proceed", !/proceed/.test(short), short);

const noChain = buildWithdrawalQuoteText({ coin: "USDT", totalDebit: 5 }, { network: "polygon" });
check("falls back to session network + old field", /Network: Polygon \(POS\)/.test(noChain) && /You send: 5 USDT/.test(noChain), noChain);

// Simple layout, VIXA fee only (product decision), from a dev quote.
const dev = buildWithdrawalQuoteText({
  coin: "USDT", coinAmount: 2, chain: "polygon", hasEnoughBalance: true,
  networkFee: 0.041795, vixaFee: 0.02, providerFee: 0.07, providerFeeLocal: 103.36, totalFees: 0.131795,
  estimatedFiat: 2758.4, fiatCurrency: "NGN", rate: 1476.5, quoteExpiresAt: "2026-12-21T12:17:00Z",
});
check("exact simple layout",
  dev ===
    "📊 *Withdrawal Quote*\n\nYou send: 2 USDT\nYou'll receive: ≈ ₦2,758.40\nFee: 0.02 USDT\nRate: 1 USDT ≈ ₦1,477\nNetwork: Polygon (POS)" +
      "\n\n⏳ Quote valid until: 01:17 pm (Lagos time)\n\nDo you want to proceed?",
  dev);
check("network, YellowCard and total fees hidden", !/Network fee|YellowCard|Total|payout/i.test(dev), dev);

const otherFiat = buildWithdrawalQuoteText({ coin: "USDT", coinAmount: 10, estimatedFiat: 1234.5, fiatCurrency: "GHS", rate: 12.34 });
check("other currency keeps its code", /You'll receive: ≈ 1,234.5 GHS/.test(otherFiat) && /Rate: 1 USDT ≈ 12 GHS/.test(otherFiat), otherFiat);

const noFee = buildWithdrawalQuoteText({ coin: "USDT", coinAmount: 5, vixaFee: 0, totalFees: 0.05 });
check("VIXA fee 0 → no Fee line", !/Fee:/.test(noFee), noFee);
const swapped = buildWithdrawalQuoteText({ coin: "SOL", coinAmount: 0.5, usdtEquivalent: 70.12, vixaFee: 0.7 });
check("swapped coin: fee in USDT", /Fee: 0.7 USDT/.test(swapped), swapped);

// Receipt uses the same line.
check("receipt fee line", withdrawalFeeLine({ vixaFee: 0.02, networkFee: 0.04, providerFee: 0.07 }, "USDT") === "Fee: 0.02 USDT",
  withdrawalFeeLine({ vixaFee: 0.02 }, "USDT"));
check("receipt with no VIXA fee → no line", withdrawalFeeLine({}, "USDT") === null, withdrawalFeeLine({}, "USDT"));

// Execute errors that a fresh quote fixes.
check("expired/used → refresh", isQuoteExpiredError({ message: "This quote has expired or has already been used. Get a new quote." }), "");
check("mismatch → refresh", isQuoteExpiredError({ message: "The coin, chain and amount do not match this quote. Get a new quote." }), "");
check("invalid PIN → not refresh", !isQuoteExpiredError({ message: "Invalid PIN" }), "");
check("transport string → not refresh", !isQuoteExpiredError("timeout of 30000ms exceeded"), "");
check("null → not refresh", !isQuoteExpiredError(null), "");

// Stale check before the PIN.
const now = Date.parse("2026-11-26T10:00:00Z");
const old = now - 5 * 60_000;
check("expired → stale", isWithdrawalQuoteStale({ quoteExpiresAt: "2026-11-26T09:59:00Z", quoteFetchedAt: old }, now), "");
check("20s left → stale", isWithdrawalQuoteStale({ quoteExpiresAt: "2026-11-26T10:00:20Z", quoteFetchedAt: old }, now), "");
check("2 min left → fresh", !isWithdrawalQuoteStale({ quoteExpiresAt: "2026-11-26T10:02:00Z", quoteFetchedAt: old }, now), "");
check("no expiry → not stale", !isWithdrawalQuoteStale({ quoteFetchedAt: old }, now), "");
check("just fetched → never stale (clock skew)", !isWithdrawalQuoteStale({ quoteExpiresAt: "2026-11-26T09:59:00Z", quoteFetchedAt: now - 5_000 }, now), "");

console.log(`\n${failed ? "some" : "all"} checks: ${failed} failed`);
process.exit(failed ? 1 : 0);
