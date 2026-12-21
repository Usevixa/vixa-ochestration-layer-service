// node tests/withdrawalQuote.unit.mjs
import {
  buildWithdrawalQuoteText,
  isQuoteExpiredError,
  isWithdrawalQuoteStale,
  withdrawalFeeLines,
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
check("shows withdrawing (coinAmount)", /Withdrawing: 50 USDT/.test(ok), ok);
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
check("falls back to session network + old field", /Network: Polygon \(POS\)/.test(noChain) && /Withdrawing: 5 USDT/.test(noChain), noChain);

// API 2.2.2: one line per fee, YellowCard payout fee included (dev, 19 Dec, quote 39).
const q39 = buildWithdrawalQuoteText({
  coin: "USDT", coinAmount: 3.228115, availableBalance: 3.22811574, hasEnoughBalance: true, shortfall: 0,
  usdtEquivalent: 3.228115, swapRate: null, networkFee: 0.025322, vixaFee: 0.03228115, totalFees: 0.12760315,
  finalUsdtAmount: 3.10051185, rate: 1483, estimatedFiat: 4598.06, fiatCurrency: "NGN",
  quoteExpiresAt: "2026-12-19T03:25:45.9701721Z", quoteId: 39, chain: "solana", providerFee: 0.07, providerFeeLocal: 103.81,
});
check("2.2.2 fee lines in order",
  q39.includes("Network fee: 0.025322 USDT\nVIXA fee: 0.03228115 USDT\nYellowCard payout fee: 0.07 USDT (₦103.81)\nTotal fees: 0.12760315 USDT"),
  q39);
check("2.2.2 total is the backend's, not re-added", /Total fees: 0.12760315 USDT/.test(q39), q39);
check("2.2.2 receive after fees", /You'll receive: ≈ 4,598.06 NGN/.test(q39), q39);
check("no old single Fees line", !/^Fees:/m.test(q39), q39);

const oldQuote = buildWithdrawalQuoteText({ coin: "USDT", coinAmount: 5, networkFee: 0.02, vixaFee: 0.05, totalFees: 0.07 });
check("no payout fee → no payout line", !/YellowCard/.test(oldQuote) && /Total fees: 0.07 USDT/.test(oldQuote), oldQuote);
const totalOnly = buildWithdrawalQuoteText({ coin: "USDT", coinAmount: 50, totalFees: 0.5 });
check("only a total → just the total", /Total fees: 0.5 USDT/.test(totalOnly) && !/Network fee|VIXA fee/.test(totalOnly), totalOnly);
const swapped = buildWithdrawalQuoteText({ coin: "SOL", coinAmount: 0.5, usdtEquivalent: 70.12, networkFee: 0.02, vixaFee: 0.7, providerFee: 0.07, totalFees: 0.79 });
check("swapped coin: fees in USDT", /VIXA fee: 0.7 USDT/.test(swapped) && /Total fees: 0.79 USDT/.test(swapped), swapped);

// Receipt (execute response has no totalFees: the lines are added up).
const receipt = withdrawalFeeLines({ coin: "USDT", networkFee: 0.025322, vixaFee: 0.03228115, providerFee: 0.07 }, "USDT").join("\n");
check("receipt includes payout fee, total matches quote",
  receipt === "Network fee: 0.025322 USDT\nVIXA fee: 0.03228115 USDT\nYellowCard payout fee: 0.07 USDT\nTotal fees: 0.12760315 USDT",
  receipt);
check("receipt with no fees → no lines", withdrawalFeeLines({}, "USDT").length === 0, withdrawalFeeLines({}, "USDT"));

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
