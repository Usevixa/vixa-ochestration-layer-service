/**
 * Welcome Reward Pass (Phase 1). No network: VIXA_API_BASE points at a dead
 * port, and the stub is switched on only where a test says so.
 *
 * The first block is the one that matters most for safety: with
 * REWARDS_ENABLED unset, nothing the rewards module exposes may send a
 * message, add a menu row, claim a tap, or call the API.
 */
process.env.VIXA_API_BASE = "http://127.0.0.1:9";
delete process.env.REWARDS_ENABLED;
delete process.env.REWARDS_STUB;
delete process.env.OPENAI_API_KEY;

const { normalizeWelcomePass, isPassActive } = await import(
  "../src/rewards/rewards.service.js"
);
const messages = await import("../src/rewards/rewards.messages.js");
const handlers = await import("../src/rewards/rewards.handlers.js");
const { isRewardsRequest } = await import("../src/rewards/rewardsIntent.js");
const { STUB_WELCOME_PASS } = await import("../src/rewards/fixtures.js");
const { runWithUserContext } = await import("../src/services/auth.service.js");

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
    deps: {
      sendWhatsApp: async (to, m) => calls.push(["send", m]),
      sendMainMenu: async () => calls.push(["menu"]),
      startFlow: async (flow) => calls.push(["flow", flow]),
    },
  };
}
const bodyOf = (m) => (typeof m === "string" ? m : m.interactive.body.text);

const NOW = new Date("2026-12-02T12:00:00Z");
const DAY = 86400000;
// The live GET /rewards/welcome-bonus/me shape.
const pass = (patch = {}) =>
  normalizeWelcomePass({
    ...STUB_WELCOME_PASS,
    data: {
      ...STUB_WELCOME_PASS.data,
      expiresAt: new Date(NOW.getTime() + 12 * DAY).toISOString(),
      ...patch,
    },
  });

// ── Switched off: no behaviour change ────────────────────────────────
await test("off: no menu rows", () => {
  assert(handlers.rewardsMenuRows().length === 0, "menu rows added");
});

await test("off: rewards taps are not claimed", async () => {
  const r = recorder();
  for (const id of Object.values(messages.REWARD_IDS)) {
    const handled = await handlers.handleRewardsAction({
      actionId: id, phone: "+234", phone_number_id: "1", deps: r.deps,
    });
    assert(handled === false, `${id} claimed`);
  }
  assert(r.calls.length === 0, "something was sent");
});

await test("off: typed 'my rewards' is not claimed", async () => {
  const r = recorder();
  const handled = await handlers.maybeHandleRewardsText({
    text: "my rewards", phone: "+234", phone_number_id: "1", deps: r.deps,
  });
  assert(handled === false && r.calls.length === 0, "claimed or sent");
});

await test("off: signup / KYC / deposit hooks send nothing", async () => {
  const r = recorder();
  const args = { phone: "+234", phone_number_id: "1", sendWhatsApp: r.deps.sendWhatsApp };
  await handlers.afterSignup(args);
  await handlers.afterKycVerified(args);
  await handlers.afterDepositConfirmed(args);
  assert(r.calls.length === 0, "something was sent");
});

// ── Normalising the API response ─────────────────────────────────────
await test("live response: server figures kept as sent", () => {
  const p = pass();
  assert(p.status === "ACTIVE" && p.enrolled, "status");
  assert(p.cumulativeUsd === 4 && p.targetUsd === 10, "deposit figures");
  assert(p.progressPct === 40 && p.amountLeftUsd === 6, "progress figures");
  assert(p.bonusNgn === 5000 && p.expiresAt instanceof Date, "bonus / expiry");
});

await test("missing fields stay null (nothing invented)", () => {
  const p = normalizeWelcomePass({ data: { enrolled: true, status: "active" } });
  assert(p.status === "ACTIVE", "status not upper-cased");
  assert(p.progressPct === null && p.amountLeftUsd === null && p.cumulativeUsd === null, "invented");
});

