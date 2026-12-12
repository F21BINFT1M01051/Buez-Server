/**
 * Referral programme settings (phase 1 — Christmas 2026).
 *
 * Everything the app shows (points per referral, milestones, reward costs)
 * comes from here through GET-style /api/referral/me, so changing a value
 * here changes the app without a release.
 */

const REFERRAL_CONFIG = {
  /**
   * One-account-per-phone rules (same phone as the inviter, or a phone already
   * used by another Büez account).
   * TODO(before go-live): set back to true. Off only for single-device testing.
   */
  enforceDeviceChecks: false,

  /** Points the inviting user earns per successful referral. */
  pointsPerReferral: 10,

  /**
   * Hours a qualified referral waits before the referrer's points are paid.
   * TODO(before go-live): set back to 24. 0 = points paid instantly (testing).
   */
  holdHours: 0,

  /** Max referrals that pay points to one referrer per calendar month (UTC). */
  monthlyCap: 10,

  /** Lifetime successful referrals needed for the permanent Ambassador badge. */
  ambassadorThreshold: 5,

  /** Days after account creation during which a referral code can be entered. */
  codeEntryWindowDays: 7,

  /** A post only qualifies if it was created within this many hours. */
  qualifyingPostMaxAgeHours: 48,

  /** Boost credits the invited friend receives when they qualify. */
  inviteeBoostCredits: 1,

  /** Length of one Post Boost. */
  boostHours: 24,

  /** Public base URL used to build invite links. */
  inviteBaseUrl:
    process.env.REFERRAL_INVITE_BASE_URL || "https://buez-server-khaki.vercel.app",

  /**
   * Reward catalogue. New rewards are added here plus a fulfilment branch in
   * service.redeemReward(); the points ledger and referral tracking stay
   * unchanged. `available: false` rewards are shown in the app as "coming
   * soon" and cannot be redeemed.
   */
  rewards: [
    { id: "boost_24h", cost: 20, type: "boost_credit", amount: 1, available: true },
    { id: "premium_7d", cost: 50, type: "premium_days", amount: 7, available: false },
    { id: "premium_1m", cost: 100, type: "premium_days", amount: 30, available: false },
  ],
};

const COLLECTIONS = {
  codes: "referralCodes", // {CODE} -> { uid, createdAt }
  accounts: "referralAccounts", // {uid} -> balance, code, badge
  referrals: "referrals", // {inviteeUid} -> one referral per invited account
  ledger: "referralLedger", // append-only points / credit movements
  devices: "referralDevices", // {sha256(deviceId)} -> first account seen on it
};

// No 0/O/1/I/L to avoid typos when codes are typed by hand.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 7;

module.exports = { REFERRAL_CONFIG, COLLECTIONS, CODE_ALPHABET, CODE_LENGTH };
