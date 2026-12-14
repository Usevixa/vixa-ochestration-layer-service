// referrals/referrals.service.js
//
// Calls to /referrals/* for the signed-in user. Two rules:
//   1. Figures come from the server. The bot shows balances, counts and
//      statuses as the backend returns them and works out none of them.
//   2. Nothing here throws. Every call returns { ok: true, data } or
//      { ok: false, message, status }. A refusal's `message` is the backend's
//      own text, written to be shown to the customer.
//
// The customer is always read from their token; no user id is ever sent.

import axios from "axios";
import { getToken } from "../services/auth.service.js";
import {
  CASHOUT_TIMEOUT_MS,
  READ_TIMEOUT_MS,
  referralsStubEnabled,
  vixaApiBase,
} from "./config.js";
import {
  STUB_ACTIVITY,
  STUB_CASHOUTS,
  STUB_EARNINGS,
  STUB_SUMMARY,
  stubCashout,
} from "./fixtures.js";

export const GENERIC_FAILURE =
  "⚠️ Something went wrong on our side. Please try again in a moment.";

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

/** The backend's refusal text if it sent one, else a generic line. */
export function failureFrom(err) {
  const status = err?.response?.status ?? null;
  const body = err?.response?.data;
  const message =
    body && typeof body === "object" && typeof body.message === "string" && body.message.trim()
      ? body.message.trim()
      : null;
  if (status === 401 && !message) {
    return { ok: false, status, message: "🔐 Your session has expired. Send *hi* to sign in again." };
  }
  return { ok: false, status, message: message || GENERIC_FAILURE };
}

async function call(method, path, { body, params, timeout = READ_TIMEOUT_MS } = {}) {
  const token = getToken();
  if (!token) {
    return { ok: false, status: 401, message: "🔐 Your session has expired. Send *hi* to sign in again." };
  }
  try {
    const res = await axios({
      method,
      url: `${vixaApiBase()}${path}`,
      data: body,
      params,
      timeout,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
    });
    const payload = res.data;
    if (payload && typeof payload === "object" && payload.success === false) {
      return failureFrom({ response: { status: res.status, data: payload } });
    }
    return { ok: true, data: payload?.data ?? null };
  } catch (err) {
    // Never log the PIN: only the path, status and the server's reply.
    console.error(
      `[referrals] ${method.toUpperCase()} ${path} failed:`,
      err?.response?.status ?? "",
      err?.response?.data ? JSON.stringify(err.response.data).slice(0, 200) : err?.message,
    );
    return failureFrom(err);
  }
}

// ── Shapes ──────────────────────────────────────────────────────────

/** GET /referrals/me → the Refer & Earn screen. Null if the body is not one. */
export function normalizeSummary(data) {
  if (!data || typeof data !== "object" || !data.code) return null;
  return {
    programmeEnabled: data.programmeEnabled === true,
    code: String(data.code),
    shareMessage: data.shareMessage ? String(data.shareMessage) : null,
    totalReferrals: num(data.totalReferrals) ?? 0,
    registeredReferrals: num(data.registeredReferrals) ?? 0,
    activeReferrals: num(data.activeReferrals) ?? 0,
    totalEarnedUsd: num(data.totalEarnedUsd) ?? 0,
    availableUsd: num(data.availableUsd) ?? 0,
    pendingUsd: num(data.pendingUsd) ?? 0,
    paidUsd: num(data.paidUsd) ?? 0,
    minCashoutUsd: num(data.minCashoutUsd),
  };
}

export function normalizeActivity(data) {
  if (!Array.isArray(data)) return [];
  return data.map((r) => ({
    name: r?.name ? String(r.name) : "A friend",
    status: String(r?.status || "").toUpperCase(),
    registeredAt: date(r?.registeredAtUtc),
    activatedAt: date(r?.activatedAtUtc),
    earningEndsAt: date(r?.earningEndsAtUtc),
    earnedUsd: num(r?.earnedUsd) ?? 0,
  }));
}