await test("bad bodies become null", () => {
  for (const b of [null, "x", {}, { success: false, data: "Unauthorized" }]) {
    assert(normalizeWelcomePass(b) === null, `accepted ${JSON.stringify(b)}`);
  }
});

await test("isPassActive: status and expiry", () => {
  assert(isPassActive(pass(), NOW), "active pass");
  for (const status of ["EXPIRED", "PAID", "COMPLETED"]) {
    assert(!isPassActive(pass({ status }), NOW), status);
  }
  assert(!isPassActive(pass({ enrolled: false }), NOW), "not enrolled");
  assert(
    !isPassActive(pass({ expiresAt: new Date(NOW.getTime() - 1000).toISOString() }), NOW),
    "past expiry",
  );
});

// ── Progress bar ─────────────────────────────────────────────────────
await test("progress bar from the server's progressPct", () => {
  assert(messages.progressBar(40) === "🟩🟩🟩🟩⬜⬜⬜⬜⬜⬜ 40%", messages.progressBar(40));
  assert(messages.progressBar(0) === "⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ 0%", messages.progressBar(0));
  assert(messages.progressBar(100) === "🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩 100%", messages.progressBar(100));
  // The number is always the server's own; only the squares are capped.
  assert(messages.progressBar(140) === "🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩 140%", messages.progressBar(140));
  assert(messages.progressBar(-5) === "⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜ -5%", messages.progressBar(-5));
  assert(messages.progressBar(null) === null, "bar without a figure");
});

// ── No rounding; dates carry the year ────────────────────────────────
await test("no rounding: amounts and percentage shown exactly as sent", () => {
  assert(messages.formatUsd(1.318132) === "$1.318132", messages.formatUsd(1.318132));
  assert(messages.formatUsd(5.29185736) === "$5.29185736", messages.formatUsd(5.29185736));
  assert(messages.formatUsd(0.0000001) === "$0.0000001", messages.formatUsd(0.0000001));
  assert(messages.formatNgn(1234567.891) === "₦1,234,567.891", messages.formatNgn(1234567.891));
  assert(messages.formatNgn(5000) === "₦5,000", messages.formatNgn(5000));
  assert(messages.progressBar(43.16).endsWith(" 43.16%"), messages.progressBar(43.16));
});

await test("no rounding up: bar squares and days left round down", () => {
  assert(messages.progressBar(99.9) === "🟩🟩🟩🟩🟩🟩🟩🟩🟩⬜ 99.9%", messages.progressBar(99.9));
  assert(messages.progressBar(49.99).startsWith("🟩🟩🟩🟩⬜"), messages.progressBar(49.99));
  assert(messages.daysLeft(new Date(NOW.getTime() + 29.9 * DAY), NOW) === 29, "29.9 days shown as 30");
  assert(messages.daysLeft(new Date(NOW.getTime() + 0.5 * DAY), NOW) === 0, "half a day shown as 1");
});

await test("card with exact figures from the server", () => {
  const t = bodyOf(messages.rewardsCard(pass({
    cumulativeUsd: 4.316132, amountLeftUsd: 5.683868, progressPct: 43.16132,
  }), NOW));
  assert(t.includes("🟩🟩🟩🟩⬜⬜⬜⬜⬜⬜ 43.16132%"), t);
  assert(t.includes("*Deposited:* $4.316132 of $10"), t);
  assert(t.includes("*Left:* $5.683868 to unlock ₦5,000"), t);
});

