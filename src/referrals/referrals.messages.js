// referrals/referrals.messages.js
//
// Every referral message the bot sends. Pure functions: data in, a WhatsApp
// payload out, so they can be unit-tested. Figures are shown exactly as the
// backend sent them (formatUsd never rounds), as for the welcome reward.
//
// WhatsApp limits kept here: body ≤ 1024, ≤ 3 reply buttons with titles
// ≤ 20, one list button ≤ 20, ≤ 10 list rows with titles ≤ 24 and
// descriptions ≤ 72.

import { formatDate, formatUsd } from "../rewards/rewards.messages.js";

export const REF_IDS = {
  VIEW: "REF_VIEW",
  SHARE: "REF_SHARE",
  CASHOUT: "REF_CASHOUT",
  CASHOUT_ALL: "REF_CASHOUT_ALL",
  CASHOUT_OTHER: "REF_CASHOUT_OTHER",
  ACTIVITY: "REF_ACTIVITY",
  EARNINGS: "REF_EARNINGS",
  EARNINGS_MORE: "REF_EARNINGS_MORE",
  CASHOUTS: "REF_CASHOUTS",
  ENTER_CODE: "REF_ENTER_CODE",
  CODE_YES: "REF_CODE_YES",
  CODE_SKIP: "REF_CODE_SKIP",
  CODE_RETRY: "REF_CODE_RETRY",
  MENU: "REF_MENU",
  CANCEL: "REF_CANCEL",
};

const BODY_MAX = 1024;

export function button(id, title) {
  return { type: "reply", reply: { id, title: title.slice(0, 20) } };
}

export function buttonMessage(text, buttons) {
  return {
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: text.slice(0, BODY_MAX) },
      action: { buttons: buttons.slice(0, 3) },
    },
  };
}

function listMessage(text, buttonTitle, sectionTitle, rows) {
  return {
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: text.slice(0, BODY_MAX) },
      action: {
        button: buttonTitle.slice(0, 20),
        sections: [
          {
            title: sectionTitle.slice(0, 24),
            rows: rows.slice(0, 10).map((r) => ({
              id: r.id,
              title: r.title.slice(0, 24),
              ...(r.description ? { description: r.description.slice(0, 72) } : {}),
            })),
          },
        ],
      },
    },
  };
}

/**
 * Join entry blocks under a header, dropping the tail with "…and N more"
 * when the whole would not fit in one WhatsApp body.
 */
export function fitBlocks(header, blocks, { footer = "", sep = "\n\n", max = BODY_MAX } = {}) {
  const join = (list) => [header, list.join(sep)].filter(Boolean).join("\n\n");
  const all = join(blocks) + footer;
  if (all.length <= max) return all;
  for (let n = blocks.length - 1; n >= 0; n--) {
    const text = join(blocks.slice(0, n)) + `\n\n…and ${blocks.length - n} more` + footer;
    if (text.length <= max) return text;
  }
  return header.slice(0, max);
}

const usd = (n) => formatUsd(n ?? 0);

/** Main-menu row. */
export const REFERRALS_MENU_ROW = {
  id: REF_IDS.VIEW,
  title: "Refer & Earn",
  description: "Invite friends and earn when they withdraw",
};

export const REFERRALS_UNAVAILABLE =
  "⚠️ I couldn't load Refer & Earn right now. Please try again in a moment.";

/** Can this user cash out now? Uses the backend's own minimum. */
export function canCashOut(summary) {
  if (!summary?.programmeEnabled) return false;
  const min = summary.minCashoutUsd ?? 0;
  return summary.availableUsd > 0 && summary.availableUsd >= min;
}

/**
 * The Refer & Earn screen: the code, the balances, and a list of what the
 * user can do next. `canEnterCode`: the user has not verified yet, so a
 * friend's code can still be added.
 */
export function referralScreen(summary, { canEnterCode = false } = {}) {
  const s = summary;
  const lines = [
    `🤝 *Refer & Earn*`,
    "",
    `Your code: *${s.code}*`,
    "",
    `Invite friends to VIXA with your code. Once they verify their identity, you earn a share of our fee every time they withdraw to their bank.`,
    "",
    `👥 Friends invited: ${s.totalReferrals} (${s.activeReferrals} active)`,
    `💰 Total earned: ${usd(s.totalEarnedUsd)}`,
    `✅ Available: ${usd(s.availableUsd)}`,
  ];
  if (s.pendingUsd > 0) lines.push(`⏳ Being cashed out: ${usd(s.pendingUsd)}`);
  if (s.paidUsd > 0) lines.push(`🏦 Paid to your bank: ${usd(s.paidUsd)}`);

  if (!s.programmeEnabled) {
    lines.push("", `ℹ️ The referral programme is paused right now. Your code and balance are safe.`);
  } else if (!canCashOut(s) && s.minCashoutUsd !== null) {
    lines.push("", `You can cash out once you have at least ${usd(s.minCashoutUsd)}.`);
  }

  const rows = [{ id: REF_IDS.SHARE, title: "Share my code", description: "Get a message to forward to friends" }];
  if (canCashOut(s)) {
    rows.push({ id: REF_IDS.CASHOUT, title: "Cash out", description: `Send ${usd(s.availableUsd)} to your bank` });
  }
  rows.push(
    { id: REF_IDS.ACTIVITY, title: "My referrals", description: "Friends who used your code" },
    { id: REF_IDS.EARNINGS, title: "Earnings history", description: "What you've earned, newest first" },
    { id: REF_IDS.CASHOUTS, title: "My cash-outs", description: "Where each cash-out is" },
  );
  if (s.programmeEnabled && canEnterCode) {
    rows.push({ id: REF_IDS.ENTER_CODE, title: "Enter a referral code", description: "Add the code a friend gave you" });
  }
  rows.push({ id: REF_IDS.MENU, title: "Main menu" });

  return listMessage(lines.join("\n"), "Options", "Refer & Earn", rows);
}

