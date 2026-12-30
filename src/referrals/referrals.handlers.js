// referrals/referrals.handlers.js
//
// The only entry points webhook.js calls for Refer & Earn. Like the rewards
// hooks, each one:
//   - returns at once when REFERRALS_ENABLED is not "true" (the cash-out hooks
//     instead check a flag that only this module sets, so a cash-out started
//     while the switch was on can finish);
//   - catches its own errors, so a referral failure never breaks signup, KYC
//     or a withdrawal;
//   - gets webhook.js's own senders and flow starters through `deps`, so
//     nothing here reaches into the router.
//
// State lives in two places:
//   session.data.referrals          the signup question, a typed code or a
//                                   typed amount ({ step, fromSignup, at, … })
//   session.data.withdraw.referralCashout
//                                   marks a withdrawal as a referral cash-out.
//                                   The cash-out goes through the existing
//                                   withdrawal steps (region, country, bank,
//                                   account, confirm, PIN). It skips only the
//                                   coin and quote and, at the end, calls
//                                   POST /referrals/cashouts instead of
//                                   /withdrawal/execute.

import { clearedFlowState, describeFlowState } from "../ai/flowState.js";
import { getSession, updateSession } from "../services/session.service.js";
import { fetchBanks } from "../services/withdrawal.service.js";
import { SIGNUP_CHECK_TIMEOUT_MS, STEP_TTL_MS, referralsEnabled } from "./config.js";
import {
  ENTER_CODE_PROMPT,
  REFERRALS_MENU_ROW,
  REFERRALS_UNAVAILABLE,
  REF_IDS,
  activityMessage,
  askCodeMessage,
  canCashOut,
  cashoutAmountMessage,
  cashoutNotAvailableMessage,
  cashoutPinPrompt,
  cashoutRegionMessage,
  cashoutSubmittedMessage,
  cashoutsMessage,
  codeAppliedMessage,
  codeRefusedMessage,
  earningsMessage,
  enterAmountPrompt,
  referralScreen,
  shareMessages,
} from "./referrals.messages.js";
import {
  applyReferralCode,
  fetchReferralActivity,
  fetchReferralCashouts,
  fetchReferralEarnings,
  fetchReferralSummary,
  requestReferralCashout,
} from "./referrals.service.js";
import { isReferralRequest, startsExistingFlow } from "./referralsIntent.js";
import { formatUsd } from "../rewards/rewards.messages.js";
import { wordsToNumbers } from "../utils/spokenNumbers.js";
import { scoreKeywordIntents } from "../utils/intentKeywords.js";

const OUR_IDS = new Set(Object.values(REF_IDS));

/** The PIN Flow context for a referral cash-out. */
export const CASHOUT_PIN_CONTEXT = "REFERRAL_CASHOUT";

/** The withdraw step while that PIN Flow is open (see ai/flowState.js). */
export const CASHOUT_PIN_STEP = "ENTER_REFERRAL_CASHOUT_PIN";

/** Refusals after which another code cannot help. */
const FINAL_CODE_REFUSALS = /already been applied|before your identity|not open right now/i;

/** Refusals after which the same cash-out can go ahead with the right PIN. */
const PIN_REFUSALS = /invalid pin|pin_required|pin is required/i;

/** Not-verified onboarding stages: a friend's code can still be added. */
const VERIFIED_STAGES = new Set(["NinVerified", "BvnVerified"]);

async function safe(label, fn, fallback) {
  try {
    return await fn();
  } catch (err) {
    console.error(`[referrals] ${label} failed:`, err?.message || err);
    return fallback;
  }
}

async function readState(phone) {
  const session = await getSession(phone);
  return session.data?.referrals || {};
}

/** Replace session.data.referrals (null clears it). */
async function writeState(phone, next) {
  await updateSession(phone, { data: { referrals: next } });
}

/**
 * Start a referral step the user just tapped. Drops any flow left unfinished
 * before it: that flow's state wins in describeFlowState, so it would take
 * the amount or code typed next ("3.6" → "choose where you're withdrawing to").
 */
async function startStep(phone, next) {
  const session = await getSession(phone);
  await updateSession(phone, { data: { ...clearedFlowState(session.data), referrals: next } });
}

function canEnterCode(sessionData) {
  const d = sessionData || {};
  if (d.isFullyOnboarded === true) return false;
  return !VERIFIED_STAGES.has(d.onboardingStage);
}