await test("dates carry the year (Lagos time)", () => {
  assert(messages.formatDate(new Date("2027-01-02T13:45:00Z")) === "2 Jan 2027", "no year");
  // 23:30 UTC on 1 Jan is 00:30 on 2 Jan in Lagos.
  assert(messages.formatDate(new Date("2027-01-01T23:30:00Z")) === "2 Jan 2027", "not Lagos time");
  const p = pass({ expiresAt: "2027-01-02T13:45:00Z" });
  const now = new Date("2026-12-03T12:00:00Z");
  assert(bodyOf(messages.rewardsCard(p, now)).includes("(ends 2 Jan 2027)"), "card");
  assert(messages.welcomePassMessage(p, now).includes("(by 2 Jan 2027)"), "signup");
  assert(bodyOf(messages.kycVerifiedNudge(p, now)).includes("(by 2 Jan 2027)"), "kyc");
  assert(messages.depositProgressMessage(p, {}, now).includes("(ends 2 Jan 2027)"), "progress");
  assert(bodyOf(messages.rewardsCard(pass({ status: "EXPIRED", expiresAt: "2027-01-02T13:45:00Z" }), now)).includes("2 Jan 2027"), "expired");
});

await test("last day says 'less than a day', not '0 days'", () => {
  const p = pass({ expiresAt: new Date(NOW.getTime() + 0.5 * DAY).toISOString() });
  assert(bodyOf(messages.rewardsCard(p, NOW)).includes("less than a day left"), bodyOf(messages.rewardsCard(p, NOW)));
  assert(messages.welcomePassMessage(p, NOW).includes("within less than a day"), messages.welcomePassMessage(p, NOW));
});

// ── Message copy ─────────────────────────────────────────────────────
await test("signup message: deposit target, bonus, deadline", () => {
  const t = messages.welcomePassMessage(pass(), NOW);
  assert(t.includes("₦5,000 welcome reward"), t);
  assert(t.includes("Deposit $10") && t.includes("12 days"), t);
});

await test("signup message: nothing for an inactive pass", () => {
  assert(messages.welcomePassMessage(pass({ status: "EXPIRED" }), NOW) === null, "sent");
  assert(messages.welcomePassMessage(null, NOW) === null, "sent for null");
});

await test("KYC nudge: deposit target, Deposit now + My Rewards", () => {
  const m = messages.kycVerifiedNudge(pass(), NOW);
  assert(bodyOf(m).includes("Deposit $10") && bodyOf(m).includes("₦5,000"), bodyOf(m));
  const ids = m.interactive.action.buttons.map((b) => b.reply.id);
  assert(ids.join() === "REWARDS_DEPOSIT,REWARDS_VIEW", ids.join());
});

await test("card (active): bar, deposited, left, days, buttons", () => {
  const m = messages.rewardsCard(pass(), NOW);
  const t = bodyOf(m);
  assert(t.includes("🟩🟩🟩🟩⬜⬜⬜⬜⬜⬜ 40%"), t);
  assert(t.includes("*Deposited:* $4 of $10"), t);
  assert(t.includes("*Left:* $6 to unlock ₦5,000"), t);
  assert(t.includes("12 days left"), t);
  const ids = m.interactive.action.buttons.map((b) => b.reply.id);
  assert(ids.join() === "REWARDS_DEPOSIT,REWARDS_MENU", ids.join());
});

await test("card: lines for missing figures are left out", () => {
  const t = bodyOf(messages.rewardsCard(pass({ progressPct: null, cumulativeUsd: null, amountLeftUsd: null }), NOW));
  assert(!t.includes("%") && !t.includes("Deposited") && !t.includes("Left:"), t);
});

await test("card: completed / paid / expired / not enrolled", () => {
  assert(bodyOf(messages.rewardsCard(pass({ status: "COMPLETED" }), NOW)).includes("unlocked"), "completed");
  assert(bodyOf(messages.rewardsCard(pass({ status: "PAID" }), NOW)).includes("has been paid"), "paid");
  assert(bodyOf(messages.rewardsCard(pass({ status: "EXPIRED" }), NOW)).includes("has ended"), "expired");
  assert(bodyOf(messages.rewardsCard(pass({ enrolled: false }), NOW)).includes("don't have"), "not enrolled");
  assert(bodyOf(messages.rewardsCard(null, NOW)).includes("don't have"), "null");
});

