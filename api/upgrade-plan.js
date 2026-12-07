const stripe = require("../stripe-server");
const { PRICE_IDS } = require("../stripe-config");
const { getPeriodDates } = require("../stripe-periods");
const { resolveOffer, offerErrorStatus } = require("../offers");

const YEARLY_PRICE_IDS = PRICE_IDS.yearly;
const YEARLY_PRICE_SET = new Set(Object.values(YEARLY_PRICE_IDS));

const idOf = (value) => (typeof value === "string" ? value : value?.id || null);

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ message: "Method Not Allowed" });
  }

  // `userCurrency` is the key older app builds send; `currency` the current one.
  const { currentSubscriptionId, setupIntentId, offer, userId } = req.body;
  const requestedCurrency = req.body.currency || req.body.userCurrency;

  try {
    // Retrieve current subscription
    const currentSub = await stripe.subscriptions.retrieve(currentSubscriptionId);
    if (!currentSub) {
      return res.status(404).json({ success: false, message: "Subscription not found" });
    }

    // An ended subscription cannot be upgraded. This happens when a former
    // monthly user (planType still "monthly" in Firestore) opens UpgradePlan
    // from the deal card; the app sends them to SubscriptionV2 instead.
    if (["canceled", "incomplete_expired"].includes(currentSub.status)) {
      return res.status(409).json({
        success: false,
        code: "SUBSCRIPTION_NOT_ACTIVE",
        message: "This subscription has ended. Please subscribe again.",
      });
    }

    const currentItem = currentSub.items.data[0];
    if (YEARLY_PRICE_SET.has(currentItem?.price?.id)) {
      return res.status(409).json({
        success: false,
        code: "ALREADY_YEARLY",
        message: "This subscription is already on the yearly plan.",
      });
    }

    // A subscription cannot switch currency, so the yearly Price (and any
    // coupon) must be in the subscription's own currency, not the device's.
    const currency = (currentSub.currency || requestedCurrency || "USD").toUpperCase();

    // Determine yearly price for currency
    const priceId = YEARLY_PRICE_IDS[currency];
    if (!priceId) {
      return res.status(400).json({ success: false, message: "Price ID not found for currency" });
    }

    let appliedOffer = null;
    try {
      appliedOffer = resolveOffer({ offer, planType: "yearly", currency });
    } catch (offerError) {
      console.warn(`Upgrade offer refused for user ${userId}:`, offerError.code, offerError.message);
      return res.status(offerErrorStatus(offerError)).json({
        success: false,
        code: offerError.code,
        message: offerError.message,
      });
    }

    // Always the Customer that owns the subscription — never the one from
    // the request body.
    const subCustomerId = idOf(currentSub.customer);
    const customer = await stripe.customers.retrieve(subCustomerId);

    // Card just entered in the PaymentSheet. /api/payment-sheet now creates
    // the SetupIntent on this same Customer, so the card is already attached.
    let paymentMethod = null;
    if (setupIntentId) {
      const setupIntent = await stripe.setupIntents.retrieve(setupIntentId);
      const setupCustomerId = idOf(setupIntent.customer);
      paymentMethod = idOf(setupIntent.payment_method);

      if (paymentMethod && setupCustomerId && setupCustomerId !== subCustomerId) {
        // Card collected on a different Customer (stale client / old record):
        // it cannot be moved, so fall back to the card already on file.
        console.warn(
          `upgrade-plan: SetupIntent customer ${setupCustomerId} != subscription customer ${subCustomerId}; using the card on file.`
        );
        paymentMethod = null;
      } else if (paymentMethod && !setupCustomerId) {
        await stripe.paymentMethods.attach(paymentMethod, { customer: subCustomerId });
      }
    }

    if (!paymentMethod) {
      paymentMethod =
        idOf(currentSub.default_payment_method) ||
        idOf(customer.invoice_settings?.default_payment_method);
    }

    if (!paymentMethod) {
      return res.status(400).json({
        success: false,
        message: "No payment method. Provide a card via SetupIntent.",
      });
    }

    await stripe.customers.update(subCustomerId, {
      invoice_settings: { default_payment_method: paymentMethod },
    });

    // Update subscription with new yearly price. The monthly intro coupon is
    // removed; with the Christmas offer, the one-time yearly coupon takes its
    // place (first yearly invoice 79 - 20, minus the unused monthly credit).
    // default_payment_method is set on the subscription itself because it
    // overrides the customer default.
    const updatedSub = await stripe.subscriptions.update(currentSubscriptionId, {
      cancel_at_period_end: false,
      items: [{ id: currentItem.id, price: priceId }],
      proration_behavior: "create_prorations",
      default_payment_method: paymentMethod,
      discounts: appliedOffer ? [{ coupon: appliedOffer.couponId }] : [],
      metadata: appliedOffer
        ? { offer: appliedOffer.offerId, planType: appliedOffer.planType }
        : { offer: "", planType: "" }, // "" deletes a metadata key in Stripe
      expand: ["latest_invoice.payment_intent"],
    });

    const { periodStart, periodEnd } = getPeriodDates(updatedSub);

    res.status(200).json({
      success: true,
      message: "Subscription upgraded successfully",
      subscriptionId: updatedSub.id,
      status: updatedSub.status,
      appliedOffer: appliedOffer?.offerId || null,
      planType: appliedOffer?.planType || "yearly",
      currentPeriodStart: periodStart ? periodStart.toISOString() : null,
      currentPeriodEnd: periodEnd ? periodEnd.toISOString() : null,
      prorationInvoice: updatedSub.latest_invoice,
    });
  } catch (err) {
    console.error("Upgrade Error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};
