// referrals/config.js
//
// The referral programme is behind its own switch, OFF unless set to "true".
// With REFERRALS_ENABLED unset, every hook in referrals.handlers.js returns at
// once: no menu row, no signup question, no messages, no API calls.
//
// Read at call time, not import time, so tests and a restart-free env change
// see the current value.

export function referralsEnabled() {
  return process.env.REFERRALS_ENABLED === "true";
}

/**
 * Local/staging only: answer with sample data instead of calling the API, so
 * the WhatsApp screens can be checked without a real account. Never set this
 * where real users talk to the bot.
 */
export function referralsStubEnabled() {
  return process.env.REFERRALS_STUB === "true";
}

export function vixaApiBase() {
  return process.env.VIXA_API_BASE || "https://api.usevixa.com/api/v1";
}

/**
 * Signup waits for this before opening the KYC form, so it must never hold a
 * new user up for long. On timeout the question is skipped, not the KYC form.
 */
export const SIGNUP_CHECK_TIMEOUT_MS = 3000;

/** Screens the user asked for: a little longer is fine. */
export const READ_TIMEOUT_MS = 8000;

/** Cash-out checks the PIN and the bank: give it the withdrawal's room. */
export const CASHOUT_TIMEOUT_MS = 30000;

/** A half-typed referral step older than this is forgotten. */
export const STEP_TTL_MS = 15 * 60 * 1000;
