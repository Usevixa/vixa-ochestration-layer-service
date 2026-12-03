// rewards/rewards.service.js
//
// Reads the signed-in user's Welcome Reward Pass from the backend.
//
// Two rules shape this file:
//   1. Figures come from the server. The backend recalculates progress when a
//      deposit is confirmed; the bot formats what it returns and never works
//      out progress or what anyone is owed itself.
//   2. A failure here must never break a flow. Every error becomes `null`,
//      and callers treat `null` as "say nothing about rewards".

import axios from "axios";
import { getToken } from "../services/auth.service.js";
import {
  REWARDS_TIMEOUT_MS,
  rewardsStatusPath,
  rewardsStubEnabled,
  vixaApiBase,
} from "./config.js";
import { STUB_WELCOME_PASS } from "./fixtures.js";

/**
 * GET the user's Welcome Pass.
 * @returns {Promise<ReturnType<typeof normalizeWelcomePass>>} or null on any failure
 */
export async function fetchWelcomePass() {
  if (rewardsStubEnabled()) return normalizeWelcomePass(STUB_WELCOME_PASS);

  try {
    const token = getToken();
    if (!token) return null;

    const res = await axios.get(`${vixaApiBase()}${rewardsStatusPath()}`, {
      timeout: REWARDS_TIMEOUT_MS,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });

    const pass = normalizeWelcomePass(res.data);
    if (!pass) {
      console.error(
        "[rewards] unexpected welcome pass body:",
        JSON.stringify(res.data)?.slice(0, 300),
      );
    }
    return pass;
  } catch (err) {
    console.error(
      "[rewards] fetchWelcomePass failed:",
      err?.response?.status ?? "",
      err?.response?.data ? JSON.stringify(err.response.data).slice(0, 200) : err?.message,
    );
    return null;
  }
}

function num(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function date(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The live response of GET /rewards/welcome-bonus/me. The backend owns all of
 * it: progress is recalculated on its side whenever a deposit is confirmed,
 * and the bot shows these figures as they come. Fields the server did not
 * send stay `null` and are simply not shown.
 *
 * @returns {null | {
 *   enrolled: boolean, status: string,
 *   cumulativeUsd: number|null, targetUsd: number|null,
 *   progressPct: number|null, amountLeftUsd: number|null,
 *   bonusNgn: number, expiresAt: Date|null,
 * }}
 */
export function normalizeWelcomePass(body) {
  if (!body || typeof body !== "object") return null;
  if (body.success === false) return null;

  const d = body.data && typeof body.data === "object" ? body.data : body;
  if (d.enrolled === undefined && d.status === undefined) return null;

  return {
    enrolled: d.enrolled !== false,
    status: String(d.status || "").toUpperCase(),
    cumulativeUsd: num(d.cumulativeUsd),
    targetUsd: num(d.targetUsd),
    progressPct: num(d.progressPct),
    amountLeftUsd: num(d.amountLeftUsd),
    bonusNgn: num(d.bonusNgn) ?? 5000,
    expiresAt: date(d.expiresAt),
  };
}

/** Enrolled, ACTIVE, and not past its expiry. */
export function isPassActive(pass, now = new Date()) {
  if (!pass || !pass.enrolled) return false;
  if (pass.status !== "ACTIVE") return false;
  if (pass.expiresAt && pass.expiresAt <= now) return false;
  return true;
}
