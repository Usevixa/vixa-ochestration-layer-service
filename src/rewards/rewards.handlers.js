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

import { getSession, updateSession } from "../services/session.service.js";
import { rewardsEnabled } from "./config.js";
import { fetchWelcomePass } from "./rewards.service.js";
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

const OUR_IDS = new Set(Object.values(REWARD_IDS));

async function safe(label, fn, fallback) {
  try {
    return await fn();
  } catch (err) {
    console.error(`[rewards] ${label} failed:`, err?.message || err);
    return fallback;
  }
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
  await deps.sendWhatsApp(phone, rewardsCard(pass), phone_number_id);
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
    const text = welcomePassMessage(await fetchWelcomePass());
    if (text) await sendWhatsApp(phone, text, phone_number_id);
  });
}

/** After the "You're verified" message, before the main menu. */
export async function afterKycVerified({ phone, phone_number_id, sendWhatsApp }) {
  if (!rewardsEnabled()) return;
  await safe("afterKycVerified", async () => {
    const msg = kycVerifiedNudge(await fetchWelcomePass());
    if (msg) await sendWhatsApp(phone, msg, phone_number_id);
  });
}

/**
 * After a deposit is confirmed as completed and the menu has been sent.
 * The backend has already recalculated progress; this shows the new figures,
 * or the unlock message once (remembered under session.data.rewards).
 */
export async function afterDepositConfirmed({ phone, phone_number_id, sendWhatsApp }) {
  if (!rewardsEnabled()) return;
  await safe("afterDepositConfirmed", async () => {
    const pass = await fetchWelcomePass();
    const session = await getSession(phone);
    const rewards = session.data?.rewards || {};

    const msg = depositProgressMessage(pass, { alreadyCelebrated: !!rewards.celebrated });
    if (!msg) return;
    await sendWhatsApp(phone, msg, phone_number_id);

    if (pass.status === "COMPLETED" && !rewards.celebrated) {
      const fresh = await getSession(phone);
      await updateSession(phone, {
        data: { rewards: { ...(fresh.data?.rewards || {}), celebrated: true } },
      });
    }
  });
}