await test("after deposit: progress while active, unlock once, nothing after", () => {
  const active = messages.depositProgressMessage(pass(), {}, NOW);
  assert(active.includes("40%") && active.includes("$6 to unlock"), active);
  const unlocked = messages.depositProgressMessage(pass({ status: "COMPLETED" }), {}, NOW);
  assert(bodyOf(unlocked).includes("unlocked your ₦5,000"), bodyOf(unlocked));
  assert(messages.depositProgressMessage(pass({ status: "COMPLETED" }), { alreadyCelebrated: true }, NOW) === null, "repeated");
  assert(messages.depositProgressMessage(pass({ status: "PAID" }), {}, NOW) === null, "paid");
  assert(messages.depositProgressMessage(pass({ status: "EXPIRED" }), {}, NOW) === null, "expired");
});

await test("WhatsApp limits: button titles ≤20, body ≤1024, menu row ≤24/72", () => {
  const msgs = [
    ...["ACTIVE", "COMPLETED", "PAID", "EXPIRED"].map((status) => messages.rewardsCard(pass({ status }), NOW)),
    messages.kycVerifiedNudge(pass(), NOW),
    messages.depositProgressMessage(pass({ status: "COMPLETED" }), {}, NOW),
  ];
  for (const m of msgs) {
    assert(m.interactive.body.text.length <= 1024, "body too long");
    for (const b of m.interactive.action.buttons) assert(b.reply.title.length <= 20, b.reply.title);
  }
  assert(messages.REWARDS_MENU_ROW.title.length <= 24, "row title");
  assert(messages.REWARDS_MENU_ROW.description.length <= 72, "row description");
});

// ── Typed requests never steal an existing intent ────────────────────
const TEXT_CASES = [
  ["my rewards", true],
  ["Rewards", true],
  ["bonus", true],
  ["what's my welcome bonus?", true],
  ["how much have I earned", true],
  ["withdraw my bonus", false],
  ["deposit", false],
  ["balance", false],
  ["swap", false],
  ["cancel", false],
  ["hello", false],
  ["menu", false],
  ["5000", false],
  ["I don't want bonus", false],
  ["my phone was stolen", false],
];
for (const [text, expected] of TEXT_CASES) {
  await test(`intent: "${text}" → ${expected ? "rewards" : "not rewards"}`, () => {
    assert(isRewardsRequest(text) === expected, `got ${!expected}`);
  });
}

// ── Switched on ──────────────────────────────────────────────────────
process.env.REWARDS_ENABLED = "true";

await test("on: one menu row", () => {
  const rows = handlers.rewardsMenuRows();
  assert(rows.length === 1 && rows[0].id === "REWARDS_VIEW", JSON.stringify(rows));
});

await test("on: unknown ids are still not claimed", async () => {
  const r = recorder();
  for (const id of ["DEPOSIT_CRYPTO", "CONFIRM_DEPOSIT_PAYMENT", "WA|USDT|TRON", "SETTINGS"]) {
    const handled = await handlers.handleRewardsAction({
      actionId: id, phone: "+234", phone_number_id: "1", deps: r.deps,
    });
    assert(handled === false, `${id} claimed`);
  }
  assert(r.calls.length === 0, "something was sent");
});

await test("on + API down: card tap says unavailable and shows the menu", async () => {
  const r = recorder();
  await runWithUserContext("+234", async () => {
    const handled = await handlers.handleRewardsAction({
      actionId: "REWARDS_VIEW", phone: "+234", phone_number_id: "1", deps: r.deps,
    });
    assert(handled === true, "not handled");
  });
  assert(bodyOf(r.calls[0][1]) === messages.REWARDS_UNAVAILABLE, JSON.stringify(r.calls));
  assert(r.calls[1][0] === "menu", "no menu");
});

