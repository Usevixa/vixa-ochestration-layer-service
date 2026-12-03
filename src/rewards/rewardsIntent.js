// rewards/rewardsIntent.js
//
// Recognises typed requests for rewards ("my bonus", "rewards").
//
// Deliberately NOT added to the shared intent router (utils/intentKeywords.js),
// so existing routing cannot change. It only answers when the existing
// keyword table finds nothing: if a message mentions both a reward and an
// existing flow ("withdraw my bonus"), the existing flow wins.

import { normalizeText, scoreKeywordIntents } from "../utils/intentKeywords.js";

const REWARD_PHRASES = [
  "reward",
  "rewards",
  "my reward",
  "my rewards",
  "reward pass",
  "welcome reward",
  "welcome reward pass",
  "bonus",
  "my bonus",
  "welcome bonus",
  "signup bonus",
  "sign up bonus",
  "how much have i earned",
  "what have i earned",
  "how much i don earn",
].map(normalizeText);

export function isRewardsRequest(text) {
  if (!text) return false;
  const haystack = normalizeText(text);
  if (!REWARD_PHRASES.some((p) => haystack.includes(p))) return false;

  const existing = scoreKeywordIntents(text);
  if (existing.flows.length || existing.cancel || existing.negated) return false;

  return true;
}
