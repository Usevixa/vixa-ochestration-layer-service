// rewards/rewards.handlers.js
//
// The only entry points webhook.js calls. Each one:
//   - returns at once when REWARDS_ENABLED is not "true";
//   - runs AFTER the existing step it is attached to has done its work;
//   - catches every error, so a rewards failure can never break signup, KYC,
//     deposits or the menu.
//
// webhook.js passes in its own sendWhatsApp / sendMainMenu / startFlow rather
// than this module importing them, so nothing here reaches into the router.

import { describeFlowState } from "../ai/flowState.js";
import { getSession, updateSession } from "../services/session.service.js";
import { rewardsEnabled } from "./config.js";
import { fetchWelcomePass, isPassActive } from "./rewards.service.js";
import {
  REWARD_IDS,
  REWARDS_MENU_ROW,
  REWARDS_UNAVAILABLE,
  depositProgressMessage,
  kycVerifiedNudge,
  rewardsCard,
  welcomePassMessage,
} from "./rewards.messages.js";
import { isRewardsRequest } from "./rewardsIntent.js";
import { referralsButton } from "../referrals/referrals.handlers.js";

const OUR_IDS = new Set(Object.values(REWARD_IDS));

async function safe(label, fn, fallback) {
  try {
    return await fn();
  } catch (err) {
    console.error(`[rewards] ${label} failed:`, err?.message || err);
    return fallback;
  }
}

/**
 * How often, at most, the after-message check calls the API for one user.
 * Deposits take minutes to land, so checking on every message is wasted calls.
 */
export const PROGRESS_CHECK_INTERVAL_MS = 2 * 60 * 1000;

async function readRewardsState(phone) {
  const session = await getSession(phone);
  return session.data?.rewards || {};
}

/** Merge into session.data.rewards, the only session key this module writes. */
async function writeRewardsState(phone, patch) {
  const current = await readRewardsState(phone);
  await updateSession(phone, { data: { rewards: { ...current, ...patch } } });
}

/**
 * Remember what the user has just been shown, so the after-message check only
 * speaks up when the backend's figures have moved since. A pass that can no
 * longer change (not enrolled, expired, paid) switches the check off for
 * this user.
 */
async function rememberSeen(phone, pass) {
  if (!pass) return;
  const patch = { lastCheckedAt: Date.now() };
  if (pass.progressPct !== null) patch.lastPct = pass.progressPct;
  if (!pass.enrolled || pass.status === "EXPIRED" || pass.status === "PAID") {
    patch.noReward = true;
  }
  await writeRewardsState(phone, patch);
}

/**
 * Add a "Refer & Earn" button to the rewards card when referrals are on and
 * WhatsApp's three-button limit leaves room. Put before "Main menu".
 */
function withReferralButton(card) {
  const extra = referralsButton();
  const buttons = card?.interactive?.action?.buttons;
  if (!extra || !Array.isArray(buttons) || buttons.length >= 3) return card;
  const at = buttons.findIndex((b) => b.reply?.id === REWARD_IDS.MENU);
  const next = [...buttons];
  next.splice(at === -1 ? next.length : at, 0, extra);
  return {
    ...card,
    interactive: { ...card.interactive, action: { ...card.interactive.action, buttons: next } },
  };
}

/** Extra main-menu rows; empty when rewards are off. */
export function rewardsMenuRows() {
  return rewardsEnabled() ? [REWARDS_MENU_ROW] : [];
}

async function showRewardsCard(phone, phone_number_id, deps) {
  const pass = await fetchWelcomePass();
  if (!pass) {
    await deps.sendWhatsApp(phone, REWARDS_UNAVAILABLE, phone_number_id);
    await deps.sendMainMenu(phone, phone_number_id);
    return;
  }
  await deps.sendWhatsApp(phone, withReferralButton(rewardsCard(pass)), phone_number_id);
  await rememberSeen(phone, pass);
}

/**
 * A list or button tap. Returns true only if the id was a rewards id and it
 * was handled; false means "not mine", and the caller carries on as before.
 */
export async function handleRewardsAction({ actionId, phone, phone_number_id, deps }) {
  if (!rewardsEnabled() || !OUR_IDS.has(actionId)) return false;

  const ok = await safe(
    `action ${actionId}`,
    async () => {
      if (actionId === REWARD_IDS.VIEW) {
        await showRewardsCard(phone, phone_number_id, deps);
      } else if (actionId === REWARD_IDS.DEPOSIT) {
        await deps.startFlow("DEPOSIT", phone, phone_number_id);
      } else {
        await deps.sendMainMenu(phone, phone_number_id);
      }
      return true;
    },
    false,
  );

  // The tap was ours either way; on failure, leave the user at the menu
  // rather than with no reply.
  if (!ok) await safe("fallback menu", () => deps.sendMainMenu(phone, phone_number_id));
  return true;
}

