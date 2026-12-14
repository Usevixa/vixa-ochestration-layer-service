// referrals/referralsIntent.js
//
// Recognises typed requests for Refer & Earn ("my referral code", "refer").
// Like rewardsIntent.js, it is NOT added to the shared intent router, so
// existing routing cannot change: it only answers when the existing keyword
// table finds nothing ("withdraw" still goes to withdraw).

import { normalizeText, scoreKeywordIntents } from "../utils/intentKeywords.js";

const REFERRAL_PHRASES = [
  "refer",
  "referral",
  "referrals",
  "referral code",
  "my code",
  "invite",
  "invite friends",
  "refer and earn",
  "refer & earn",
].map(normalizeText);

export function isReferralRequest(text) {
  if (!text) return false;
  const haystack = normalizeText(text);
  if (!REFERRAL_PHRASES.some((p) => p && haystack.includes(p))) return false;

  const existing = scoreKeywordIntents(text);
  if (existing.flows.length || existing.cancel || existing.negated) return false;

  return true;
}

/** Does this typed text start one of the bot's existing flows? */
export function startsExistingFlow(text) {
  const existing = scoreKeywordIntents(text || "");
  return existing.flows.length > 0;
}
