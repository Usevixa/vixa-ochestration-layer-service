// referrals/fixtures.js
//
// Sample responses in the shapes of the integration guide. Used by
// REFERRALS_STUB=true for local checks and by the unit tests.

export const STUB_SUMMARY = {
  success: true,
  message: "Referral summary.",
  data: {
    programmeEnabled: true,
    code: "RXWKWH",
    shareMessage: "Join VIXA and use my referral code RXWKWH when signing up.",
    totalReferrals: 3,
    registeredReferrals: 1,
    activeReferrals: 2,
    totalEarnedUsd: 12.5,
    availableUsd: 12.5,
    pendingUsd: 0,
    paidUsd: 0,
    minCashoutUsd: 10.0,
  },
};

export const STUB_ACTIVITY = {
  success: true,
  message: "Referral activity.",
  data: [
    {
      name: "Ada O.",
      status: "ACTIVE",
      registeredAtUtc: "2026-12-12T10:00:00Z",
      activatedAtUtc: "2026-12-12T11:30:00Z",
      earningEndsAtUtc: "2027-06-10T11:30:00Z",
      earnedUsd: 10,
    },
    {
      name: "Tunde B.",
      status: "ACTIVE",
      registeredAtUtc: "2026-12-12T12:00:00Z",
      activatedAtUtc: "2026-12-12T13:00:00Z",
      earningEndsAtUtc: "2027-06-10T13:00:00Z",
      earnedUsd: 2.5,
    },
    {
      name: "Kemi A.",
      status: "REGISTERED",
      registeredAtUtc: "2026-12-13T09:00:00Z",
      activatedAtUtc: null,
      earningEndsAtUtc: null,
      earnedUsd: 0,
    },
  ],
};

export const STUB_EARNINGS = {
  success: true,
  message: "Referral earnings.",
  data: {
    items: [
      {
        id: 41,
        type: "COMMISSION",
        amountUsd: 2.5,
        createdAtUtc: "2026-12-12T12:00:00Z",
        tier: 1,
        rate: 0.5,
        grossFeeUsd: 5.0,
        cashoutReference: null,
        note: null,
      },
      {
        id: 40,
        type: "COMMISSION",
        amountUsd: 10,
        createdAtUtc: "2026-12-12T11:45:00Z",
        tier: 1,
        rate: 0.5,
        grossFeeUsd: 20.0,
        cashoutReference: null,
        note: null,
      },
    ],
    pageNo: 1,
    pageSize: 8,
    total: 2,
    totalPages: 1,
    hasPrevious: false,
    hasNext: false,
  },
};

export const STUB_CASHOUTS = {
  success: true,
  message: "Referral cash-outs.",
  data: {
    items: [],
    pageNo: 1,
    pageSize: 5,
    total: 0,
    totalPages: 0,
    hasPrevious: false,
    hasNext: false,
  },
};

export function stubCashout(amountUsd, payload) {
  const digits = String(payload?.accountNumber || "");
  return {
    success: true,
    message: "Cash-out submitted for review.",
    data: {
      id: 7,
      reference: "RFW-20261213-3F9A1C22D0",
      amountUsd,
      status: "PENDING_REVIEW",
      bankName: "OPay",
      accountNumberMasked: `******${digits.slice(-4)}`,
      accountName: payload?.accountName || null,
      rejectionReason: null,
      createdAtUtc: "2026-12-13T09:00:00Z",
      updatedAtUtc: "2026-12-13T09:00:00Z",
    },
  };
}