/** Two messages: how to share, then the text itself, last, so it is easy to forward. */
export function shareMessages(summary) {
  const text =
    summary.shareMessage || `Join VIXA and use my referral code ${summary.code} when signing up.`;
  return [`📣 Forward the message below to your friends. Your code is *${summary.code}*.`, text];
}

// ── Signup: "Got a referral code?" ─────────────────────────────────

export function askCodeMessage() {
  return buttonMessage(
    `🎁 *Got a referral code?*\n\nIf a friend invited you to VIXA, add their code now so they get credit. It can only be added before you verify your identity.`,
    [button(REF_IDS.CODE_YES, "Yes, I have one"), button(REF_IDS.CODE_SKIP, "No, skip")],
  );
}

export const ENTER_CODE_PROMPT = `✍️ Type the referral code your friend gave you (for example *RXWKWH*):`;

export function codeAppliedMessage(code) {
  return `✅ Referral code *${code}* added. Your friend gets credit once you verify your identity.`;
}

/** The backend refused the code. Retry is offered only when another code could work. */
export function codeRefusedMessage(message, { canRetry, fromSignup }) {
  const next = fromSignup ? "Skip" : "Main menu";
  if (!canRetry) {
    return buttonMessage(`⚠️ ${message}`, [button(fromSignup ? REF_IDS.CODE_SKIP : REF_IDS.MENU, fromSignup ? "Continue" : "Main menu")]);
  }
  return buttonMessage(`⚠️ ${message}\n\nType another code, or tap ${next}.`, [
    button(REF_IDS.CODE_RETRY, "Try again"),
    button(fromSignup ? REF_IDS.CODE_SKIP : REF_IDS.MENU, next),
  ]);
}

// ── Cash-out ───────────────────────────────────────────────────────

export function cashoutAmountMessage(summary) {
  const lines = [
    `💸 *Cash out referral earnings*`,
    "",
    `Available: ${usd(summary.availableUsd)}`,
  ];
  if (summary.minCashoutUsd !== null) lines.push(`Minimum: ${usd(summary.minCashoutUsd)}`);
  lines.push("", `How much do you want to cash out?`);
  return buttonMessage(lines.join("\n"), [
    button(REF_IDS.CASHOUT_ALL, "Cash out all"),
    button(REF_IDS.CASHOUT_OTHER, "Other amount"),
    button(REF_IDS.CANCEL, "Cancel"),
  ]);
}

export function cashoutNotAvailableMessage(summary) {
  if (!summary.programmeEnabled) {
    return `ℹ️ Cash-outs aren't open right now. Your balance of ${usd(summary.availableUsd)} is safe.`;
  }
  return `ℹ️ You can cash out once you have at least ${usd(summary.minCashoutUsd)}. You have ${usd(summary.availableUsd)} available.`;
}

export function enterAmountPrompt(minUsd, availableUsd) {
  const range =
    minUsd !== null && minUsd !== undefined
      ? `minimum ${usd(minUsd)}, up to ${usd(availableUsd)}`
      : `up to ${usd(availableUsd)}`;
  return `✍️ Type the amount in US dollars you want to cash out (${range}):`;
}

/** Same region question as a withdrawal, same button ids. */
export function cashoutRegionMessage(amountText) {
  return buttonMessage(`📍 Where should we send your ${amountText} cash-out?`, [
    button("WITHDRAW_REGION_NG", "🇳🇬 Nigeria"),
    button("WITHDRAW_REGION_OTHER", "🌍 Other Countries"),
  ]);
}

export function cashoutPinPrompt(w) {
  const to = [w.accountName, w.bankName].filter(Boolean).join(", ");
  return `🔐 Enter your PIN to cash out ${w.referralCashout?.amountText || "your earnings"}${to ? ` to ${to}` : ""}.`;
}

