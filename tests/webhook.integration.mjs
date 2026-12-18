/**
 * End-to-end test of the REAL webhook route.
 *
 * IMPORTANT: every import here is DYNAMIC and happens after the env is
 * rewritten. Static `import` statements are hoisted and would run before these
 * assignments, which would let the test hit production. Do not "tidy" these
 * back into top-level imports.
 *
 *   WHATSAPP_TOKEN unset      -> sendWhatsApp takes its [MOCK send] branch
 *   VIXA_API_BASE  -> dead port -> no request reaches api.usevixa.com
 */
process.env.WHATSAPP_TOKEN = "";
delete process.env.WHATSAPP_TOKEN;
process.env.VIXA_API_BASE = "http://127.0.0.1:9";
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";

const express = (await import("express")).default;
const router = (await import("../src/routes/webhook.js")).default;
const { updateSession, getSession } = await import(
  "../src/services/session.service.js"
);

// Fail loudly if the guard above ever stops working.
if (process.env.WHATSAPP_TOKEN) throw new Error("WHATSAPP_TOKEN still set!");

const sent = [];
const errors = [];
const realLog = console.log;
const realError = console.error;

console.log = (...a) => {
  const s = a.map(String).join(" ");
  if (s.startsWith("[MOCK send]")) sent.push(a[2]);
  if (s.startsWith("[MOCK ITEM FLOW]")) sent.push("<item-selection flow sent>");
  if (s.startsWith("[MOCK DEPOSIT ASSET FLOW]")) sent.push("<deposit asset flow sent>");
  if (s.startsWith("[MOCK WITHDRAW ASSET FLOW]")) sent.push("<withdraw asset flow sent>");
  if (s.startsWith("[MOCK PIN FLOW]")) sent.push("<PIN flow sent: " + s.split("context:")[1]?.trim() + ">");
  if (s.startsWith("[MOCK FLOW]")) sent.push("<onboarding flow sent>");
};
console.error = (...a) => {
  const s = a.map(String).join(" ");
  errors.push(s);
};

process.on("uncaughtException", (e) => realError("💥 UNCAUGHT:", e));
process.on("unhandledRejection", (e) => realError("💥 UNHANDLED REJECTION:", e));

const app = express();
app.use(express.json());
app.use("/", router);
const server = app.listen(0);
const port = server.address().port;

const RAW_PHONE = "2348000000001";
const KEY = "+2348000000001"; // normalizePhone() prefixes with '+'

// "btn:ID" sends a button tap, "nfm:{json}" a Flow completion, else text.
function message(text) {
  const base = { from: RAW_PHONE, id: "wamid." + Math.random() };
  if (text.startsWith("btn:")) {
    const id = text.slice(4);
    return { ...base, type: "interactive", interactive: { type: "button_reply", button_reply: { id, title: id } } };
  }
  if (text.startsWith("list:")) {
    const id = text.slice(5);
    return { ...base, type: "interactive", interactive: { type: "list_reply", list_reply: { id, title: id } } };
  }
  if (text.startsWith("nfm:")) {
    return { ...base, type: "interactive", interactive: { type: "nfm_reply", nfm_reply: { response_json: text.slice(4) } } };
  }
  return { ...base, type: "text", text: { body: text } };
}

function payload(text) {
  return {
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: "TEST_PNID" },
              messages: [
                message(text),
              ],
            },
          },
        ],
      },
    ],
  };
}

