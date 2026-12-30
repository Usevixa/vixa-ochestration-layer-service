/**
 * Refer & Earn on WhatsApp. The referral API is served by REFERRALS_STUB;
 * the bank list (GET /payment/networks, shared with withdrawals) by a small
 * local server, so the cash-out runs through the real withdrawal service.
 *
 * The first block matters most: with REFERRALS_ENABLED unset, nothing here may
 * send a message, add a menu row, claim a tap, or call the API.
 */
import http from "node:http";

// withdrawal.service.js logs the whole bank-list response; keep output readable.
const log = console.log;
console.log = (...a) => (a[0] === "fetching banks" ? undefined : log(...a));

const BANKS = [
  { id: "bank-opay", name: "OPay" },
  { id: "bank-gtb", name: "GTBank" },
];
const bankServer = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.url.startsWith("/payment/networks")) {
    res.end(JSON.stringify({ success: true, message: "Networks", data: BANKS }));
  } else {
    res.statusCode = 404;
    res.end("{}");
  }
});
await new Promise((r) => bankServer.listen(0, "127.0.0.1", r));
process.env.VIXA_API_BASE = `http://127.0.0.1:${bankServer.address().port}`;
delete process.env.REFERRALS_ENABLED;
delete process.env.REFERRALS_STUB;
delete process.env.REWARDS_ENABLED;
delete process.env.REWARDS_STUB;
delete process.env.OPENAI_API_KEY;

const handlers = await import("../src/referrals/referrals.handlers.js");
const messages = await import("../src/referrals/referrals.messages.js");
const service = await import("../src/referrals/referrals.service.js");
const { isReferralRequest } = await import("../src/referrals/referralsIntent.js");
const { STUB_SUMMARY } = await import("../src/referrals/fixtures.js");
const { describeFlowState, clearedFlowState } = await import("../src/ai/flowState.js");
const { getSession, updateSession } = await import("../src/services/session.service.js");
const { runWithUserContext } = await import("../src/services/auth.service.js");
const rewardsHandlers = await import("../src/rewards/rewards.handlers.js");