export function cashoutSubmittedMessage(c) {
  const lines = [`✅ *Cash-out submitted*`, ""];
  if (c.amountUsd !== null) lines.push(`Amount: ${usd(c.amountUsd)}`);
  if (c.accountName) lines.push(`To: ${c.accountName}`);
  const bank = [c.bankName, c.accountNumberMasked].filter(Boolean).join(" ");
  if (bank) lines.push(`Bank: ${bank}`);
  if (c.reference) lines.push(`Reference: ${c.reference}`);
  lines.push(
    "",
    `Our team will review it, and we'll message you when it's approved and paid. You can follow it under Refer & Earn → My cash-outs.`,
  );
  return lines.join("\n");
}

// ── Lists ──────────────────────────────────────────────────────────

const REFERRAL_STATUS = {
  ACTIVE: "✅ Active",
  REGISTERED: "⏳ Waiting for them to verify",
  EXPIRED: "⌛ Expired (didn't verify in time)",
  BLOCKED: "🚫 Not eligible",
};

const backButtons = () => [button(REF_IDS.VIEW, "Refer & Earn"), button(REF_IDS.MENU, "Main menu")];

export function activityMessage(list) {
  if (!list.length) {
    return buttonMessage(
      `👥 *My referrals*\n\nNo one has used your code yet. Share it with friends from Refer & Earn.`,
      [button(REF_IDS.SHARE, "Share my code"), button(REF_IDS.MENU, "Main menu")],
    );
  }
  const blocks = list.map((r) => {
    const lines = [`• *${r.name}*: ${REFERRAL_STATUS[r.status] || r.status}`];
    if (r.status === "ACTIVE") {
      const until = r.earningEndsAt ? ` · earning until ${formatDate(r.earningEndsAt)}` : "";
      lines.push(`  Earned ${usd(r.earnedUsd)}${until}`);
    } else if (r.earnedUsd > 0) {
      lines.push(`  Earned ${usd(r.earnedUsd)}`);
    }
    return lines.join("\n");
  });
  return buttonMessage(fitBlocks(`👥 *My referrals* (${list.length})`, blocks), backButtons());
}

function earningLine(e) {
  const when = e.createdAt ? `${formatDate(e.createdAt)}: ` : "";
  const amt = usd(e.amountUsd);
  const ref = e.cashoutReference ? ` (${e.cashoutReference})` : "";
  switch (e.type) {
    case "COMMISSION":
      return `• ${when}+${amt} from a friend's withdrawal`;
    case "CASHOUT_HOLD":
      return `• ${when}${amt} moved to a cash-out${ref}`;
    case "CASHOUT_RELEASE":
      return `• ${when}${amt} back in your balance${ref}${e.note ? `: ${e.note}` : ""}`;
    case "CASHOUT_PAID":
      return `• ${when}${amt} paid to your bank${ref}`;
    default:
      return `• ${when}${amt}${e.note ? `: ${e.note}` : ""}`;
  }
}

export function earningsMessage(page) {
  if (!page.items.length) {
    return buttonMessage(
      page.pageNo > 1
        ? `💰 *Earnings history*\n\nThat's everything.`
        : `💰 *Earnings history*\n\nNothing yet. You earn when a friend who used your code withdraws to their bank.`,
      backButtons(),
    );
  }
  const header = `💰 *Earnings history*${page.pageNo > 1 ? ` (page ${page.pageNo})` : ""}`;
  const text = fitBlocks(header, page.items.map(earningLine), { sep: "\n" });
  const buttons = page.hasNext
    ? [button(REF_IDS.EARNINGS_MORE, "See more"), ...backButtons()]
    : backButtons();
  return buttonMessage(text, buttons);
}

const CASHOUT_STATUS = {
  PENDING_REVIEW: () => "⏳ Waiting for review",
  APPROVED: () => "👍 Approved, payment starting",
  PROCESSING: () => "🏦 Sent to your bank, waiting for confirmation",
  PAID: () => "✅ Paid",
  REJECTED: (c) =>
    `❌ Not approved${c.rejectionReason ? `: ${c.rejectionReason}` : ""}. The amount is back in your balance.`,
  FAILED: () => "⚠️ Payment failed. The amount is back in your balance, and you can cash out again.",
};

export function cashoutsMessage(page) {
  if (!page.items.length) {
    return buttonMessage(`🏦 *My cash-outs*\n\nYou haven't cashed out yet.`, backButtons());
  }
  const blocks = page.items.map((c) => {
    const lines = [`• *${usd(c.amountUsd)}*${c.createdAt ? ` on ${formatDate(c.createdAt)}` : ""}`];
    const bank = [c.bankName, c.accountNumberMasked].filter(Boolean).join(" ");
    if (bank) lines.push(`  ${bank}`);
    if (c.reference) lines.push(`  Ref: ${c.reference}`);
    lines.push(`  ${(CASHOUT_STATUS[c.status] || (() => c.status))(c)}`);
    return lines.join("\n");
  });
  const more = page.total > page.items.length ? `\n\nShowing your latest ${page.items.length} of ${page.total}.` : "";
  return buttonMessage(fitBlocks(`🏦 *My cash-outs*`, blocks, { footer: more }), backButtons());
}