/** Extra main-menu row; empty when referrals are off. */
export function referralsMenuRows() {
  return referralsEnabled() ? [REFERRALS_MENU_ROW] : [];
}

/** A "Refer & Earn" button for other cards (the rewards card); null when off. */
export function referralsButton() {
  return referralsEnabled()
    ? { type: "reply", reply: { id: REF_IDS.VIEW, title: "Refer & Earn" } }
    : null;
}

// ── Screens ─────────────────────────────────────────────────────────

async function showScreen(phone, phone_number_id, deps) {
  const res = await fetchReferralSummary();
  if (!res.ok) {
    await deps.sendWhatsApp(phone, res.status === 401 ? res.message : REFERRALS_UNAVAILABLE, phone_number_id);
    await deps.sendMainMenu(phone, phone_number_id);
    return;
  }
  const session = await getSession(phone);
  await deps.sendWhatsApp(
    phone,
    referralScreen(res.data, { canEnterCode: canEnterCode(session.data) }),
    phone_number_id,
  );
}

async function share(phone, phone_number_id, deps) {
  const res = await fetchReferralSummary();
  if (!res.ok) {
    await deps.sendWhatsApp(phone, REFERRALS_UNAVAILABLE, phone_number_id);
    return;
  }
  for (const m of shareMessages(res.data)) {
    await deps.sendWhatsApp(phone, m, phone_number_id);
  }
}

async function showActivity(phone, phone_number_id, deps) {
  const res = await fetchReferralActivity();
  await deps.sendWhatsApp(phone, res.ok ? activityMessage(res.data) : res.message, phone_number_id);
}

async function showEarnings(phone, phone_number_id, deps, page) {
  const res = await fetchReferralEarnings(page);
  if (!res.ok) {
    await deps.sendWhatsApp(phone, res.message, phone_number_id);
    return;
  }
  // Remember the page so "See more" knows what comes next.
  const state = await readState(phone);
  await writeState(phone, { ...state, earningsPage: res.data.pageNo });
  await deps.sendWhatsApp(phone, earningsMessage(res.data), phone_number_id);
}

async function showCashouts(phone, phone_number_id, deps) {
  const res = await fetchReferralCashouts();
  await deps.sendWhatsApp(phone, res.ok ? cashoutsMessage(res.data) : res.message, phone_number_id);
}

// ── Entering a friend's code ────────────────────────────────────────

/**
 * After signup, before the "You're almost there" message that carries the
 * KYC form. Asks "Got a referral code?"
 * when the programme is open. Returns true if it asked: the caller must then
 * NOT open the KYC form, because the answer opens it. Returns false (and the
 * caller opens the KYC form as before) when off, closed, slow or failing.
 */
export async function askReferralCodeAfterSignup({ phone, phone_number_id, sendWhatsApp }) {
  if (!referralsEnabled()) return false;
  return safe(
    "askReferralCodeAfterSignup",
    async () => {
      const res = await fetchReferralSummary({ timeout: SIGNUP_CHECK_TIMEOUT_MS });
      if (!res.ok || !res.data.programmeEnabled) return false;
      await writeState(phone, { step: "ASK_CODE", fromSignup: true, at: Date.now() });
      const sent = await sendWhatsApp(phone, askCodeMessage(), phone_number_id);
      if (sent === false) {
        // WhatsApp refused it: forget the question so the KYC form opens now.
        await writeState(phone, null);
        return false;
      }
      return true;
    },
    false,
  );
}

async function promptForCode(phone, phone_number_id, deps, fromSignup) {
  await startStep(phone, { step: "ENTER_CODE", fromSignup, at: Date.now() });
  await deps.sendWhatsApp(phone, ENTER_CODE_PROMPT, phone_number_id);
}

/** Leave the code step: back to the KYC form at signup, else the main menu. */
async function finishCodeStep(phone, phone_number_id, deps, fromSignup) {
  await writeState(phone, null);
  if (fromSignup) {
    const sent = await deps.sendSignupKycForm(phone, phone_number_id);
    if (!sent) await deps.sendMainMenu(phone, phone_number_id);
    return;
  }
  await deps.sendMainMenu(phone, phone_number_id);
}

