// node tests/depositQuote.unit.mjs
import {
  utcIso,
  lagosTime,
  buildDepositQuoteText,
  classifyAuthorizeError,
  depositErrorMessage,
  youReceive,
  vixaFee,
} from "../src/utils/depositQuote.js";

let failed = 0;
const check = (label, ok, got) => {
  if (!ok) failed++;
  console.log(`${ok ? "✅" : "❌"} ${label}${ok ? "" : "  GOT " + JSON.stringify(got)}`);
};

// The backend guide's example (prod deposit 116).
const quote = {
  intentId: 116,
  reference: null,
  expiresAtUtc: "2026-12-17T03:15:00",
  bankName: null,
  accountNumber: null,
  accountName: null,
  amountToPayLocal: 145000,
  localCurrency: "NGN",
  quotedUnitPrice: 1517.52159667,
  vixaFee: 0,
  estimatedNetCryptoAmount: 94.10866067,
  coin: "USDT",
  chain: "SOLANA",
  feeBreakdown: {
    providerRate: 1517.5,
    fees: [
      { code: "PROVIDER_SERVICE", label: "YellowCard service fee", amount: 0.48, currency: "USD", amountLocal: 728.4 },
      { code: "PROVIDER_NETWORK", label: "YellowCard network fee", amount: 0, currency: "USD", amountLocal: 0 },
      { code: "VIXA_FEE", label: "VIXA fee", amount: 0.96, currency: "USD", amountLocal: 1456.8 },
    ],
    totalFeesLocal: 2185.2,
    youReceive: 94.10866067,
    coin: "USDT",
  },
};

// expiresAtUtc has no "Z": it must still be read as UTC.
check("no Z read as UTC", utcIso("2026-12-17T03:15:00") === "2026-12-17T03:15:00.000Z", utcIso("2026-12-17T03:15:00"));
check("Z kept", utcIso("2026-12-17T03:15:00Z") === "2026-12-17T03:15:00.000Z", utcIso("2026-12-17T03:15:00Z"));
check("offset kept", utcIso("2026-12-17T04:15:00+01:00") === "2026-12-17T03:15:00.000Z", utcIso("2026-12-17T04:15:00+01:00"));
check("bad → null", utcIso("soon") === null && utcIso(null) === null, "");
check("03:15 UTC is 04:15 Lagos", /^04:15/.test(lagosTime("2026-12-17T03:15:00")), lagosTime("2026-12-17T03:15:00"));

const card = buildDepositQuoteText(quote);
check("exact simple layout",
  card ===
    "💱 *Deposit Quote*\n\nYou pay: ₦145,000\nYou'll receive: 94.10866067 USDT\nFee: 0.96 USD (₦1,456.80)\nRate: 1 USDT ≈ ₦1,518" +
      `\n\n⏳ Quote valid until: ${lagosTime("2026-12-17T03:15:00")} (Lagos time)`,
  card);
check("valid until is 04:15 Lagos", /valid until: 04:15/i.test(card), card);
check("YellowCard fees hidden", !/YellowCard|partner|network fee|service fee/i.test(card), card);
check("no fee total", !/total/i.test(card), card);
check("no bank details", !/bank|account|reference/i.test(card), card);

// Fee is the VIXA fee only (API 2.2.2: the VIXA_FEE line, in USD with naira).
check("fee by VIXA_FEE code", JSON.stringify(vixaFee(quote)) === '{"amount":0.96,"currency":"USD","amountLocal":1456.8}', vixaFee(quote));
check("vixaFee 0 is never shown as the fee", !/Fee: 0 /.test(card), card);
const noVixaLine = { ...quote, feeBreakdown: { ...quote.feeBreakdown, fees: quote.feeBreakdown.fees.filter((f) => f.code !== "VIXA_FEE") } };
check("no VIXA line and vixaFee 0 → no Fee line", !/Fee:/.test(buildDepositQuoteText(noVixaLine)), buildDepositQuoteText(noVixaLine));
// 2.2.1 shape (still possible on prod until 2.2.2 ships): VIXA_DEPOSIT in the coin.
const v221 = {
  coin: "USDT", vixaFee: 0.94108661,
  feeBreakdown: { fees: [
    { code: "PROVIDER_PARTNER", label: "YellowCard partner fee", amount: 0.96, currency: "USD", amountLocal: 1456.8 },
    { code: "VIXA_DEPOSIT", label: "VIXA deposit fee", amount: 0.94108661, currency: "USDT", amountLocal: 1428.12 },
  ] },
};
check("2.2.1: VIXA_DEPOSIT still read", JSON.stringify(vixaFee(v221)) === '{"amount":0.94108661,"currency":"USDT","amountLocal":1428.12}', vixaFee(v221));
check("2.2.1: card line", buildDepositQuoteText(v221).includes("Fee: 0.94108661 USDT (₦1,428.12)"), buildDepositQuoteText(v221));
const noCode = { coin: "USDT", vixaFee: 0.5, feeBreakdown: { fees: [{ code: "PROVIDER_SERVICE", amount: 0.48, currency: "USD" }] } };
check("fee falls back to vixaFee above 0", JSON.stringify(vixaFee(noCode)) === '{"amount":0.5,"currency":"USDT","amountLocal":null}', vixaFee(noCode));
check("no fee → no Fee line", !/Fee:/.test(buildDepositQuoteText({ amountToPayLocal: 1, coin: "USDT" })), "");

// Missing pieces drop their lines instead of printing "undefined".
const thin = buildDepositQuoteText({ amountToPayLocal: 5000, estimatedNetCryptoAmount: 3.1, coin: "USDT" });
check("thin quote has no undefined", !/undefined|NaN/.test(thin), thin);
check("thin quote shows receive", thin.includes("You'll receive: 3.1 USDT"), thin);
check("thin quote has no rate", !/Rate/.test(thin), thin);
check("youReceive falls back to feeBreakdown", youReceive({ feeBreakdown: { youReceive: 7 } }) === 7, "");

// Authorize refusals (backend guide, section 7).
check("wrong PIN", classifyAuthorizeError(400, { success: false, message: "Invalid PIN." }) === "pin", "");
check("PIN validation", classifyAuthorizeError(400, { title: "One or more validation errors occurred.", errors: { Pin: ["PIN must be 4-6 digits."] } }) === "pin", "");
check("expired", classifyAuthorizeError(400, { success: false, message: "This quote has expired. Start a new deposit." }) === "expired", "");
check("not found", classifyAuthorizeError(404, { success: false, message: "Deposit not found." }) === "notFound", "");
check("other", classifyAuthorizeError(500, { message: "Boom" }) === "other", "");
check("transport string is other", classifyAuthorizeError(null, "timeout of 30000ms exceeded") === "other", "");

check("prefix stripped",
  depositErrorMessage({ message: "Some error occured: We could not get a price for this deposit right now. Please try again." }) ===
    "We could not get a price for this deposit right now. Please try again.",
  depositErrorMessage({ message: "Some error occured: We could not get a price…" }));
check("transport string → generic", depositErrorMessage("connect ECONNREFUSED") === "Something went wrong with your deposit. Please try again.", "");
check("custom fallback", depositErrorMessage(null, "X") === "X", "");

console.log(`\n${failed ? "some" : "all"} checks: ${failed} failed`);
process.exit(failed ? 1 : 0);
