/**
 * Deposit quote-before-PIN against a fake backend that answers with the
 * backend guide's own responses (API 2.2.1). Checks what the bot sends
 * (no PIN to initiate, channel "whatsapp", a new key per quote, the PIN to
 * authorize) and what the customer sees.
 *
 * Imports are DYNAMIC on purpose: the env must point at the fake API
 * before the webhook module reads it.
 */
import http from "node:http";

const QUOTE = {
  success: true,
  message: "Deposit quoted",
  data: {
    intentId: 116, reference: null, expiresAtUtc: "2099-12-17T03:15:00",
    bankName: null, accountNumber: null, accountName: null,
    amountToPayLocal: 145000, localCurrency: "NGN", quotedUnitPrice: 1517.52159667, vixaFee: 0.94108661,
    estimatedNetCryptoAmount: 93.16757406, coin: "USDT", chain: "SOLANA",
    feeBreakdown: {
      providerRate: 1517.5,
      fees: [
        { code: "PROVIDER_SERVICE", label: "YellowCard service fee", amount: 0.48, currency: "USD", amountLocal: 728.4 },
        { code: "VIXA_DEPOSIT", label: "VIXA deposit fee", amount: 0.94108661, currency: "USDT", amountLocal: 1428.12 },
      ],
      totalFeesLocal: 3613.32, youReceive: 93.16757406, coin: "USDT",
    },
  },
};
const AUTHORIZED = {
  success: true,
  message: "Deposit initiated",
  data: { ...QUOTE.data, reference: "Vixa-Deposit-116", bankName: "Test Bank", accountNumber: "0123456789", accountName: "VIXA TEST" },
};

const calls = [];
let nextQuoteId = 116;
const api = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const json = body ? JSON.parse(body) : null;
    calls.push({ method: req.method, url: req.url, body: json });
    const send = (status, obj) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (req.url.endsWith("/payment/crypto/deposit/initiate")) {
      return send(200, { ...QUOTE, data: { ...QUOTE.data, intentId: nextQuoteId++ } });
    }
    const m = req.url.match(/\/payment\/crypto\/deposits\/(\d+)\/authorize$/);
    if (m) {
      if (json?.pin === "0000") return send(400, { success: false, message: "Invalid PIN." });
      if (json?.pin === "9999") return send(400, { success: false, message: "This quote has expired. Start a new deposit." });
      if (m[1] === "404") return send(404, { success: false, message: "Deposit not found." });
      return send(200, { ...AUTHORIZED, data: { ...AUTHORIZED.data, intentId: Number(m[1]) } });
    }
    send(404, { success: false, message: "Not found" });
  });
});
await new Promise((r) => api.listen(0, r));
process.env.VIXA_API_BASE = `http://127.0.0.1:${api.address().port}/api/v1`;
delete process.env.WHATSAPP_TOKEN;
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";

const express = (await import("express")).default;
const router = (await import("../src/routes/webhook.js")).default;
const { updateSession, getSession } = await import("../src/services/session.service.js");

const sent = [];
const realLog = console.log;
console.log = (...a) => {
  const s = a.map(String).join(" ");
  if (s.startsWith("[MOCK send]")) sent.push(a[2]);
  if (s.startsWith("[MOCK PIN FLOW]")) sent.push("<PIN flow sent: " + s.split("context:")[1]?.trim() + ">");
};
console.error = () => {};

const app = express();
app.use(express.json());
app.use("/", router);
const server = app.listen(0);
const port = server.address().port;
const RAW = "2348000000009";
const KEY = "+2348000000009";

function message(text) {
  const base = { from: RAW, id: "wamid." + Math.random() };
  if (text.startsWith("btn:")) return { ...base, type: "interactive", interactive: { type: "button_reply", button_reply: { id: text.slice(4), title: text.slice(4) } } };
  if (text.startsWith("pin:")) return { ...base, type: "interactive", interactive: { type: "nfm_reply", nfm_reply: { response_json: JSON.stringify({ flow_token: `${KEY}::DEPOSIT`, screen_0_pin_0: text.slice(4) }) } } };
  return { ...base, type: "text", text: { body: text } };
}