function normalizePage(data, mapItem) {
  const d = data && typeof data === "object" ? data : {};
  return {
    items: Array.isArray(d.items) ? d.items.map(mapItem) : [],
    pageNo: num(d.pageNo) ?? 1,
    total: num(d.total) ?? 0,
    hasNext: d.hasNext === true,
  };
}

export function normalizeEarning(e) {
  return {
    type: String(e?.type || "").toUpperCase(),
    amountUsd: num(e?.amountUsd),
    createdAt: date(e?.createdAtUtc),
    cashoutReference: e?.cashoutReference || null,
    note: e?.note || null,
  };
}

export function normalizeCashout(c) {
  return {
    reference: c?.reference || null,
    amountUsd: num(c?.amountUsd),
    status: String(c?.status || "").toUpperCase(),
    bankName: c?.bankName || null,
    accountNumberMasked: c?.accountNumberMasked || null,
    accountName: c?.accountName || null,
    rejectionReason: c?.rejectionReason || null,
    createdAt: date(c?.createdAtUtc),
  };
}

// ── Calls ───────────────────────────────────────────────────────────

/** GET /referrals/me. The first call creates the user's code. */
export async function fetchReferralSummary({ timeout } = {}) {
  const res = referralsStubEnabled()
    ? { ok: true, data: STUB_SUMMARY.data }
    : await call("get", "/referrals/me", { timeout });
  if (!res.ok) return res;
  const summary = normalizeSummary(res.data);
  if (!summary) {
    console.error("[referrals] unexpected summary body:", JSON.stringify(res.data)?.slice(0, 300));
    return { ok: false, status: null, message: GENERIC_FAILURE };
  }
  return { ok: true, data: summary };
}

/** POST /referrals/apply-code. The backend trims and upper-cases it. */
export async function applyReferralCode(code) {
  if (referralsStubEnabled()) {
    const c = String(code || "").trim().toUpperCase();
    if (c === "RXWKWH") return { ok: false, status: 400, message: "You cannot use your own referral code." };
    if (c.length < 4) return { ok: false, status: 400, message: "That referral code was not found." };
    return { ok: true, data: { code: c, status: "REGISTERED" } };
  }
  return call("post", "/referrals/apply-code", { body: { code } });
}

export async function fetchReferralActivity() {
  const res = referralsStubEnabled()
    ? { ok: true, data: STUB_ACTIVITY.data }
    : await call("get", "/referrals/me/activity");
  return res.ok ? { ok: true, data: normalizeActivity(res.data) } : res;
}

export async function fetchReferralEarnings(page = 1, pageSize = 8) {
  const res = referralsStubEnabled()
    ? { ok: true, data: STUB_EARNINGS.data }
    : await call("get", "/referrals/me/earnings", { params: { page, pageSize } });
  return res.ok ? { ok: true, data: normalizePage(res.data, normalizeEarning) } : res;
}

export async function fetchReferralCashouts(page = 1, pageSize = 5) {
  const res = referralsStubEnabled()
    ? { ok: true, data: STUB_CASHOUTS.data }
    : await call("get", "/referrals/cashouts", { params: { page, pageSize } });
  return res.ok ? { ok: true, data: normalizePage(res.data, normalizeCashout) } : res;
}

/**
 * POST /referrals/cashouts. `amount` null means "everything available": it is
 * left out of the body and the backend takes the whole balance.
 */
export async function requestReferralCashout({
  amount,
  channelId,
  networkId,
  accountNumber,
  accountName,
  pin,
}) {
  const body = {
    ...(amount !== null && amount !== undefined ? { amount } : {}),
    channelId,
    networkId,
    accountNumber,
    accountName,
    pin,
    channel: "whatsapp",
  };
  if (referralsStubEnabled()) {
    if (pin === "0000") return { ok: false, status: 400, message: "Invalid PIN" };
    const all = STUB_SUMMARY.data.availableUsd;
    return { ok: true, data: normalizeCashout(stubCashout(amount ?? all, body).data) };
  }
  const res = await call("post", "/referrals/cashouts", { body, timeout: CASHOUT_TIMEOUT_MS });
  return res.ok ? { ok: true, data: normalizeCashout(res.data) } : res;
}
