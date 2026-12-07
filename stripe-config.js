
const PRICE_IDS = {
  monthly: {
    USD: process.env.STRIPE_PRICE_MONTHLY_USD || "price_1U6CaFIqafrl1dqSubo6wxd2",
    EUR: process.env.STRIPE_PRICE_MONTHLY_EUR || "price_1U6Cb4Iqafrl1dqSorxsgaff",
    CHF: process.env.STRIPE_PRICE_MONTHLY_CHF || "price_1U6CanIqafrl1dqSgY61puAE",
  },
  yearly: {
    USD: process.env.STRIPE_PRICE_YEARLY_USD || "price_1U6CcrIqafrl1dqSqwOXLUEP",
    EUR: process.env.STRIPE_PRICE_YEARLY_EUR || "price_1U6CdSIqafrl1dqS7WM6F5Mg",
    CHF: process.env.STRIPE_PRICE_YEARLY_CHF || "price_1U6Cd9Iqafrl1dqSdpF7MegO",
  },
};

const INTRO_COUPON_IDS = {
  USD: process.env.STRIPE_INTRO_COUPON_USD || "0qLs8nHU",
  EUR: process.env.STRIPE_INTRO_COUPON_EUR || "ox5MxyUk",
  CHF: process.env.STRIPE_INTRO_COUPON_CHF || "jxYmw8JR",
};

/**
 * Christmas Yearly deal: one-time coupon (20.00 off, duration "once") on the
 * regular yearly Price -> 59 for the first year, then the plain 79 Price on
 * every renewal. Stripe drops the discount after the first invoice by itself.
 */
const XMAS_YEARLY_COUPON_IDS = {
  USD: process.env.STRIPE_XMAS_YEARLY_COUPON_USD || "XMAS26_YEARLY_USD",
  EUR: process.env.STRIPE_XMAS_YEARLY_COUPON_EUR || "XMAS26_YEARLY_EUR",
  CHF: process.env.STRIPE_XMAS_YEARLY_COUPON_CHF || "XMAS26_YEARLY_CHF",
};

/**
 * Server-side deal window (UTC). Deliberately wider than the app's local
 * 20 Dec 00:00 -> 21 Jan 00:00 window so it contains it in every time zone
 * (UTC+14 starts at 19 Dec 10:00 UTC, UTC-12 ends at 21 Jan 12:00 UTC).
 * Keep endsAt equal to the coupons' redeem_by.
 */
const XMAS_DEAL = {
  id: "xmas2026_yearly",
  planType: "christmasYearly",
  startsAt: new Date(process.env.XMAS_DEAL_STARTS_AT || "2026-12-19T10:00:00Z"),
  endsAt: new Date(process.env.XMAS_DEAL_ENDS_AT || "2027-01-21T12:00:00Z"),
};

module.exports = { PRICE_IDS, INTRO_COUPON_IDS, XMAS_YEARLY_COUPON_IDS, XMAS_DEAL };
