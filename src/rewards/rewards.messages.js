// rewards/rewards.messages.js
//
// Every reward message the bot sends. Pure functions: a pass in, a WhatsApp
// payload (or null for "send nothing") out, so they can be unit-tested.
//
// The rule is the one the backend runs: deposit the target (e.g. $10) within
// 30 days and the bonus (e.g. ₦5,000) is unlocked. Every figure shown comes
// from GET /rewards/welcome-bonus/me; nothing here calculates progress.

import { isPassActive } from "./rewards.service.js";

export const REWARD_IDS = {
  VIEW: "REWARDS_VIEW",
  DEPOSIT: "REWARDS_DEPOSIT",
  MENU: "REWARDS_MENU",
};

const DAY = 24 * 60 * 60 * 1000;
const BAR_CELLS = 10;

// No figure is ever rounded: in crypto every digit matters, and these are
// amounts users may hold us to. Numbers are shown exactly as the backend sent
// them, with thousands separators only. The only approximations are the
// bar's squares and the whole days left, and both round DOWN so the bot never
// shows more progress or more time than the user has.

/** Exact, with comma separators: 1234567.891 → "1,234,567.891". */
export function formatExact(n) {
  return Number(n).toLocaleString("en-US", { maximumFractionDigits: 20 });
}

export function formatNgn(n) {
  return `₦${formatExact(n)}`;
}

export function formatUsd(n) {
  return `$${formatExact(n)}`;
}

/** "2 Jan 2027", in Lagos time. */
export function formatDate(d) {
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Lagos",
  });
}

/** Whole days left, rounded DOWN; 0 on the last day and once expired. */
export function daysLeft(expiresAt, now = new Date()) {
  if (!expiresAt) return null;
  return Math.max(0, Math.floor((expiresAt - now) / DAY));
}

/**
 * `🟩🟩🟩🟩⬜⬜⬜⬜⬜⬜ 43.16%`. The percentage is the server's progressPct exactly;
 * the squares round down, so the bar is only full at 100%. Null if the server
 * sent no percentage.
 */
export function progressBar(progressPct) {
  if (progressPct === null || progressPct === undefined) return null;
  const forBar = Math.min(100, Math.max(0, progressPct));
  const filled = Math.floor((forBar / 100) * BAR_CELLS);
  return `${"🟩".repeat(filled)}${"⬜".repeat(BAR_CELLS - filled)} ${formatExact(progressPct)}%`;
}

function target(pass) {
  return pass.targetUsd !== null ? formatUsd(pass.targetUsd) : "the target amount";
}

/** "5 days" / "1 day" / "less than a day". */
function daysText(days) {
  if (days < 1) return "less than a day";
  return `${days} ${days === 1 ? "day" : "days"}`;
}

function deadlineText(pass, now) {
  const days = daysLeft(pass.expiresAt, now);
  if (days === null) return "within 30 days";
  return `within ${daysText(days)} (by ${formatDate(pass.expiresAt)})`;
}

function daysLeftLine(pass, now) {
  const days = daysLeft(pass.expiresAt, now);
  if (days === null) return null;
  return `⏳ ${daysText(days)} left (ends ${formatDate(pass.expiresAt)})`;
}

function button(id, title) {
  return { type: "reply", reply: { id, title } };
}

function buttonMessage(text, buttons) {
  return {
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: text.slice(0, 1024) },
      action: { buttons },
    },
  };
}

function isUnlocked(pass) {
  return pass.status === "COMPLETED" || pass.status === "PAID";
}

/** Sent right after signup, before the KYC form opens. */
export function welcomePassMessage(pass, now = new Date()) {
  if (!isPassActive(pass, now)) return null;
  return (
    `🎁 *You've got a ${formatNgn(pass.bonusNgn)} welcome reward*\n\n` +
    `Deposit ${target(pass)} ${deadlineText(pass, now)} and the ${formatNgn(pass.bonusNgn)} is yours.\n\n` +
    `Verify your identity below so you can make your first deposit 👇`
  );
}