const { REF_IDS } = messages;

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`✅ ${name}`);
    passed++;
  } catch (err) {
    console.log(`❌ ${name}\n   ${err.message}`);
    failed++;
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function recorder() {
  const calls = [];
  return {
    calls,
    sent: () => calls.filter((c) => c[0] === "send").map((c) => c[1]),
    deps: {
      sendWhatsApp: async (to, m) => calls.push(["send", m]),
      sendMainMenu: async () => calls.push(["menu"]),
      startFlow: async (flow) => calls.push(["flow", flow]),
      sendSignupKycForm: async () => {
        calls.push(["kyc"]);
        return true;
      },
      triggerPinFlow: async (to, id, context, text) => calls.push(["pin", context, text]),
      triggerBankSelectionFlow: async (to, id, banks) => {
        calls.push(["banks", banks.length]);
        return true;
      },
      sendPaginatedBanksMenu: async () => calls.push(["bankList"]),
    },
  };
}
const bodyOf = (m) => (typeof m === "string" ? m : m.interactive.body.text);
const buttonIds = (m) => m.interactive.action.buttons.map((b) => b.reply.id);

/** WhatsApp's limits, for any payload this module sends. */
function assertWhatsAppLimits(m) {
  if (typeof m === "string") {
    assert(m.length <= 4096, `text too long: ${m.length}`);
    return;
  }
  const i = m.interactive;
  assert(i.body.text.length <= 1024, `body too long: ${i.body.text.length}`);
  if (i.type === "button") {
    assert(i.action.buttons.length <= 3, "more than 3 buttons");
    for (const b of i.action.buttons) assert(b.reply.title.length <= 20, `button "${b.reply.title}"`);
  }
  if (i.type === "list") {
    assert(i.action.button.length <= 20, "list button");
    const rows = i.action.sections.flatMap((s) => s.rows);
    assert(rows.length <= 10, "more than 10 rows");
    for (const r of rows) {
      assert(r.title.length <= 24, `row title "${r.title}"`);
      assert(!r.description || r.description.length <= 72, `row desc "${r.description}"`);
    }
  }
}

let n = 0;
async function newUser(data = {}) {
  const phone = `+2348000${String(++n).padStart(5, "0")}`;
  await updateSession(phone, { data: { authenticated: true, ...data } });
  return phone;
}
const at = (phone, fn) => runWithUserContext(phone, fn);
const tap = (phone, actionId, r) =>
  at(phone, () => handlers.handleReferralAction({ actionId, phone, phone_number_id: "1", deps: r.deps }));
const type = (phone, text, r) =>
  at(phone, () =>
    handlers.maybeHandleReferralStepText({ text, phone, phone_number_id: "1", deps: r.deps }),
  );
const data = async (phone) => (await getSession(phone)).data;

// ── Switched off: no behaviour change ────────────────────────────────
await test("off: no menu row, no rewards-card button", () => {
  assert(handlers.referralsMenuRows().length === 0, "menu row added");
  assert(handlers.referralsButton() === null, "button added");
});

await test("off: other ids untouched; an old referral button gets a reply, no API call", async () => {
  const r = recorder();
  const phone = await newUser();
  for (const id of ["WITHDRAW_CRYPTO", "REWARDS_VIEW", "ACCOUNT_CONFIRM_YES", "SETTINGS"]) {
    assert((await tap(phone, id, r)) === false, `${id} claimed`);
  }
  assert(r.calls.length === 0, "something was sent for another id");
  for (const id of Object.values(REF_IDS)) {
    const before = r.calls.length;
    assert((await tap(phone, id, r)) === true, `${id} left unanswered`);
    const got = r.calls.slice(before);
    assert(/isn't available/.test(got[0]?.[1]) && got[1]?.[0] === "menu", `${id}: ${JSON.stringify(got)}`);
  }
});

await test("off: signup question not asked, typed text not claimed", async () => {
  const r = recorder();
  const phone = await newUser();
  const asked = await at(phone, () =>
    handlers.askReferralCodeAfterSignup({ phone, phone_number_id: "1", sendWhatsApp: r.deps.sendWhatsApp }),
  );
  assert(asked === false, "asked");
  const typed = await at(phone, () =>
    handlers.maybeHandleReferralText({ text: "my referral code", phone, phone_number_id: "1", deps: r.deps }),
  );
  assert(typed === false, "claimed");
  assert((await type(phone, "RXWKWH", r)) === false, "step text claimed");
  assert(r.calls.length === 0, "something was sent");
});

await test("off: a normal withdrawal is not touched by the cash-out hooks", async () => {
  const r = recorder();
  const phone = await newUser({ withdraw: { step: "SELECT_WITHDRAW_TYPE", countryCode: "NG" } });
  const args = { phone, phone_number_id: "1", deps: r.deps };
  assert((await at(phone, () => handlers.continueReferralCashout(args))) === false, "continue claimed");
  assert((await at(phone, () => handlers.confirmReferralCashout(args))) === false, "confirm claimed");
  assert(r.calls.length === 0, "something was sent");
});

// ── Service shapes ──────────────────────────────────────────────────
await test("summary normalised as sent, bad bodies rejected", () => {
  const s = service.normalizeSummary(STUB_SUMMARY.data);
  assert(s.code === "RXWKWH" && s.availableUsd === 12.5 && s.minCashoutUsd === 10, JSON.stringify(s));
  assert(s.programmeEnabled === true, "programme");
  assert(service.normalizeSummary({}) === null && service.normalizeSummary(null) === null, "accepted junk");
});

await test("refusals show the backend's own message", () => {
  const f = service.failureFrom({
    response: { status: 400, data: { success: false, message: "That referral code was not found.", data: null } },
  });
  assert(f.ok === false && f.message === "That referral code was not found.", f.message);
  const g = service.failureFrom(new Error("ECONNREFUSED"));
  assert(g.message === service.GENERIC_FAILURE, "transport error leaked");
  const h = service.failureFrom({ response: { status: 401, data: "" } });
  assert(/sign in/i.test(h.message), "401 message");
});

await test("cash-out with no amount leaves it out (backend takes everything)", async () => {
  process.env.REFERRALS_STUB = "true";
  const res = await service.requestReferralCashout({
    amount: null, channelId: "c", networkId: "n", accountNumber: "0123456789", accountName: "ADA OBI", pin: "1234",
  });
  assert(res.ok && res.data.amountUsd === 12.5 && res.data.reference, JSON.stringify(res));
  delete process.env.REFERRALS_STUB;
});

await test("parseUsd", () => {
  assert(handlers.parseUsd("12.5") === 12.5, "12.5");
  assert(handlers.parseUsd("$1,000") === 1000, "$1,000");
  assert(handlers.parseUsd("15 usd") === 15, "15 usd");
  for (const bad of ["", "abc", "0", "-5", "1.2.3", "ten"]) {
    assert(handlers.parseUsd(bad) === null, `accepted ${bad}`);
  }
});

// ── Typed requests ──────────────────────────────────────────────────
await test("typed: referral phrases recognised, existing flows win", () => {
  for (const t of ["my referral code", "Refer and earn", "referrals", "invite friends"]) {
    assert(isReferralRequest(t), `missed "${t}"`);
  }
  for (const t of ["withdraw", "I prefer USDT", "check my balance", "hello"]) {
    assert(!isReferralRequest(t), `claimed "${t}"`);
  }
});

// ── Switched on ─────────────────────────────────────────────────────
process.env.REFERRALS_ENABLED = "true";
process.env.REFERRALS_STUB = "true";
const stub = STUB_SUMMARY.data;
const original = { ...stub };

await test("menu row fits WhatsApp", () => {
  const [row] = handlers.referralsMenuRows();
  assert(row.id === REF_IDS.VIEW && row.title === "Refer & Earn", JSON.stringify(row));
  assert(row.title.length <= 24 && row.description.length <= 72, "too long");
});

await test("screen: code, balances, and the right options", async () => {
  const r = recorder();
  const phone = await newUser({ onboardingStage: "BvnVerified", isFullyOnboarded: true });
  assert(await tap(phone, REF_IDS.VIEW, r), "not handled");
  const [m] = r.sent();
  assertWhatsAppLimits(m);
  const body = bodyOf(m);
  assert(body.includes("*RXWKWH*") && body.includes("$12.5") && body.includes("(2 active)"), body);
  const ids = m.interactive.action.sections[0].rows.map((x) => x.id);
  assert(ids.includes(REF_IDS.CASHOUT), "no cash-out row");
  assert(!ids.includes(REF_IDS.ENTER_CODE), "verified user offered code entry");
});

await test("screen: below the minimum, no cash-out row; unverified, code entry offered", async () => {
  stub.availableUsd = 4;
  const r = recorder();
  const phone = await newUser({ onboardingStage: "NinSubmitted" });
  await tap(phone, REF_IDS.VIEW, r);
  const [m] = r.sent();
  const ids = m.interactive.action.sections[0].rows.map((x) => x.id);
  assert(!ids.includes(REF_IDS.CASHOUT), "cash-out offered below minimum");
  assert(ids.includes(REF_IDS.ENTER_CODE), "code entry not offered while NIN under review");
  assert(bodyOf(m).includes("at least $10"), bodyOf(m));
  Object.assign(stub, original);
});

await test("screen: programme off → code and balances, no cash-out or code entry", async () => {
  stub.programmeEnabled = false;
  const r = recorder();
  const phone = await newUser();
  await tap(phone, REF_IDS.VIEW, r);
  const [m] = r.sent();
  const ids = m.interactive.action.sections[0].rows.map((x) => x.id);
  assert(!ids.includes(REF_IDS.CASHOUT) && !ids.includes(REF_IDS.ENTER_CODE), ids.join());
  assert(bodyOf(m).includes("paused") && bodyOf(m).includes("RXWKWH"), bodyOf(m));
  Object.assign(stub, original);
});

await test("share: the backend's share message is sent last, on its own", async () => {
  const r = recorder();
  const phone = await newUser();
  await tap(phone, REF_IDS.SHARE, r);
  const sent = r.sent();
  assert(sent.length === 2 && sent[1] === stub.shareMessage, JSON.stringify(sent));
});

await test("typed 'my referral code' opens the screen", async () => {
  const r = recorder();
  const phone = await newUser();
  const handled = await at(phone, () =>
    handlers.maybeHandleReferralText({ text: "my referral code", phone, phone_number_id: "1", deps: r.deps }),
  );
  assert(handled && r.sent()[0].interactive.type === "list", "screen not shown");
});

// ── Signup ───────────────────────────────────────────────────────────
async function signup() {
  const r = recorder();
  const phone = await newUser({ onboardingStage: "BasicInfoCompleted" });
  const asked = await at(phone, () =>
    handlers.askReferralCodeAfterSignup({ phone, phone_number_id: "1", sendWhatsApp: r.deps.sendWhatsApp }),
  );
  return { r, phone, asked };
}

await test("signup: asks with Yes / No, and holds the KYC form", async () => {
  const { r, phone, asked } = await signup();
  assert(asked === true, "not asked");
  const [m] = r.sent();
  assertWhatsAppLimits(m);
  assert(buttonIds(m).join() === `${REF_IDS.CODE_YES},${REF_IDS.CODE_SKIP}`, buttonIds(m).join());
  assert(!r.calls.some((c) => c[0] === "kyc"), "KYC form sent too early");
  assert(describeFlowState(await data(phone)).flow === "REFERRAL", "not an active step");
});

await test("signup: programme closed → not asked (KYC form opens as before)", async () => {
  stub.programmeEnabled = false;
  const { r, asked } = await signup();
  assert(asked === false && r.calls.length === 0, "asked");
  Object.assign(stub, original);
});

await test("signup: API down → not asked", async () => {
  delete process.env.REFERRALS_STUB;
  const { asked } = await signup();
  process.env.REFERRALS_STUB = "true";
  assert(asked === false, "asked");
});

await test("signup: No, skip → KYC form", async () => {
  const { r, phone } = await signup();
  await tap(phone, REF_IDS.CODE_SKIP, r);
  assert(r.calls.at(-1)[0] === "kyc", JSON.stringify(r.calls.at(-1)));
  assert(!(await data(phone)).referrals, "state left behind");
});

await test("signup: Yes → type code → applied → KYC form", async () => {
  const { r, phone } = await signup();
  await tap(phone, REF_IDS.CODE_YES, r);
  assert(bodyOf(r.sent().at(-1)).includes("Type the referral code"), "no prompt");
  assert(await type(phone, " abcd12 ", r), "code not handled");
  assert(bodyOf(r.sent().at(-1)).includes("*ABCD12* added"), bodyOf(r.sent().at(-1)));
  assert(r.calls.at(-1)[0] === "kyc", "no KYC form after the code");
});

await test("signup: code typed straight after the question is applied", async () => {
  const { r, phone } = await signup();
  assert(await type(phone, "ABCD12", r), "not handled");
  assert(r.calls.at(-1)[0] === "kyc", "no KYC form");
});

await test("signup: refused code → Try again / Skip, and typing another works", async () => {
  const { r, phone } = await signup();
  await tap(phone, REF_IDS.CODE_YES, r);
  await type(phone, "RXWKWH", r); // the stub's own code
  const refused = r.sent().at(-1);
  assertWhatsAppLimits(refused);
  assert(bodyOf(refused).includes("cannot use your own"), bodyOf(refused));
  assert(buttonIds(refused).join() === `${REF_IDS.CODE_RETRY},${REF_IDS.CODE_SKIP}`, buttonIds(refused).join());
  assert(!r.calls.some((c) => c[0] === "kyc"), "moved on");
  await type(phone, "GOOD99", r);
  assert(r.calls.at(-1)[0] === "kyc", "second code not applied");
});

await test("signup: final refusal → no retry, Continue leads to KYC", () => {
  const m = messages.codeRefusedMessage("A referral code has already been applied to your account.", {
    canRetry: false, fromSignup: true,
  });
  assert(buttonIds(m).join() === REF_IDS.CODE_SKIP, buttonIds(m).join());
});

await test("signup: 'skip' typed → KYC form", async () => {
  const { r, phone } = await signup();
  await tap(phone, REF_IDS.CODE_YES, r);
  await type(phone, "skip", r);
  assert(r.calls.at(-1)[0] === "kyc", "no KYC form");
});

await test("signup: works even if the switch is turned off mid-question", async () => {
  const { r, phone } = await signup();
  delete process.env.REFERRALS_ENABLED;
  await tap(phone, REF_IDS.CODE_SKIP, r);
  process.env.REFERRALS_ENABLED = "true";
  assert(r.calls.at(-1)[0] === "kyc", "user left without the KYC form");
});

await test("code step: text that starts an existing flow is let through", async () => {
  const r = recorder();
  const phone = await newUser();
  await tap(phone, REF_IDS.ENTER_CODE, r);
  assert((await type(phone, "withdraw", r)) === false, "swallowed 'withdraw'");
  assert(!(await data(phone)).referrals, "step not cleared");
});

await test("code step: forgotten after 15 minutes", async () => {
  const r = recorder();
  const phone = await newUser();
  await updateSession(phone, { data: { referrals: { step: "ENTER_CODE", at: Date.now() - 16 * 60000 } } });
  assert((await type(phone, "ABCD12", r)) === false, "stale step used");
});

await test("code step: another flow's state wins", async () => {
  const r = recorder();
  const phone = await newUser({
    referrals: { step: "ENTER_CODE", at: Date.now() },
    withdraw: { step: "ENTER_AMOUNT", coin: "USDT" },
  });
  assert(describeFlowState(await data(phone)).flow === "WITHDRAW", "referral step shadowed withdraw");
  assert((await type(phone, "25", r)) === false, "took the withdrawal amount as a code");
});

// ── Never blocking a reply ──────────────────────────────────────────
await test("signup: an unrelated message at the question → KYC form, not taken as a code", async () => {
  for (const t of ["hello", "thanks", "what is vixa?", "Hi there"]) {
    const { r, phone } = await signup();
    assert(await type(phone, t, r), `"${t}" not answered`);
    assert(r.calls.at(-1)[0] === "kyc", `"${t}" → ${JSON.stringify(r.calls.at(-1))}`);
    assert(r.sent().length === 1, `"${t}" got a reply beyond the question: ${JSON.stringify(r.sent().slice(1))}`);
    assert(!(await data(phone)).referrals, "step left behind");
  }
});

await test("signup: the question couldn't be sent → not asked, KYC form opens as before", async () => {
  const phone = await newUser();
  const asked = await at(phone, () =>
    handlers.askReferralCodeAfterSignup({ phone, phone_number_id: "1", sendWhatsApp: async () => false }),
  );
  assert(asked === false, "reported as asked");
  assert(!(await data(phone)).referrals, "question state left behind");
});

await test("code step (from the menu): a sentence goes to the normal router", async () => {
  const r = recorder();
  const phone = await newUser();
  await tap(phone, REF_IDS.ENTER_CODE, r);
  assert((await type(phone, "what is my balance", r)) === false, "sentence swallowed");
  assert(!(await data(phone)).referrals, "step not cleared");
});

await test("amount step: a question goes to the normal router, step kept", async () => {
  const r = recorder();
  const phone = await newUser({ referrals: { step: "ENTER_AMOUNT", availableUsd: 12.5, minCashoutUsd: 10, at: Date.now() } });
  assert((await type(phone, "how does this work", r)) === false, "sentence swallowed");
  assert((await data(phone)).referrals?.step === "ENTER_AMOUNT", "step cleared: the next amount would be lost");
  // The amount typed next still lands in the cash-out.
  assert(await type(phone, "11", r), "amount after a question not taken");
  assert((await data(phone)).withdraw?.referralCashout?.amountUsd === 11, JSON.stringify((await data(phone)).withdraw));
});

await test("amount step: an amount inside a sentence is used", async () => {
  for (const t of ["I want 11", "11 please", "eleven", "eleven dollars"]) {
    const r = recorder();
    const phone = await newUser({ referrals: { step: "ENTER_AMOUNT", availableUsd: 12.5, minCashoutUsd: 10, at: Date.now() } });
    assert(await type(phone, t, r), `"${t}" not answered`);
    assert((await data(phone)).withdraw?.referralCashout?.amountUsd === 11, `"${t}" → ${JSON.stringify(r.sent())}`);
  }
});

await test("amount step: 'withdraw 11' / 'cash out 11' is the referral amount", async () => {
  for (const t of ["withdraw 11", "cash out $11 please", "I want to withdraw 11"]) {
    const r = recorder();
    const phone = await newUser({ referrals: { step: "ENTER_AMOUNT", availableUsd: 12.5, minCashoutUsd: 10, at: Date.now() } });
    assert(await type(phone, t, r), `"${t}" not answered`);
    assert((await data(phone)).withdraw?.referralCashout?.amountUsd === 11, `"${t}" → ${JSON.stringify(r.sent())}`);
  }
});

await test("amount step: bare 'withdraw' or another flow with an amount still leaves", async () => {
  for (const t of ["withdraw", "cash out", "deposit 5000", "swap 11"]) {
    const r = recorder();
    const phone = await newUser({ referrals: { step: "ENTER_AMOUNT", availableUsd: 12.5, minCashoutUsd: 10, at: Date.now() } });
    assert((await type(phone, t, r)) === false, `"${t}" swallowed`);
    assert(!(await data(phone)).referrals, `"${t}": step not cleared`);
    assert(!(await data(phone)).withdraw?.referralCashout, `"${t}" started a cash-out`);
  }
});

await test("normal withdrawal: 'withdraw 11' with no referral step is untouched", async () => {
  const r = recorder();
  const phone = await newUser();
  assert((await type(phone, "withdraw 11", r)) === false, "claimed outside the referral step");
  const phone2 = await newUser({ withdraw: { step: "ENTER_AMOUNT", coin: "USDT" } });
  assert((await type(phone2, "withdraw 11", r)) === false, "claimed during a normal withdrawal");
  assert(r.calls.length === 0, "sent something");
});

// The reported bug: a withdrawal (or an earlier cash-out) left unfinished kept
// its step, so "3.6" was answered with "choose where you're withdrawing to".
const LEFTOVERS = {
  "cash-out left at the region step": { withdraw: { step: "SELECT_WITHDRAW_REGION", referralCashout: { amountUsd: 11 } } },
  "withdrawal left at the amount step": { withdraw: { step: "ENTER_AMOUNT", coin: "USDT" } },
  "deposit left at the amount step": { pendingDeposit: true },
  "deposit left at its quote": { awaitingDepositQuoteConfirm: true },
  "swap left at its amount": { swap: { step: "ENTER_AMOUNT", fromCoin: "USDT" } },
  "send left at the address": { send: { step: "ENTER_ADDRESS" } },
  "receive left at the coin": { receive: { step: "SELECT_COIN" } },
};
await test("amount step: an unfinished flow from before never takes the amount", async () => {
  for (const [name, leftover] of Object.entries(LEFTOVERS)) {
    for (const t of ["11", "$11"]) {
      const r = recorder();
      const phone = await newUser(leftover);
      await tap(phone, REF_IDS.CASHOUT, r);
      await tap(phone, REF_IDS.CASHOUT_OTHER, r);
      assert(await type(phone, t, r), `${name}: "${t}" not taken`);
      const d = await data(phone);
      assert(d.withdraw?.referralCashout?.amountUsd === 11, `${name}: ${JSON.stringify(d.withdraw)}`);
      assert(describeFlowState(d).step === "SELECT_WITHDRAW_REGION", `${name}: ${describeFlowState(d).flow}`);
    }
  }
});

await test("amount step: tapping Other amount again on the old message starts over cleanly", async () => {
  const r = recorder();
  const phone = await newUser();
  await tap(phone, REF_IDS.CASHOUT, r);
  await tap(phone, REF_IDS.CASHOUT_OTHER, r);
  await type(phone, "11", r); // now at the region step
  await tap(phone, REF_IDS.CASHOUT_OTHER, r); // changed their mind
  await tap(phone, REF_IDS.CASHOUT_OTHER, r);
  assert(await type(phone, "12", r), "second amount not taken");
  assert((await data(phone)).withdraw?.referralCashout?.amountUsd === 12, JSON.stringify((await data(phone)).withdraw));
});

await test("code step: an unfinished flow from before never takes the code", async () => {
  for (const [name, leftover] of Object.entries(LEFTOVERS)) {
    const r = recorder();
    const phone = await newUser(leftover);
    await tap(phone, REF_IDS.ENTER_CODE, r);
    assert(await type(phone, "ABCD12", r), `${name}: code not taken`);
  }
});

await test("amount step: two amounts → asked for one, step kept", async () => {
  const r = recorder();
  const phone = await newUser({ referrals: { step: "ENTER_AMOUNT", availableUsd: 12.5, minCashoutUsd: 10, at: Date.now() } });
  assert(await type(phone, "11 or 12", r), "not answered");
  assert(/type an amount/.test(r.sent().at(-1)), JSON.stringify(r.sent()));
  assert((await data(phone)).referrals?.step === "ENTER_AMOUNT", "step cleared");
});

await test("step text: an error inside never blocks the reply", async () => {
  const r = recorder();
  r.deps.sendWhatsApp = async () => {
    throw new Error("boom");
  };
  const phone = await newUser({ referrals: { step: "ENTER_CODE", at: Date.now() } });
  assert((await type(phone, "ABCD12", r)) === false, "claimed after an error");
  assert(!(await data(phone)).referrals, "broken step left behind");
});

await test("step text: no step → not touched, nothing sent (every normal message)", async () => {
  const r = recorder();
  const phone = await newUser();
  for (const t of ["hi", "balance", "1234", "RXWKWH", ""]) {
    assert((await type(phone, t, r)) === false, `claimed "${t}"`);
  }
  assert(r.calls.length === 0, "sent something");
});

await test("cash-out confirm: PIN screen fails → user told, flow cleared", async () => {
  const r = recorder();
  r.deps.triggerPinFlow = async () => {
    throw new Error("meta down");
  };
  const phone = await newUser({ withdraw: { step: "AWAITING_ACCOUNT_CONFIRM", referralCashout: { amountUsd: null } } });
  assert(await at(phone, () => handlers.confirmReferralCashout({ phone, phone_number_id: "1", deps: r.deps })), "not claimed");
  assert(r.sent().some((m) => /went wrong/.test(m)) && r.calls.at(-1)[0] === "menu", JSON.stringify(r.calls));
  assert(!(await data(phone)).withdraw, "half-done cash-out left behind");
});

await test("clearedFlowState clears referral steps", () => {
  const d = clearedFlowState({ referrals: { step: "ENTER_CODE" } });
  assert(d.referrals === null, "kept");
});

// ── Cash-out through the withdrawal steps ───────────────────────────
await test("cash-out: amount choice with three buttons", async () => {
  const r = recorder();
  const phone = await newUser();
  await tap(phone, REF_IDS.CASHOUT, r);
  const m = r.sent().at(-1);
  assertWhatsAppLimits(m);
  assert(
    buttonIds(m).join() === `${REF_IDS.CASHOUT_ALL},${REF_IDS.CASHOUT_OTHER},${REF_IDS.CANCEL}`,
    buttonIds(m).join(),
  );
  assert(bodyOf(m).includes("Available: $12.5") && bodyOf(m).includes("Minimum: $10"), bodyOf(m));
});

await test("cash-out: below minimum → explained, no flow started", async () => {
  stub.availableUsd = 4;
  const r = recorder();
  const phone = await newUser();
  await tap(phone, REF_IDS.CASHOUT, r);
  Object.assign(stub, original);
  assert(bodyOf(r.sent()[0]).includes("at least $10") && bodyOf(r.sent()[0]).includes("$4"), bodyOf(r.sent()[0]));
  assert(!(await data(phone)).withdraw, "withdraw started");
});

await test("cash-out: other amount is checked against the minimum and balance", async () => {
  const r = recorder();
  const phone = await newUser();
  await tap(phone, REF_IDS.CASHOUT, r);
  await tap(phone, REF_IDS.CASHOUT_OTHER, r);
  assert(bodyOf(r.sent().at(-1)).includes("minimum $10, up to $12.5"), bodyOf(r.sent().at(-1)));
  await type(phone, "abc", r);
  assert(bodyOf(r.sent().at(-1)).includes("type an amount"), "bad amount accepted");
  await type(phone, "5", r);
  assert(bodyOf(r.sent().at(-1)).includes("minimum cash-out is $10"), "below minimum accepted");
  await type(phone, "50", r);
  assert(bodyOf(r.sent().at(-1)).includes("at most $12.5"), "above balance accepted");
  await type(phone, "$11", r);
  const w = (await data(phone)).withdraw;
  assert(w.referralCashout.amountUsd === 11 && w.step === "SELECT_WITHDRAW_REGION", JSON.stringify(w));
  assert(!(await data(phone)).referrals, "amount step left behind");
});

async function cashOutAllToBank(country = "NG") {
  const r = recorder();
  const phone = await newUser();
  await tap(phone, REF_IDS.CASHOUT, r);
  await tap(phone, REF_IDS.CASHOUT_ALL, r);
  const region = r.sent().at(-1);
  // The country / channel steps are the withdrawal's own; they end here:
  const s = await getSession(phone);
  await updateSession(phone, {
    data: { withdraw: { ...s.data.withdraw, countryCode: country, channelId: "chan-1", step: "SELECT_WITHDRAW_TYPE" } },
  });
  const claimed = await at(phone, () =>
    handlers.continueReferralCashout({ phone, phone_number_id: "1", deps: r.deps }),
  );
  return { r, phone, region, claimed };
}

await test("cash-out all: same region buttons as a withdrawal, amount left out", async () => {
  const { region, phone } = await cashOutAllToBank();
  assertWhatsAppLimits(region);
  assert(buttonIds(region).join() === "WITHDRAW_REGION_NG,WITHDRAW_REGION_OTHER", buttonIds(region).join());
  assert(bodyOf(region).includes("$12.5 (all)"), bodyOf(region));
  assert((await data(phone)).withdraw.referralCashout.amountUsd === null, "amount set for 'all'");
});

await test("cash-out: after the country, no coin or quote: straight to the bank list", async () => {
  const { r, phone, claimed } = await cashOutAllToBank("GH");
  assert(claimed === true, "not claimed");
  assert(r.calls.some((c) => c[0] === "banks" && c[1] === 2), JSON.stringify(r.calls));
  const w = (await data(phone)).withdraw;
  assert(w.step === "SELECT_BANK" && w.banks.length === 2 && w.referralCashout, JSON.stringify(w));
  assert(w.countryCode === "GH" && w.channelId === "chan-1", "country / channel lost");
});

await test("cash-out: 'Yes, Withdraw' goes to the PIN with the amount, no quote", async () => {
  const { r, phone } = await cashOutAllToBank();
  // The bank, account number and name steps are the withdrawal's own:
  const s = await getSession(phone);
  await updateSession(phone, {
    data: {
      withdraw: {
        ...s.data.withdraw, networkId: "bank-opay", bankName: "OPay",
        accountNumber: "0123456789", accountName: "ADA OBI", step: "AWAITING_ACCOUNT_CONFIRM",
      },
    },
  });
  assert(await at(phone, () => handlers.confirmReferralCashout({ phone, phone_number_id: "1", deps: r.deps })), "not claimed");
  const pin = r.calls.at(-1);
  assert(pin[0] === "pin" && pin[1] === handlers.CASHOUT_PIN_CONTEXT, JSON.stringify(pin));
  assert(pin[2].includes("$12.5 (all)") && pin[2].includes("ADA OBI, OPay"), pin[2]);
  const st = describeFlowState(await data(phone));
  assert(st.pinContext === handlers.CASHOUT_PIN_CONTEXT && st.sealed, JSON.stringify(st));
  return phone;
});

async function readyForPin() {
  const { r, phone } = await cashOutAllToBank();
  const s = await getSession(phone);
  await updateSession(phone, {
    data: {
      withdraw: {
        ...s.data.withdraw, networkId: "bank-opay", bankName: "OPay",
        accountNumber: "0123456789", accountName: "ADA OBI", step: handlers.CASHOUT_PIN_STEP,
      },
    },
  });
  return { r, phone };
}

await test("cash-out: PIN → submitted with the reference, flow cleared", async () => {
  const { r, phone } = await readyForPin();
  await at(phone, () => handlers.submitReferralCashout({ phone, phone_number_id: "1", pin: "1234", deps: r.deps }));
  const m = r.sent().at(-1);
  assert(m.includes("Cash-out submitted") && m.includes("RFW-20261213-3F9A1C22D0"), m);
  assert(m.includes("******6789") && m.includes("ADA OBI"), m);
  assert(r.calls.at(-1)[0] === "menu", "no menu after");
  assert(!(await data(phone)).withdraw, "withdraw state left behind");
});

await test("cash-out: wrong PIN → PIN asked again, cash-out kept", async () => {
  const { r, phone } = await readyForPin();
  await at(phone, () => handlers.submitReferralCashout({ phone, phone_number_id: "1", pin: "0000", deps: r.deps }));
  const last = r.calls.at(-1);
  assert(last[0] === "pin" && last[1] === handlers.CASHOUT_PIN_CONTEXT, JSON.stringify(last));
  assert((await data(phone)).withdraw?.referralCashout, "cash-out dropped");
});

await test("cash-out: PIN with no cash-out in progress → told to start again", async () => {
  const r = recorder();
  const phone = await newUser();
  await at(phone, () => handlers.submitReferralCashout({ phone, phone_number_id: "1", pin: "1234", deps: r.deps }));
  assert(r.sent()[0].includes("start again"), r.sent()[0]);
});

await test("cash-out: Cancel clears it", async () => {
  const r = recorder();
  const phone = await newUser();
  await tap(phone, REF_IDS.CASHOUT, r);
  await tap(phone, REF_IDS.CANCEL, r);
  assert(!(await data(phone)).referrals && r.calls.at(-1)[0] === "menu", "not cancelled");
});

// ── Lists ───────────────────────────────────────────────────────────
await test("my referrals: statuses in words, figures as sent", async () => {
  const r = recorder();
  const phone = await newUser();
  await tap(phone, REF_IDS.ACTIVITY, r);
  const m = r.sent()[0];
  assertWhatsAppLimits(m);
  const body = bodyOf(m);
  assert(body.includes("*Ada O.*: ✅ Active") && body.includes("Earned $10 · earning until 10 Jun 2027"), body);
  assert(body.includes("Waiting for them to verify"), body);
});

await test("long lists fit one WhatsApp message", () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    name: `Friend ${i} X.`, status: "ACTIVE", earnedUsd: 1.23456789,
    earningEndsAt: new Date("2027-06-10T11:30:00Z"),
  }));
  const m = messages.activityMessage(many);
  assertWhatsAppLimits(m);
  assert(/…and \d+ more/.test(bodyOf(m)), "no 'and more'");

  const cashouts = Array.from({ length: 20 }, () => ({
    reference: "RFW-20261213-3F9A1C22D0", amountUsd: 12.5, status: "REJECTED",
    rejectionReason: "x".repeat(400), bankName: "OPay", accountNumberMasked: "******6789",
    createdAt: new Date(),
  }));
  assertWhatsAppLimits(messages.cashoutsMessage({ items: cashouts, total: 20, pageNo: 1 }));
});