/**
 * Typed message. Only called when the user is signed in and NOT in the middle
 * of a flow. Returns true if it was a rewards request and was answered.
 */
export async function maybeHandleRewardsText({ text, phone, phone_number_id, deps }) {
  if (!rewardsEnabled() || !isRewardsRequest(text)) return false;
  return safe(
    "text",
    async () => {
      await showRewardsCard(phone, phone_number_id, deps);
      return true;
    },
    false,
  );
}

/** After the signup welcome message, before the KYC form opens. */
export async function afterSignup({ phone, phone_number_id, sendWhatsApp }) {
  if (!rewardsEnabled()) return;
  await safe("afterSignup", async () => {
    const pass = await fetchWelcomePass();
    const text = welcomePassMessage(pass);
    if (text) await sendWhatsApp(phone, text, phone_number_id);
    await rememberSeen(phone, pass);
  });
}

/** After the "You're verified" message, before the main menu. */
export async function afterKycVerified({ phone, phone_number_id, sendWhatsApp }) {
  if (!rewardsEnabled()) return;
  await safe("afterKycVerified", async () => {
    const pass = await fetchWelcomePass();
    const msg = kycVerifiedNudge(pass);
    if (msg) await sendWhatsApp(phone, msg, phone_number_id);
    await rememberSeen(phone, pass);
  });
}

/**
 * Show the latest figures if they changed since the user last saw them, or the
 * unlock message once. Shared by the deposit-confirmed hook and the
 * after-message check, so the two never send the same update twice.
 */
async function sendProgressIfChanged(phone, phone_number_id, sendWhatsApp, pass) {
  if (!pass) {
    // API failed: say nothing, and wait the usual interval before retrying.
    await writeRewardsState(phone, { lastCheckedAt: Date.now() });
    return;
  }
  const state = await readRewardsState(phone);

  if (pass.status === "COMPLETED") {
    if (!state.celebrated) {
      const msg = depositProgressMessage(pass, { alreadyCelebrated: false });
      if (msg) await sendWhatsApp(phone, msg, phone_number_id);
    }
    // Nothing more can change after this.
    await writeRewardsState(phone, {
      celebrated: true,
      noReward: true,
      lastCheckedAt: Date.now(),
    });
    return;
  }

  if (isPassActive(pass) && pass.progressPct !== null) {
    const changed =
      state.lastPct === undefined ? pass.progressPct > 0 : pass.progressPct !== state.lastPct;
    if (changed) {
      const msg = depositProgressMessage(pass);
      if (msg) await sendWhatsApp(phone, msg, phone_number_id);
    }
  }

  await rememberSeen(phone, pass);
}

/** After a deposit is confirmed as completed and the menu has been sent. */
export async function afterDepositConfirmed({ phone, phone_number_id, sendWhatsApp }) {
  if (!rewardsEnabled()) return;
  await safe("afterDepositConfirmed", async () => {
    await sendProgressIfChanged(phone, phone_number_id, sendWhatsApp, await fetchWelcomePass());
  });
}

/**
 * After the bot has finished replying to any message.
 *
 * Deposits are announced by another service ("Crypto Received!") that the bot
 * never sees, so the bot can only notice new progress the next time the user
 * writes. This checks, and sends an update only when the backend's figures
 * have moved. It stays silent when:
 *   - the user is not signed in, or is in the middle of a flow;
 *   - the user has no reward that can still change (remembered, no more calls);
 *   - it already checked in the last PROGRESS_CHECK_INTERVAL_MS;
 *   - nothing changed, or the API failed.
 */
export async function afterUserMessage({ phone, phone_number_id, sendWhatsApp, now = Date.now() }) {
  if (!rewardsEnabled()) return;
  await safe("afterUserMessage", async () => {
    const session = await getSession(phone);
    const data = session.data || {};
    if (!data.authenticated) return;
    if (describeFlowState(data).active) return;

    const state = data.rewards || {};
    if (state.noReward) return;
    if (state.lastCheckedAt && now - state.lastCheckedAt < PROGRESS_CHECK_INTERVAL_MS) return;

    await sendProgressIfChanged(phone, phone_number_id, sendWhatsApp, await fetchWelcomePass());
  });
}