async function submitCode(phone, phone_number_id, deps, code, fromSignup) {
  const res = await applyReferralCode(code);
  if (res.ok) {
    const applied = res.data?.code || String(code).trim().toUpperCase();
    await deps.sendWhatsApp(phone, codeAppliedMessage(applied), phone_number_id);
    await finishCodeStep(phone, phone_number_id, deps, fromSignup);
    return;
  }
  const canRetry = !FINAL_CODE_REFUSALS.test(res.message) && res.status !== 401;
  // Stay on ENTER_CODE when another code could work, so typing one just works.
  await writeState(phone, canRetry ? { step: "ENTER_CODE", fromSignup, at: Date.now() } : null);
  await deps.sendWhatsApp(phone, codeRefusedMessage(res.message, { canRetry, fromSignup }), phone_number_id);
}

// ── Cash-out ────────────────────────────────────────────────────────

async function startCashout(phone, phone_number_id, deps) {
  const res = await fetchReferralSummary();
  if (!res.ok) {
    await deps.sendWhatsApp(phone, res.message, phone_number_id);
    return;
  }
  const s = res.data;
  if (!canCashOut(s)) {
    await deps.sendWhatsApp(phone, cashoutNotAvailableMessage(s), phone_number_id);
    return;
  }
  await startStep(phone, {
    step: "CHOOSE_AMOUNT",
    availableUsd: s.availableUsd,
    minCashoutUsd: s.minCashoutUsd,
    at: Date.now(),
  });
  await deps.sendWhatsApp(phone, cashoutAmountMessage(s), phone_number_id);
}