/** Sent once KYC is fully approved, before the main menu. */
export function kycVerifiedNudge(pass, now = new Date()) {
  if (!isPassActive(pass, now)) return null;
  return buttonMessage(
    `🎁 *You can now claim your welcome reward*\n\n` +
      `Deposit ${target(pass)} ${deadlineText(pass, now)} to unlock ${formatNgn(pass.bonusNgn)}.`,
    [button(REWARD_IDS.DEPOSIT, "Deposit now"), button(REWARD_IDS.VIEW, "My Rewards")],
  );
}

function progressLines(pass) {
  const lines = [];
  const bar = progressBar(pass.progressPct);
  if (bar) lines.push(bar);
  if (pass.cumulativeUsd !== null && pass.targetUsd !== null) {
    lines.push(`*Deposited:* ${formatUsd(pass.cumulativeUsd)} of ${formatUsd(pass.targetUsd)}`);
  }
  if (pass.amountLeftUsd !== null) {
    lines.push(`*Left:* ${formatUsd(pass.amountLeftUsd)} to unlock ${formatNgn(pass.bonusNgn)}`);
  }
  return lines;
}

/** The card shown for "My Rewards" (menu row, button, or typed request). */
export function rewardsCard(pass, now = new Date()) {
  const menuOnly = [button(REWARD_IDS.MENU, "Main menu")];

  if (!pass || !pass.enrolled) {
    return buttonMessage(`🎁 You don't have an active welcome reward right now.`, menuOnly);
  }

  if (isPassActive(pass, now)) {
    const lines = [
      `🎁 *Welcome reward: ${formatNgn(pass.bonusNgn)}*`,
      "",
      `Deposit ${target(pass)} to unlock it.`,
      "",
      ...progressLines(pass),
    ];
    const days = daysLeftLine(pass, now);
    if (days) lines.push(days);
    return buttonMessage(lines.join("\n"), [
      button(REWARD_IDS.DEPOSIT, "Deposit now"),
      button(REWARD_IDS.MENU, "Main menu"),
    ]);
  }

  if (pass.status === "PAID") {
    return buttonMessage(
      `🎉 *Welcome reward paid*\n\nYour ${formatNgn(pass.bonusNgn)} welcome reward has been paid.`,
      menuOnly,
    );
  }

  if (pass.status === "COMPLETED") {
    return buttonMessage(
      `🎉 *Welcome reward unlocked*\n\nYou've hit your deposit target — your ${formatNgn(pass.bonusNgn)} welcome reward is unlocked.`,
      menuOnly,
    );
  }

  const ended = pass.status === "EXPIRED" || (pass.expiresAt && pass.expiresAt <= now);
  if (ended) {
    return buttonMessage(
      `⏳ *Your welcome reward has ended*` +
        (pass.expiresAt ? ` (${formatDate(pass.expiresAt)})` : "") +
        `\n\nThe deposit target wasn't reached in time.`,
      menuOnly,
    );
  }

  return buttonMessage(`🎁 You don't have an active welcome reward right now.`, menuOnly);
}

/**
 * Sent after a deposit is confirmed as completed.
 * `alreadyCelebrated`: the unlock message was sent before, so don't repeat it.
 */
export function depositProgressMessage(pass, { alreadyCelebrated = false } = {}, now = new Date()) {
  if (!pass || !pass.enrolled) return null;

  if (pass.status === "COMPLETED") {
    if (alreadyCelebrated) return null;
    return buttonMessage(
      `🎉 *You've unlocked your ${formatNgn(pass.bonusNgn)} welcome reward!*\n\n` +
        `You hit your ${target(pass)} deposit target. Thanks for banking with VIXA 🚀`,
      [button(REWARD_IDS.VIEW, "My Rewards")],
    );
  }

  if (!isPassActive(pass, now)) return null;

  const lines = [`🎁 *Welcome reward progress*`, "", ...progressLines(pass)];
  const days = daysLeftLine(pass, now);
  if (days) lines.push(days);
  return lines.join("\n");
}

export const REWARDS_UNAVAILABLE =
  "⚠️ I couldn't load your rewards right now. Please try again in a moment.";

/** Extra main-menu row. */
export const REWARDS_MENU_ROW = {
  id: REWARD_IDS.VIEW,
  title: "My Rewards",
  description: "Your welcome reward progress",
};