await test("on + API down: signup / KYC / deposit hooks send nothing, never throw", async () => {
  const r = recorder();
  const args = { phone: "+234", phone_number_id: "1", sendWhatsApp: r.deps.sendWhatsApp };
  await runWithUserContext("+234", async () => {
    await handlers.afterSignup(args);
    await handlers.afterKycVerified(args);
    await handlers.afterDepositConfirmed(args);
  });
  // Outside a user context getToken() throws — must still be swallowed.
  await handlers.afterSignup(args);
  assert(r.calls.length === 0, "something was sent");
});

await test("on + hook whose send throws: error is swallowed", async () => {
  process.env.REWARDS_STUB = "true";
  await handlers.afterSignup({
    phone: "+234", phone_number_id: "1",
    sendWhatsApp: async () => { throw new Error("boom"); },
  });
  delete process.env.REWARDS_STUB;
});

process.env.REWARDS_STUB = "true";

await test("on + stub: card, Deposit now → DEPOSIT flow, main menu", async () => {
  const r = recorder();
  const tap = (actionId) =>
    handlers.handleRewardsAction({ actionId, phone: "+234", phone_number_id: "1", deps: r.deps });
  await tap("REWARDS_VIEW");
  await tap("REWARDS_DEPOSIT");
  await tap("REWARDS_MENU");
  assert(bodyOf(r.calls[0][1]).includes("Welcome reward"), "no card");
  assert(r.calls[1][0] === "flow" && r.calls[1][1] === "DEPOSIT", JSON.stringify(r.calls[1]));
  assert(r.calls[2][0] === "menu", "no menu");
});

await test("on + stub: typed request answered; hooks send their messages", async () => {
  const r = recorder();
  const handled = await handlers.maybeHandleRewardsText({
    text: "my bonus", phone: "+234", phone_number_id: "1", deps: r.deps,
  });
  assert(handled === true, "not handled");
  const args = { phone: "+234", phone_number_id: "1", sendWhatsApp: r.deps.sendWhatsApp };
  await handlers.afterSignup(args);
  await handlers.afterKycVerified(args);
  await handlers.afterDepositConfirmed(args);
  // The card already showed 40%, so the deposit hook doesn't repeat 40%.
  assert(r.calls.length === 3, `expected 3 sends, got ${r.calls.length}`);
});

await test("on: unlock message is sent once per user, then remembered", async () => {
  delete process.env.REWARDS_STUB;
  const { STUB_WELCOME_PASS: stub } = await import("../src/rewards/fixtures.js");
  const saved = stub.data.status;
  stub.data.status = "COMPLETED";
  process.env.REWARDS_STUB = "true";
  try {
    const r = recorder();
    const args = { phone: "+2349990000001", phone_number_id: "1", sendWhatsApp: r.deps.sendWhatsApp };
    await handlers.afterDepositConfirmed(args);
    await handlers.afterDepositConfirmed(args);
    assert(r.calls.length === 1, `expected 1 unlock message, got ${r.calls.length}`);
    const { getSession } = await import("../src/services/session.service.js");
    const s = await getSession("+2349990000001");
    assert(s.data.rewards?.celebrated === true, "not remembered");
  } finally {
    stub.data.status = saved;
  }
});

