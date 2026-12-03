// rewards/fixtures.js
//
// A sample GET /rewards/welcome-bonus/me response, in the live shape. Used by
// REWARDS_STUB=true for local checks and by the unit tests.

const DAY = 24 * 60 * 60 * 1000;

export const STUB_WELCOME_PASS = {
  success: true,
  message: "OK",
  data: {
    enrolled: true,
    status: "ACTIVE",
    cumulativeUsd: 4,
    targetUsd: 10,
    progressPct: 40,
    amountLeftUsd: 6,
    bonusNgn: 5000,
    expiresAt: new Date(Date.now() + 12 * DAY).toISOString(),
  },
};