async function send(text, seed) {
  sent.length = 0;
  errors.length = 0;

  await updateSession(KEY, {
    data: {
      authenticated: true,
      firstName: "Tobi",
      phone_number_id: "TEST_PNID",
      token: "test-token", // auth.service reads `token`
      tokenExpiresAt: Date.now() + 3_600_000,
      ...seed,
    },
  });

  await fetch(`http://127.0.0.1:${port}/callback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload(text)),
  });

  // Wait for a quiet period rather than a fixed sleep — an LLM round-trip can
  // outlast any guess, and a truncated window looks identical to real silence.
  let lastCount = -1;
  let quietFor = 0;
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    if (sent.length === lastCount) {
      quietFor += 500;
      if (quietFor >= 3000 && sent.length > 0) break;
      // Must exceed INTENT_TIMEOUT_MS (6s) x maxRetries(1) plus overhead,
      // or a slow OpenAI call is indistinguishable from genuine silence.
      if (quietFor >= 20_000) break;
    } else {
      lastCount = sent.length;
      quietFor = 0;
    }
  }

  return {
    sent: [...sent],
    thrown: errors.filter((e) => e.includes("Error processing webhook")),
    state: (await getSession(KEY)).data,
  };
}

const BLANK = {
  pendingDeposit: false,
  awaitingDepositPin: false,
  awaitingDepositConfirmation: false,
  awaitingPin: false,
  pendingSwitch: null,
  swap: null,
  send: null,
  withdraw: null,
  receive: null,
  lockWallet: null,
  unlockWallet: null,
  changePin: null,
};

const cases = [
  ["THE SCREENSHOT BUG: cancel+switch mid-deposit", "Scratch that I want to swap", { ...BLANK, pendingDeposit: true }, /swap|couldn't open/i],
  ["Swap entry, API down (was silent)", "Swap", { ...BLANK }, /available|couldn't open|swap/i],
  // Opens the coin/chain Flow; with the API or flow ID missing it must say so, not go silent.
  ["Deposit entry", "I want to deposit", { ...BLANK }, /deposit asset flow sent|deposit options|deposits are unavailable/i],
  ["Small amount goes on (no bot-side limit)", "400", { ...BLANK, pendingDeposit: true }, /^(?!.*between ₦)/i],
  ["'5k' normalises to 5000", "5k", { ...BLANK, pendingDeposit: true }, /^(?!.*between ₦)/i],
  ["Question mid-flow keeps place", "What does this mean?", { ...BLANK, pendingDeposit: true }, /amount in NGN/i],
  ["Plain cancel", "cancel", { ...BLANK, pendingDeposit: true }, /cancelled/i],
  ["Text at a SELECT step (was a logout)", "hmm ok", { ...BLANK, swap: { step: "SELECT_FROM" } }, /didn't|swap/i],
  ["Committed step asks before switching", "I want to swap", { ...BLANK, withdraw: { step: "ENTER_EXECUTE_PIN" } }, /yes.*no|cancel it/i],
  ["Free-text lock reason not re-routed", "someone stole my phone", { ...BLANK, lockWallet: { step: "ENTER_REASON" } }, /./],
  ["Balance, API down", "check my balance", { ...BLANK }, /./],
  ["Receive, API down", "give me my wallet address", { ...BLANK }, /./],
  ["Gibberish at the menu", "asdkjhasd", { ...BLANK }, /./],
  // Withdraw coin + network Flow. needsConvert is a hint, never a block.
  ["Withdraw: needsConvert coin still asks the amount",
    `nfm:${JSON.stringify({ flow_token: `${RAW_PHONE}::WITHDRAW_ASSET`, coin: "SOL", network: "solana" })}`,
    { ...BLANK, withdraw: { step: "SELECT_COIN", channelId: "c1" } },
    /amount of \*SOL\* \(Solana \(SPL\)\)/i],
  ["Withdraw: fallback list row asks the amount",
    "list:WA|USDT|polygon",
    { ...BLANK, withdraw: { step: "SELECT_COIN", channelId: "c1" } },
    /amount of \*USDT\* \(Polygon \(POS\)\)/i],
  ["Withdraw: amount without a network reopens the picker",
    "50",
    { ...BLANK, withdraw: { step: "ENTER_AMOUNT", coin: "USDT", channelId: "c1" } },
    /withdrawal options|withdraw asset flow sent|choose the coin and network/i],
  // Quote refresh before the PIN.
  ["Withdraw: expired quote is refreshed, not sent to PIN",
    "btn:ACCOUNT_CONFIRM_YES",
    { ...BLANK, withdraw: { step: "AWAITING_ACCOUNT_CONFIRM", coin: "USDT", network: "solana", channelId: "c1", amount: 50, quoteId: 7, networkId: "b1", accountNumber: "0123456789", accountName: "ADA OBI", bankName: "GTBank", quoteExpiresAt: "2020-01-01T00:00:00Z", quoteFetchedAt: 1 } },
    /^(?!.*PIN flow sent).*something went wrong with your withdrawal/is],
  ["Withdraw: valid quote goes to the PIN",
    "btn:ACCOUNT_CONFIRM_YES",
    { ...BLANK, withdraw: { step: "AWAITING_ACCOUNT_CONFIRM", coin: "USDT", network: "solana", channelId: "c1", amount: 50, quoteId: 7, networkId: "b1", accountNumber: "0123456789", accountName: "ADA OBI", bankName: "GTBank", quoteExpiresAt: "2099-01-01T00:00:00Z", quoteFetchedAt: 1 } },
    /PIN flow sent: WITHDRAW_EXECUTE/i],
  ["Withdraw: refreshed quote accepted goes to the PIN",
    "btn:REQUOTE_CONFIRM_YES",
    { ...BLANK, withdraw: { step: "AWAITING_REQUOTE_CONFIRM", coin: "USDT", network: "solana", channelId: "c1", amount: 50, quoteId: 7, networkId: "b1", accountNumber: "0123456789", accountName: "ADA OBI", bankName: "GTBank", quoteExpiresAt: "2099-01-01T00:00:00Z", quoteFetchedAt: Date.now() } },
    /PIN flow sent: WITHDRAW_EXECUTE/i],
  // Swap: same expiry handling.
  ["Swap: expired quote is refreshed, not sent to PIN",
    "btn:SWAP_CONFIRM_YES",
    { ...BLANK, swap: { step: "AWAITING_SWAP_CONFIRM", fromCoin: "USDT", toCoin: "SOL", amount: 10, quoteId: 3, quote: { quoteId: 3, toAmount: 0.05, expiresAt: "2020-01-01T00:00:00Z" }, quoteFetchedAt: 1 } },
    /^(?!.*PIN flow sent).+/s],
  ["Swap: valid quote goes to the PIN",
    "btn:SWAP_CONFIRM_YES",
    { ...BLANK, swap: { step: "AWAITING_SWAP_CONFIRM", fromCoin: "USDT", toCoin: "SOL", amount: 10, quoteId: 3, quote: { quoteId: 3, toAmount: 0.05, expiresAt: "2099-01-01T00:00:00Z" }, quoteFetchedAt: 1 } },
    /PIN flow sent: SWAP/i],
  // Send to an external wallet: same expiry handling.
  ["Send: expired quote is refreshed, not sent to PIN",
    "btn:SEND_CONFIRM_YES",
    { ...BLANK, send: { step: "AWAITING_SEND_CONFIRM", type: "EXTERNAL", coin: "USDT", amount: 5, chain: { chain: "solana" }, address: "So1anaAddr3ss1234567890", quoteId: 9, quote: { quoteId: 9, expiresAt: "2020-01-01T00:00:00Z" }, quoteFetchedAt: 1 } },
    /^(?!.*PIN flow sent).+/s],
  ["Send: valid quote goes to the PIN",
    "btn:SEND_CONFIRM_YES",
    { ...BLANK, send: { step: "AWAITING_SEND_CONFIRM", type: "EXTERNAL", coin: "USDT", amount: 5, chain: { chain: "solana" }, address: "So1anaAddr3ss1234567890", quoteId: 9, quote: { quoteId: 9, expiresAt: "2099-01-01T00:00:00Z" }, quoteFetchedAt: 1 } },
    /PIN flow sent: SEND/i],
  // Deposit: quote before PIN (API 2.2.1).
  ["Deposit: amount gets a quote, not a PIN or an estimate",
    "5000",
    { ...BLANK, pendingDeposit: true, ...{ depositCoin: "USDT", depositChain: "SOLANA", depositCurrency: "NGN" } },
    /^(?!.*PIN flow sent)(?!.*Estimate).*couldn't get a quote.*enter the amount/is],
  ["Deposit: Continue on a valid quote asks for the PIN",
    "btn:DEPOSIT_QUOTE_CONTINUE",
    { ...BLANK, awaitingDepositQuoteConfirm: true, ...{ depositCoin: "USDT", depositChain: "SOLANA", depositCurrency: "NGN" }, depositQuote: { intentId: 116, amount: 5000, expiresAt: "2099-01-01T00:00:00.000Z", fetchedAt: 1 } },
    /PIN flow sent: DEPOSIT/i],
  ["Deposit: Continue on an expired quote gets a new quote, no PIN",
    "btn:DEPOSIT_QUOTE_CONTINUE",
    { ...BLANK, awaitingDepositQuoteConfirm: true, ...{ depositCoin: "USDT", depositChain: "SOLANA", depositCurrency: "NGN" }, depositQuote: { intentId: 116, amount: 5000, expiresAt: "2020-01-01T00:00:00.000Z", fetchedAt: 1 } },
    /^(?!.*PIN flow sent).*couldn't get a quote/is],
  ["Deposit: new amount at the quote card is a new quote",
    "7000",
    { ...BLANK, awaitingDepositQuoteConfirm: true, ...{ depositCoin: "USDT", depositChain: "SOLANA", depositCurrency: "NGN" }, depositQuote: { intentId: 116, amount: 5000, expiresAt: "2099-01-01T00:00:00.000Z", fetchedAt: 1 } },
    /^(?!.*PIN flow sent).*couldn't get a quote/is],
  ["Deposit: Cancel on the quote card",
    "btn:DEPOSIT_QUOTE_CANCEL",
    { ...BLANK, awaitingDepositQuoteConfirm: true, ...{ depositCoin: "USDT", depositChain: "SOLANA", depositCurrency: "NGN" }, depositQuote: { intentId: 116, amount: 5000 } },
    /deposit cancelled/i],
  ["Deposit: PIN with no quote asks for the amount, no bank details",
    'nfm:{"flow_token":"+2348000000001::DEPOSIT","screen_0_pin_0":"1234"}',
    { ...BLANK, awaitingDepositPin: true, ...{ depositCoin: "USDT", depositChain: "SOLANA", depositCurrency: "NGN" } },
    /^(?!.*Deposit Initiated).*no longer available.*amount/is],
  ["Deposit: authorize fails, no raw transport error",
    'nfm:{"flow_token":"+2348000000001::DEPOSIT","screen_0_pin_0":"1234"}',
    { ...BLANK, awaitingDepositPin: true, ...{ depositCoin: "USDT", depositChain: "SOLANA", depositCurrency: "NGN" }, depositQuote: { intentId: 116, amount: 5000, expiresAt: "2099-01-01T00:00:00.000Z", fetchedAt: 1 } },
    /^(?!.*ECONNREFUSED)(?!.*Deposit Initiated).*something went wrong with your deposit/is],
  ["Withdraw: quote fails, no raw transport error",
    "50",
    { ...BLANK, withdraw: { step: "ENTER_AMOUNT", coin: "USDT", network: "solana", channelId: "c1" } },
    /^(?!.*ECONNREFUSED).*something went wrong with your withdrawal/is],
];

let thrown = 0;
let silent = 0;
let unmatched = 0;

for (const [label, text, seed, expect] of cases) {
  const r = await send(text, seed);
  const isSilent = r.sent.length === 0;
  const joined = r.sent
    .map((m) =>
      typeof m === "string" ? m : m?.interactive?.body?.text || JSON.stringify(m),
    )
    .join(" ⟂ ");
  const matched = expect ? expect.test(joined) : true;

  if (r.thrown.length) thrown++;
  if (isSilent) silent++;
  if (!isSilent && !matched) unmatched++;

  const icon = r.thrown.length ? "💥" : isSilent ? "🔇" : matched ? "✅" : "⚠️ ";
  realLog(`\n${icon} ${label}`);
  realLog(`   in:  "${text}"`);
  if (isSilent) realLog("   out: (NOTHING — user sees silence)");
  r.sent.forEach((m) => {
    const txt =
      typeof m === "string"
        ? m
        : m?.interactive?.body?.text || JSON.stringify(m).slice(0, 90);
    realLog(`   out: ${String(txt).replace(/\n/g, " ⏎ ").slice(0, 130)}`);
  });
  if (r.thrown.length) realLog(`   THREW: ${r.thrown[0].slice(0, 180)}`);
  if (r.state.awaitingPin) realLog("   ⚠️  session flipped to awaitingPin (logged out!)");
  if (r.state.pendingSwitch) realLog(`   ✔ state: pendingSwitch → ${r.state.pendingSwitch.flow}`);
}

realLog(
  `\n${"─".repeat(64)}\n${cases.length} scenarios · ${thrown} threw · ${silent} silent · ${unmatched} unexpected output`,
);

server.close();
process.exit(thrown || silent || unmatched ? 1 : 0);