// ── After-message progress check ─────────────────────────────────────
// Deposits are announced by another service; the bot notices new progress
// when the user next writes. These pin down when it speaks and when it stays
// quiet.
{
  const { updateSession, getSession } = await import("../src/services/session.service.js");
  const { STUB_WELCOME_PASS: stub } = await import("../src/rewards/fixtures.js");
  const original = { ...stub.data };
  const setStub = (patch) => Object.assign(stub.data, original, patch);
  const LATER = () => Date.now() + handlers.PROGRESS_CHECK_INTERVAL_MS + 1000;
  let n = 0;
  const newUser = async (data = { authenticated: true }) => {
    const phone = `+23480000${String(++n).padStart(5, "0")}`;
    await updateSession(phone, { data });
    return phone;
  };
  const check = (phone, r, now) =>
    handlers.afterUserMessage({ phone, phone_number_id: "1", sendWhatsApp: r.deps.sendWhatsApp, now });

  process.env.REWARDS_STUB = "true";

  await test("after-message: off → nothing", async () => {
    delete process.env.REWARDS_ENABLED;
    const r = recorder();
    await check(await newUser(), r);
    process.env.REWARDS_ENABLED = "true";
    assert(r.calls.length === 0, "sent while off");
  });

  await test("after-message: signed out or mid-flow → nothing", async () => {
    setStub({});
    const r = recorder();
    await check(await newUser({ authenticated: false }), r);
    await check(await newUser({ authenticated: true, pendingDeposit: true }), r);
    assert(r.calls.length === 0, JSON.stringify(r.calls));
  });

  await test("after-message: shows progress, then only when it changes", async () => {
    setStub({ progressPct: 40 });
    const r = recorder();
    const phone = await newUser();
    await check(phone, r);                 // first time, 40% → shown
    await check(phone, r);                 // within the interval → no call, nothing
    await check(phone, r, LATER());        // same 40% → nothing
    setStub({ progressPct: 60, cumulativeUsd: 6, amountLeftUsd: 4 });
    await check(phone, r, LATER());        // moved to 60% → shown
    assert(r.calls.length === 2, `expected 2, got ${r.calls.length}`);
    assert(bodyOf(r.calls[0][1]).includes("40%"), bodyOf(r.calls[0][1]));
    assert(bodyOf(r.calls[1][1]).includes("🟩🟩🟩🟩🟩🟩⬜⬜⬜⬜ 60%"), bodyOf(r.calls[1][1]));
  });

  await test("after-message: 0% on first check → nothing", async () => {
    setStub({ progressPct: 0, cumulativeUsd: 0, amountLeftUsd: 10 });
    const r = recorder();
    await check(await newUser(), r);
    assert(r.calls.length === 0, "sent at 0%");
  });

  await test("after-message: no repeat after the deposit hook or the card", async () => {
    setStub({ progressPct: 70 });
    const r = recorder();
    const phone = await newUser();
    await handlers.afterDepositConfirmed({ phone, phone_number_id: "1", sendWhatsApp: r.deps.sendWhatsApp });
    await check(phone, r, LATER());
    const phone2 = await newUser();
    await handlers.handleRewardsAction({ actionId: "REWARDS_VIEW", phone: phone2, phone_number_id: "1", deps: r.deps });
    await check(phone2, r, LATER());
    assert(r.calls.length === 2, `expected deposit update + card only, got ${r.calls.length}`);
  });

  await test("after-message: unlock once, then no more checks", async () => {
    setStub({ status: "COMPLETED", progressPct: 100 });
    const r = recorder();
    const phone = await newUser();
    await check(phone, r);
    await check(phone, r, LATER());
    assert(r.calls.length === 1 && bodyOf(r.calls[0][1]).includes("unlocked"), JSON.stringify(r.calls));
    assert((await getSession(phone)).data.rewards.noReward === true, "kept checking");
  });

  await test("after-message: no reward (not enrolled / expired / paid) → silent, stops checking", async () => {
    for (const patch of [{ enrolled: false }, { status: "EXPIRED" }, { status: "PAID" }]) {
      setStub(patch);
      const r = recorder();
      const phone = await newUser();
      await check(phone, r);
      assert(r.calls.length === 0, `sent for ${JSON.stringify(patch)}`);
      assert((await getSession(phone)).data.rewards.noReward === true, `kept checking for ${JSON.stringify(patch)}`);
    }
  });

  await test("after-message: API down → silent, waits before retrying", async () => {
    delete process.env.REWARDS_STUB;
    const r = recorder();
    const phone = await newUser();
    await runWithUserContext(phone, () => check(phone, r));
    process.env.REWARDS_STUB = "true";
    const state = (await getSession(phone)).data.rewards;
    assert(r.calls.length === 0, "sent");
    assert(state.lastCheckedAt && !state.noReward, JSON.stringify(state));
  });

  Object.assign(stub.data, original);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