await test("earnings: each type in words; See more only when there is more", async () => {
  const page = {
    pageNo: 1, total: 4, hasNext: true,
    items: [
      { type: "COMMISSION", amountUsd: 2.5, createdAt: new Date("2026-12-12T12:00:00Z") },
      { type: "CASHOUT_HOLD", amountUsd: 10, cashoutReference: "RFW-1", createdAt: new Date("2026-12-13T09:00:00Z") },
      { type: "CASHOUT_RELEASE", amountUsd: 10, cashoutReference: "RFW-1", note: "Rejected", createdAt: new Date("2026-12-13T10:00:00Z") },
      { type: "CASHOUT_PAID", amountUsd: 10, cashoutReference: "RFW-2", createdAt: new Date("2026-12-14T10:00:00Z") },
    ],
  };
  const m = messages.earningsMessage(page);
  assertWhatsAppLimits(m);
  const body = bodyOf(m);
  for (const s of ["+$2.5 from a friend's withdrawal", "$10 moved to a cash-out (RFW-1)", "back in your balance (RFW-1): Rejected", "$10 paid to your bank (RFW-2)"]) {
    assert(body.includes(s), `missing "${s}"`);
  }
  assert(buttonIds(m)[0] === REF_IDS.EARNINGS_MORE, "no See more");
  assert(!buttonIds(messages.earningsMessage({ ...page, hasNext: false })).includes(REF_IDS.EARNINGS_MORE), "See more on last page");
});

