// node tests/depositQuote.unit.mjs
import {
  utcIso,
  lagosTime,
  buildDepositQuoteText,
  classifyAuthorizeError,
  depositErrorMessage,
  youReceive,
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
  estimatedNetCryptoAmount: 93.16757406,
  coin: "USDT",
  chain: "SOLANA",
  feeBreakdown: {
    providerRate: 1517.5,
    fees: [
      { code: "PROVIDER_SERVICE", label: "YellowCard service fee", amount: 0.48, currency: "USD", amountLocal: 728.4 },
      { code: "PROVIDER_NETWORK", label: "YellowCard network fee", amount: 0, currency: "USD", amountLocal: 0 },
      { code: "PROVIDER_PARTNER", label: "YellowCard partner fee", amount: 0.96, currency: "USD", amountLocal: 1456.8 },
      { code: "VIXA_DEPOSIT", label: "VIXA deposit fee", amount: 0.94108661, currency: "USDT", amountLocal: 1428.12 },
    ],
    totalFeesLocal: 3613.32,
    youReceive: 93.16757406,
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
check("you pay", card.includes("You pay: *₦145,000*"), card);
check("rate", card.includes("Rate: 1 USD = ₦1,517.50"), card);
check("service fee line", card.includes("YellowCard service fee: 0.48 USD (₦728.40)"), card);
check("zero fee line kept", card.includes("YellowCard network fee: 0.00 USD (₦0.00)"), card);
check("partner fee line", card.includes("YellowCard partner fee: 0.96 USD (₦1,456.80)"), card);
check("vixa fee line", card.includes("VIXA deposit fee: 0.94108661 USDT (₦1,428.12)"), card);
check("total fees", card.includes("Total fees: ₦3,613.32"), card);
check("you will receive", card.includes("You will receive: *93.16757406 USDT*"), card);
check("valid until in Lagos time", /Quote valid until: 04:15 .* \(Lagos time\)/i.test(card), card);
check("no bank details", !/bank|account|reference/i.test(card), card);

// Fee lines are looped, not hard-coded: a fifth fee shows up.
const extra = structuredClone(quote);
extra.feeBreakdown.fees.push({ label: "New fee", amount: 0.1, currency: "USD", amountLocal: 151.75 });
check("new fee line shown", buildDepositQuoteText(extra).includes("New fee: 0.10 USD (₦151.75)"), "");

// Missing pieces drop their lines instead of printing "undefined".
const thin = buildDepositQuoteText({ amountToPayLocal: 5000, estimatedNetCryptoAmount: 3.1, coin: "USDT" });
check("thin quote has no undefined", !/undefined|NaN/.test(thin), thin);
check("thin quote shows receive", thin.includes("You will receive: *3.10 USDT*"), thin);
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