/** Parse "$12.50", "12.5", "1,000" → a positive number, else null. */
export function parseUsd(text) {
  const cleaned = String(text || "").replace(/[$,\s]|usd|dollars?/gi, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return n > 0 ? n : null;
}

/**
 * The amount in a typed reply at the amount step. A bare amount ("11",
 * "$11", "11 usd") or a sentence holding exactly one ("I want 11",
 * "cash out eleven dollars"). Returns the number, "many" when more than one
 * amount is given ("11 or 12"), or null when there is none.
 */
export function amountInText(text) {
  const direct = parseUsd(text);
  if (direct !== null) return direct;
  const words = wordsToNumbers(String(text || "")).replace(/(\d),(?=\d{3}\b)/g, "$1");
  const nums = (words.match(/(?<![\d.-])\d+(?:\.\d+)?(?![\d.])/g) || []).map(Number).filter((n) => n > 0);
  if (nums.length === 1) return nums[0];
  return nums.length > 1 ? "many" : null;
}

/**
 * At the cash-out amount step, "withdraw 11" or "cash out 11" means "cash out
 * $11 of my referral earnings", not "start a crypto withdrawal". Only when
 * withdraw is the one flow the words name AND there is one amount: a bare
 * "withdraw", or "deposit 5000" / "swap 11", still leaves for that flow.
 */
function isWithdrawAmountAtCashout(state, raw) {
  if (state.step !== "ENTER_AMOUNT") return false;
  const { flows, cancel, negated } = scoreKeywordIntents(raw);
  if (cancel || negated || flows.length !== 1 || flows[0].flow !== "WITHDRAW") return false;
  return typeof amountInText(raw) === "number";
}

/**
 * Hand over to the withdrawal steps. `amount` null = everything available
 * (left out of the request, so the backend takes the whole balance).
 */
async function beginWithdrawalSteps(phone, phone_number_id, deps, amount, availableUsd) {
  const amountText = amount === null ? `${formatUsd(availableUsd)} (all)` : formatUsd(amount);
  await startStep(phone, null);
  await updateSession(phone, {
    data: {
      withdraw: {
        step: "SELECT_WITHDRAW_REGION",
        referralCashout: { amountUsd: amount, amountText },
      },
    },
  });
  await deps.sendWhatsApp(phone, cashoutRegionMessage(amountText), phone_number_id);
}

/**
 * Hook at the top of startWithdrawAssetSelection: once the country and
 * channel are known, a referral cash-out skips the coin and the quote and
 * goes straight to the bank list, exactly as a withdrawal does after its
 * quote is accepted. Returns true if this was a referral cash-out.
 */
export async function continueReferralCashout({ phone, phone_number_id, deps }) {
  const w = await safe("read cash-out", async () => (await getSession(phone)).data?.withdraw, null);
  if (!w?.referralCashout) return false;

  await safe(
    "continueReferralCashout",
    async () => {
      const banksRes = await fetchBanks(w.countryCode || "ng", w.channelId);
      if (!banksRes.success || !banksRes.data?.length) {
        await deps.sendWhatsApp(
          phone,
          "⚠️ Unable to load banks right now. Please try again later.",
          phone_number_id,
        );
        return;
      }
      const banks = banksRes.data;
      const fresh = await getSession(phone);
      await updateSession(phone, {
        data: {
          withdraw: {
            ...fresh.data.withdraw,
            banks,
            currentBankPage: 0,
            step: "SELECT_BANK",
          },
        },
      });
      const sent = await deps.triggerBankSelectionFlow(phone, phone_number_id, banks);
      if (!sent) await deps.sendPaginatedBanksMenu(phone, phone_number_id, banks, 0);
    },
  );
  return true;
}

/**
 * Hook on "Yes, Withdraw" (ACCOUNT_CONFIRM_YES): a referral cash-out has no
 * quote to refresh, so it goes straight to the PIN. Returns true if handled.
 */
export async function confirmReferralCashout({ phone, phone_number_id, deps }) {
  const w = await safe("read cash-out", async () => (await getSession(phone)).data?.withdraw, null);
  if (!w?.referralCashout) return false;

  const ok = await safe(
    "confirmReferralCashout",
    async () => {
      await updateSession(phone, { data: { withdraw: { ...w, step: CASHOUT_PIN_STEP } } });
      await deps.triggerPinFlow(phone, phone_number_id, CASHOUT_PIN_CONTEXT, cashoutPinPrompt(w));
      return true;
    },
    false,
  );
  if (!ok) {
    await safe("confirm fallback", async () => {
      await updateSession(phone, { data: { withdraw: null } });
      await deps.sendWhatsApp(phone, "⚠️ Something went wrong with your cash-out. Please try again from Refer & Earn.", phone_number_id);
      await deps.sendMainMenu(phone, phone_number_id);
    });
  }
  return true;
}

/** The PIN Flow came back for a referral cash-out: send it. */
export async function submitReferralCashout({ phone, phone_number_id, pin, deps }) {
  const ok = await safe(
    "submitReferralCashout",
    async () => {
      await sendCashout({ phone, phone_number_id, pin, deps });
      return true;
    },
    false,
  );
  if (!ok) {
    await safe("submit fallback", async () => {
      await deps.sendWhatsApp(phone, "⚠️ We couldn't submit your cash-out. Please check My cash-outs before trying again.", phone_number_id);
      await deps.sendMainMenu(phone, phone_number_id);
    });
  }
}

async function sendCashout({ phone, phone_number_id, pin, deps }) {
  const session = await getSession(phone);
  const w = session.data?.withdraw;
  if (!w?.referralCashout) {
    await deps.sendWhatsApp(
      phone,
      "⚠️ That cash-out has expired. Please start again from Refer & Earn.",
      phone_number_id,
    );
    await deps.sendMainMenu(phone, phone_number_id);
    return;
  }

  const res = await requestReferralCashout({
    amount: w.referralCashout.amountUsd,
    channelId: w.channelId,
    networkId: w.networkId,
    accountNumber: w.accountNumber,
    accountName: w.accountName,
    pin,
  });

  if (res.ok) {
    await updateSession(phone, { data: { withdraw: null } });
    await deps.sendWhatsApp(phone, cashoutSubmittedMessage(res.data), phone_number_id);
    await deps.sendMainMenu(phone, phone_number_id);
    return;
  }

  if (PIN_REFUSALS.test(res.message)) {
    // Keep the cash-out; the backend counts wrong PINs towards its lockout.
    await deps.triggerPinFlow(
      phone,
      phone_number_id,
      CASHOUT_PIN_CONTEXT,
      "❌ That PIN wasn't right. Please enter your PIN again:",
    );
    return;
  }

  await updateSession(phone, { data: { withdraw: null } });
  await deps.sendWhatsApp(phone, `⚠️ ${res.message}`, phone_number_id);
  await deps.sendMainMenu(phone, phone_number_id);
}

// ── Taps ────────────────────────────────────────────────────────────

/**
 * A list or button tap. Returns true only if the id was a referral id and it
 * was handled; false means "not mine", and the caller carries on as before.
 */
export async function handleReferralAction({ actionId, phone, phone_number_id, deps }) {
  if (!OUR_IDS.has(actionId)) return false;

  // The signup question must still lead to the KYC form even if the switch
  // was turned off after it was asked.
  const state = await safe("read state", () => readState(phone), {});

  // Switched off: a tap on an old Refer & Earn message still gets a reply,
  // never silence. (The signup question still leads on to the KYC form.)
  if (!referralsEnabled() && !state.fromSignup) {
    await safe("off reply", async () => {
      await writeState(phone, null);
      await deps.sendWhatsApp(phone, "ℹ️ Refer & Earn isn't available right now.", phone_number_id);
      await deps.sendMainMenu(phone, phone_number_id);
    });
    return true;
  }

  const ok = await safe(
    `action ${actionId}`,
    async () => {
      switch (actionId) {
        case REF_IDS.VIEW:
          await showScreen(phone, phone_number_id, deps);
          break;
        case REF_IDS.SHARE:
          await share(phone, phone_number_id, deps);
          break;
        case REF_IDS.ACTIVITY:
          await showActivity(phone, phone_number_id, deps);
          break;
        case REF_IDS.EARNINGS:
          await showEarnings(phone, phone_number_id, deps, 1);
          break;
        case REF_IDS.EARNINGS_MORE:
          await showEarnings(phone, phone_number_id, deps, (state.earningsPage || 1) + 1);
          break;
        case REF_IDS.CASHOUTS:
          await showCashouts(phone, phone_number_id, deps);
          break;
        case REF_IDS.CASHOUT:
          await startCashout(phone, phone_number_id, deps);
          break;
        case REF_IDS.CASHOUT_ALL:
          if (state.step !== "CHOOSE_AMOUNT") {
            await startCashout(phone, phone_number_id, deps);
          } else {
            await beginWithdrawalSteps(phone, phone_number_id, deps, null, state.availableUsd);
          }
          break;
        case REF_IDS.CASHOUT_OTHER:
          if (state.step !== "CHOOSE_AMOUNT" && state.step !== "ENTER_AMOUNT") {
            await startCashout(phone, phone_number_id, deps);
          } else {
            await startStep(phone, { ...state, step: "ENTER_AMOUNT", at: Date.now() });
            await deps.sendWhatsApp(
              phone,
              enterAmountPrompt(state.minCashoutUsd, state.availableUsd),
              phone_number_id,
            );
          }
          break;
        case REF_IDS.CANCEL:
          await writeState(phone, null);
          await deps.sendWhatsApp(phone, "❌ Cash-out cancelled.", phone_number_id);
          await deps.sendMainMenu(phone, phone_number_id);
          break;
        case REF_IDS.ENTER_CODE:
          await promptForCode(phone, phone_number_id, deps, false);
          break;
        case REF_IDS.CODE_YES:
        case REF_IDS.CODE_RETRY:
          await promptForCode(phone, phone_number_id, deps, !!state.fromSignup);
          break;
        case REF_IDS.CODE_SKIP:
          await finishCodeStep(phone, phone_number_id, deps, !!state.fromSignup);
          break;
        case REF_IDS.MENU:
        default:
          await writeState(phone, null);
          await deps.sendMainMenu(phone, phone_number_id);
      }
      return true;
    },
    false,
  );

  if (!ok) {
    // The tap was ours either way. At signup, never leave a user without the
    // KYC form; elsewhere, leave them at the menu rather than with no reply.
    await safe("fallback", () =>
      state.fromSignup
        ? finishCodeStep(phone, phone_number_id, deps, true)
        : deps.sendMainMenu(phone, phone_number_id),
    );
  }
  return true;
}

// ── Typed text ──────────────────────────────────────────────────────

const YES = /^(y|yes|yeah|yep|ok|okay|sure|i do|i have one|yes i have one)$/i;
const NO = /^(n|no|nope|nah|skip|no skip|none|i dont|i don't|i don't have|no code)$/i;
const LEAVE = /^(cancel|stop|menu|main menu|back|exit)$/i;
const CODE_LIKE = /^[a-z0-9-]{4,16}$/i;

/**
 * Unprompted, at the signup question, only something that clearly looks
 * like a code is taken as one (RXWKWH, ab12cd). "hello" or "thanks" is not.
 */
function looksLikeCode(raw) {
  return CODE_LIKE.test(raw) && (/\d/.test(raw) || raw === raw.toUpperCase());
}

/**
 * A typed message while a referral step is waiting (the signup question, a
 * code or an amount). Runs before the intent router on every text message,
 * so it must never throw and must let go of anything that isn't for it:
 *   - no referral step, or another flow has taken over   → not ours
 *   - step older than STEP_TTL_MS, or text starts a flow → cleared, not ours
 *   - at the signup question, anything other than yes / no / a code means
 *     "carry on": the KYC form is sent (so it is never lost) and the text
 *     is not used
 *   - at the code step, a sentence (not one word) is cleared and passed on
 * Returns true only when it replied.
 */
export async function maybeHandleReferralStepText({ text, phone, phone_number_id, deps }) {
  try {
    const session = await getSession(phone);
    const state = session.data?.referrals || {};
    if (!state.step || state.step === "CHOOSE_AMOUNT") return false;

    // Another flow took over (its state wins in describeFlowState).
    if (describeFlowState(session.data).flow !== "REFERRAL") return false;

    const stale = !state.at || Date.now() - state.at > STEP_TTL_MS;
    const raw = String(text || "").trim();
    const fromSignup = !!state.fromSignup;

    if (stale || (startsExistingFlow(raw) && !isWithdrawAmountAtCashout(state, raw))) {
      await writeState(phone, null);
      // A user at the signup question still needs the KYC form. Stale or
      // not, the existing KYC reminder (on their next return) covers them;
      // here the text goes on to the normal router.
      return false;
    }

    if (state.step === "ENTER_AMOUNT") {
      if (LEAVE.test(raw)) {
        await writeState(phone, null);
        await deps.sendWhatsApp(phone, "❌ Cash-out cancelled.", phone_number_id);
        await deps.sendMainMenu(phone, phone_number_id);
        return true;
      }
      const found = amountInText(raw);
      const amount = typeof found === "number" ? found : null;
      const min = state.minCashoutUsd;
      if (amount === null) {
        if (found === null && /\s/.test(raw)) {
          // A sentence with no amount in it (a question): let the normal
          // router answer it, but KEEP the step. Clearing it here left the
          // router re-prompting for an amount nobody was waiting for, so the
          // amount typed next went to the main menu instead.
          return false;
        }
        await deps.sendWhatsApp(phone, `⚠️ Please type an amount in US dollars, like *${min ?? 10}*, or type *cancel*.`, phone_number_id);
      } else if (min !== null && min !== undefined && amount < min) {
        await deps.sendWhatsApp(phone, `⚠️ The minimum cash-out is ${formatUsd(min)}. Please type a bigger amount.`, phone_number_id);
      } else if (amount > state.availableUsd) {
        await deps.sendWhatsApp(phone, `⚠️ You can cash out at most ${formatUsd(state.availableUsd)}. Please type a smaller amount.`, phone_number_id);
      } else {
        await beginWithdrawalSteps(phone, phone_number_id, deps, amount, state.availableUsd);
      }
      return true;
    }

    if (state.step === "ASK_CODE") {
      if (YES.test(raw)) {
        await promptForCode(phone, phone_number_id, deps, fromSignup);
      } else if (looksLikeCode(raw)) {
        // They typed the code straight away.
        await submitCode(phone, phone_number_id, deps, raw, fromSignup);
      } else {
        // "No", or anything else: carry on to identity verification.
        await finishCodeStep(phone, phone_number_id, deps, fromSignup);
      }
      return true;
    }

    if (state.step === "ENTER_CODE") {
      if (NO.test(raw) || LEAVE.test(raw)) {
        await finishCodeStep(phone, phone_number_id, deps, fromSignup);
        return true;
      }
      if (CODE_LIKE.test(raw)) {
        await submitCode(phone, phone_number_id, deps, raw, fromSignup);
        return true;
      }
      if (/\s/.test(raw) && !fromSignup) {
        // A sentence, not a code: let the normal router answer it.
        await writeState(phone, null);
        return false;
      }
      await deps.sendWhatsApp(
        phone,
        `⚠️ A referral code is one word of letters and numbers, like *RXWKWH*. Type it again, or type *skip*.`,
        phone_number_id,
      );
      return true;
    }

    return false;
  } catch (err) {
    console.error("[referrals] step text failed:", err?.message || err);
    // Never leave a user unanswered: drop the step and let the router reply.
    try {
      await writeState(phone, null);
    } catch {
      /* nothing more to do */
    }
    return false;
  }
}

/**
 * Typed "referral" / "my code". Only called when the user is signed in and
 * NOT in the middle of a flow. Returns true if it was answered.
 */
export async function maybeHandleReferralText({ text, phone, phone_number_id, deps }) {
  if (!referralsEnabled() || !isReferralRequest(text)) return false;
  return safe(
    "text",
    async () => {
      await showScreen(phone, phone_number_id, deps);
      return true;
    },
    false,
  );
}