await test("cash-outs: each status in words, with the rejection reason", () => {
  const base = { reference: "RFW-1", amountUsd: 12.5, bankName: "OPay", accountNumberMasked: "******6789", createdAt: new Date() };
  const body = bodyOf(messages.cashoutsMessage({
    pageNo: 1, total: 2, items: [
      { ...base, status: "REJECTED", rejectionReason: "Account name does not match." },
      { ...base, status: "PROCESSING" },
    ],
  }));
  assert(body.includes("Not approved: Account name does not match.") && body.includes("back in your balance"), body);
  assert(body.includes("waiting for confirmation"), body);
});

// ── Rewards card link ───────────────────────────────────────────────
await test("rewards card gets a Refer & Earn button when both are on", async () => {
  process.env.REWARDS_ENABLED = "true";
  process.env.REWARDS_STUB = "true";
  const r = recorder();
  const phone = await newUser();
  await at(phone, () =>
    rewardsHandlers.handleRewardsAction({ actionId: "REWARDS_VIEW", phone, phone_number_id: "1", deps: r.deps }),
  );
  const m = r.sent()[0];
  assertWhatsAppLimits(m);
  assert(buttonIds(m).join() === `REWARDS_DEPOSIT,${REF_IDS.VIEW},REWARDS_MENU`, buttonIds(m).join());
  delete process.env.REFERRALS_ENABLED;
  const r2 = recorder();
  await at(phone, () =>
    rewardsHandlers.handleRewardsAction({ actionId: "REWARDS_VIEW", phone, phone_number_id: "1", deps: r2.deps }),
  );
  assert(!buttonIds(r2.sent()[0]).includes(REF_IDS.VIEW), "button shown with referrals off");
  process.env.REFERRALS_ENABLED = "true";
  delete process.env.REWARDS_ENABLED;
  delete process.env.REWARDS_STUB;
});

bankServer.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