async function send(text, seed) {
  sent.length = 0;
  calls.length = 0;
  if (seed) {
    await updateSession(KEY, { data: { authenticated: true, firstName: "Ada", phone_number_id: "TEST_PNID", token: "test-token", tokenExpiresAt: Date.now() + 3_600_000, ...seed } });
  }
  await fetch(`http://127.0.0.1:${port}/callback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "TEST_PNID" }, messages: [message(text)] } }] }] }),
  });
  // Wait until nothing new has been sent for 2.5s (up to 30s in all).
  let last = -1, quiet = 0;
  const deadline = Date.now() + 30_000;
  while (quiet < 2500 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    if (sent.length === last && sent.length > 0) quiet += 250;
    else { last = sent.length; quiet = 0; }
  }
  const text_ = sent.map((m) => (typeof m === "string" ? m : m?.interactive?.body?.text || JSON.stringify(m))).join("\n⟂ ");
  return { text: text_, calls: [...calls], state: (await getSession(KEY)).data };
}

let failed = 0;
const check = (label, ok, got) => {
  if (!ok) failed++;
  realLog(`${ok ? "✅" : "❌"} ${label}${ok ? "" : "\n   GOT " + String(got).slice(0, 400)}`);
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// 1. Amount → quote card, no bank details.
let r = await send("145000", { pendingDeposit: true, awaitingDepositPin: false, depositCoin: "USDT", depositChain: "SOLANA", depositCurrency: "NGN" });
const init = r.calls.find((c) => c.url.endsWith("/deposit/initiate"));
check("initiate called", !!init, JSON.stringify(r.calls));
check("no PIN sent to initiate", init && !("pin" in init.body), JSON.stringify(init?.body));
check("channel whatsapp, fixed channelId, coin + chain",
  init?.body.channel === "whatsapp" && init.body.channelId === "9ae16e52-d562-4d8c-85ec-252ad247d0af" &&
  init.body.coin === "USDT" && init.body.chain === "SOLANA" && init.body.amountLocal === 145000 && init.body.currency === "NGN",
  JSON.stringify(init?.body));
check("idempotencyKey is a GUID", UUID.test(init?.body.idempotencyKey || ""), init?.body.idempotencyKey);
check("rates/convert not called", !r.calls.some((c) => c.url.includes("/rates/convert")), "");
check("quote card shown", /Deposit Quote/.test(r.text) && /You'll receive: 93\.16757406 USDT/.test(r.text), r.text);
check("quote card: VIXA fee as Fee, rate, no YellowCard fees",
  /Fee: 0\.94108661 USDT/.test(r.text) && /Rate: 1 USDT ≈ ₦1,518/.test(r.text) && !/YellowCard/.test(r.text), r.text);
check("no bank details on quote", !/Account Number|Bank Name/.test(r.text), r.text);
check("no PIN asked yet", !/PIN flow sent/.test(r.text), r.text);
check("intentId kept", r.state.depositQuote?.intentId === 116 && r.state.awaitingDepositQuoteConfirm === true, JSON.stringify(r.state.depositQuote));
const key1 = init?.body.idempotencyKey;

// 6. New amount at the quote card → new quote, new key, new intentId.
r = await send("150000");
const init2 = r.calls.find((c) => c.url.endsWith("/deposit/initiate"));
check("new amount → new quote", init2?.body.amountLocal === 150000, JSON.stringify(init2?.body));
check("new key for new quote", init2 && init2.body.idempotencyKey !== key1, init2?.body.idempotencyKey);
check("new intentId kept", r.state.depositQuote?.intentId === 117, JSON.stringify(r.state.depositQuote));

// 2. Continue → PIN.
r = await send("btn:DEPOSIT_QUOTE_CONTINUE");
check("Continue asks for the PIN", /PIN flow sent: DEPOSIT/.test(r.text), r.text);

// 4. Wrong PIN → Invalid PIN, PIN again, no bank details.
r = await send("pin:0000");
const auth = r.calls.find((c) => c.url.includes("/authorize"));
check("authorize called with the PIN only", auth && auth.url.endsWith("/deposits/117/authorize") && JSON.stringify(auth.body) === '{"pin":"0000"}', JSON.stringify(auth));
check("wrong PIN asked again", /Incorrect PIN/.test(r.text) && /PIN flow sent: DEPOSIT/.test(r.text), r.text);
check("wrong PIN shows no bank details", !/Deposit Initiated/.test(r.text), r.text);

// Right PIN → bank details + You will receive.
r = await send("pin:1234");
check("bank details shown", /Deposit Initiated/.test(r.text) && /0123456789/.test(r.text) && /Test Bank/.test(r.text), r.text);
check("You will receive line", /You will receive:\* 93\.16757406 USDT/.test(r.text), r.text);
check("no PIN sent to initiate on authorize", !r.calls.some((c) => c.url.endsWith("/deposit/initiate")), "");
check("ready for Have Paid", r.state.awaitingDepositConfirmation === true && r.state.depositId === 117 && !r.state.depositQuote, JSON.stringify({ c: r.state.awaitingDepositConfirmation, id: r.state.depositId }));

// 5. Expired on authorize → new quote with a new key, shown as updated.
r = await send("pin:9999", { awaitingDepositPin: true, depositCoin: "USDT", depositChain: "SOLANA", depositCurrency: "NGN", depositQuote: { intentId: 120, amount: 5000, expiresAt: "2099-01-01T00:00:00.000Z", fetchedAt: 1 } });
const reInit = r.calls.find((c) => c.url.endsWith("/deposit/initiate"));
check("expired → new quote for same amount", reInit?.body.amountLocal === 5000 && UUID.test(reInit.body.idempotencyKey), JSON.stringify(reInit?.body));
check("expired → shown as updated, no bank details", /previous quote expired/i.test(r.text) && !/Deposit Initiated/.test(r.text), r.text);

// Not this customer's deposit → start again.
r = await send("pin:1234", { awaitingDepositPin: true, depositCoin: "USDT", depositChain: "SOLANA", depositCurrency: "NGN", depositQuote: { intentId: 404, amount: 5000 } });
check("404 → start again", /couldn't find that deposit/i.test(r.text) && !/Deposit Initiated/.test(r.text), r.text);

realLog(`\n${failed ? "some" : "all"} checks: ${failed} failed`);
server.close();
api.close();
process.exit(failed ? 1 : 0);
