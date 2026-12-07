const stripe = require("../stripe-server");
const { PRICE_IDS } = require("../stripe-config");
const { getPeriodDates } = require("../stripe-periods");
const { resolveOffer, offerErrorStatus } = require("../offers");
const { hasActivePaidPeriod } = require("../stripe-customer");

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ message: "Method Not Allowed" });
  }

  const { customerId, setupIntentId, userId, offer } = req.body;
  const userCurrency = (req.body.currency || "USD").toUpperCase(); // default USD
  const planType = req.body.planType; // "monthly" or "yearly"

  try {
    const priceId = PRICE_IDS[planType]?.[userCurrency];
    if (!priceId) {
      return res.status(400).json({
        success: false,
        code: "PRICE_NOT_FOUND",
        message: "Price ID not found for selected currency",
      });
    }

    // Promotional offer (Christmas Yearly). null = regular yearly, unchanged.
    let appliedOffer = null;
    try {
      appliedOffer = resolveOffer({ offer, planType, currency: userCurrency });
    } catch (offerError) {
      console.warn(`Offer refused for user ${userId}:`, offerError.code, offerError.message);
      return res.status(offerErrorStatus(offerError)).json({
        success: false,
        code: offerError.code,
        message: offerError.message,
      });
    }

    if (appliedOffer && (await hasActivePaidPeriod(userId))) {
      return res.status(409).json({
        success: false,
        code: "ALREADY_SUBSCRIBED",
        message: "You already have an active subscription.",
      });
    }

    const setupIntent = await stripe.setupIntents.retrieve(setupIntentId);
    const paymentMethod = setupIntent.payment_method;

    if (!paymentMethod) {
      throw new Error("No payment method found on SetupIntent");
    }

    // Attach payment method to customer
    await stripe.paymentMethods.attach(paymentMethod, {
      customer: customerId,
    });

    // Set default payment method for customer
    await stripe.customers.update(customerId, {
      invoice_settings: {
        default_payment_method: paymentMethod,
      },
    });

    // Create subscription with NO trial. With the Christmas offer, a one-time
    // coupon takes 20.00 off the first invoice (79 -> 59); every renewal is
    // billed at the plain yearly Price. metadata.planType is what the webhook
    // writes to the user as planType, so it survives every renewal.
    const subscription = await stripe.subscriptions.create({
      customer: customerId,
      items: [{ price: priceId }],
      default_payment_method: paymentMethod,
      ...(appliedOffer ? { discounts: [{ coupon: appliedOffer.couponId }] } : {}),
      expand: ["latest_invoice", "latest_invoice.payment_intent"],
      metadata: {
        userId,
        ...(appliedOffer
          ? { offer: appliedOffer.offerId, planType: appliedOffer.planType }
          : {}),
      },
    });

    console.log("Subscription created:", subscription.id, subscription.status, appliedOffer?.offerId || "regular");

    const { periodStart, periodEnd } = getPeriodDates(subscription);

    res.status(200).json({
      success: true,
      subscriptionId: subscription.id,
      status: subscription.status,
      appliedOffer: appliedOffer?.offerId || null,
      planType: appliedOffer?.planType || planType,
      currentPeriodStart: periodStart ? periodStart.toISOString() : null,
      currentPeriodEnd: periodEnd ? periodEnd.toISOString() : null,
    });
  } catch (err) {
    console.error("Subscription Error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};
