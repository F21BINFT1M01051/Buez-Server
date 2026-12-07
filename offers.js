/**
 * Promotional offer resolution for subscription endpoints.
 *
 * Kept free of Firebase/Stripe imports (like stripe-periods.js) so it can be
 * unit-tested and required anywhere without side effects.
 *
 * The app only ASKS for an offer (`offer` in the request body); the server
 * decides whether it applies. An offer that cannot be honoured is an error,
 * never a silent fallback to the regular price — the user was shown the
 * promotional amount.
 */
const { XMAS_YEARLY_COUPON_IDS, XMAS_DEAL } = require("./stripe-config");

class OfferError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "OfferError";
    this.code = code; // "OFFER_EXPIRED" | "OFFER_INVALID"
  }
}

/**
 * @param {{ offer?: string|null, planType?: string, currency?: string, now?: Date }} input
 * @returns {null | { offerId: string, couponId: string, planType: string }}
 *   null when no offer was requested (regular flow, unchanged).
 * @throws {OfferError}
 */
function resolveOffer({ offer, planType, currency, now = new Date() }) {
  if (!offer) return null;

  if (offer !== XMAS_DEAL.id) {
    throw new OfferError("OFFER_INVALID", `Unknown offer "${offer}".`);
  }
  if (planType !== "yearly") {
    throw new OfferError("OFFER_INVALID", "This offer applies to the yearly plan only.");
  }

  const t = now.getTime();
  if (t < XMAS_DEAL.startsAt.getTime() || t >= XMAS_DEAL.endsAt.getTime()) {
    throw new OfferError("OFFER_EXPIRED", "This offer is not available right now.");
  }

  const couponId = XMAS_YEARLY_COUPON_IDS[(currency || "").toUpperCase()];
  if (!couponId) {
    throw new OfferError("OFFER_INVALID", `Offer not available in ${currency}.`);
  }

  return { offerId: XMAS_DEAL.id, couponId, planType: XMAS_DEAL.planType };
}

/** Maps an OfferError to the HTTP status the endpoints return. */
const offerErrorStatus = (err) => (err?.code === "OFFER_EXPIRED" ? 409 : 400);

module.exports = { resolveOffer, OfferError, offerErrorStatus };
