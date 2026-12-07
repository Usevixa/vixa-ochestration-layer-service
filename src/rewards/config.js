// rewards/config.js
//
// Every reward feature is behind an environment switch that is OFF unless set
// to "true". With REWARDS_ENABLED unset, every hook in rewards.handlers.js
// returns immediately: no extra menu rows, no messages, no API calls. That is
// what lets this ship to production dark.
//
// Read at call time, not at import time, so tests (and a restart-free env
// change in a container) see the current value.

export function rewardsEnabled() {
  return process.env.REWARDS_ENABLED === "true";
}

/**
 * Local/staging only: answer with a fixed sample instead of calling the API,
 * so the WhatsApp screens can be checked without a real account. Never set
 * this where real users talk to the bot.
 */
export function rewardsStubEnabled() {
  return process.env.REWARDS_STUB === "true";
}

/**
 * Which endpoint returns the user's welcome bonus. Overridable so a renamed
 * or versioned route needs no code change.
 */
export function rewardsStatusPath() {
  return process.env.REWARDS_STATUS_PATH || "/rewards/welcome-bonus/me";
}

export function vixaApiBase() {
  return process.env.VIXA_API_BASE || "https://api.usevixa.com/api/v1";
}

/**
 * Short on purpose: the signup and KYC hooks wait for this call before the
 * next existing step, so it must never hold a user up for long.
 */
export const REWARDS_TIMEOUT_MS = 3000;
