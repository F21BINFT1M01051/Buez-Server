const stripe = require("../stripe-server");
const { PRICE_IDS, INTRO_COUPON_IDS } = require("../stripe-config");
const { getPeriodDates } = require("../stripe-periods");

module.exports = async (req, res) => {
  if (req.method === "POST") {
    const { customerId, setupIntentId, userId } = req.body;

    const userCurrency = req.body.currency || "USD"; // default USD
    const planType = req.body.planType; // "monthly" or "yearly"

    const priceId = PRICE_IDS[planType]?.[userCurrency];
    if (!priceId) {
      // Respond instead of throwing outside the try (unhandled 500, no JSON).
      return res.status(400).json({
        success: false,
        code: "PRICE_NOT_FOUND",
        message: "Price ID not found for selected currency",
      });
    }

    try {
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

      // Intro pricing: monthly subscriptions get a repeating 3-month coupon
      // ($4.00 off → $3.90/month for cycles 1-3, then $7.90 automatically).
      // Stripe removes the discount by itself after the 3rd cycle — no
      // backend intervention required.
      const introCouponId =
        planType === "monthly" ? INTRO_COUPON_IDS[userCurrency] : null;

      const subscription = await stripe.subscriptions.create({
        customer: customerId,
        items: [{ price: priceId }],
        default_payment_method: paymentMethod,
        ...(introCouponId ? { discounts: [{ coupon: introCouponId }] } : {}),
        expand: ["latest_invoice", "latest_invoice.payment_intent"],
        metadata: { userId },
      });

      console.log("Subscription object:", subscription.id, subscription.status);

      const { periodStart, periodEnd } = getPeriodDates(subscription);

      res.status(200).json({
        success: true,
        subscriptionId: subscription.id,
        status: subscription.status,
        currentPeriodStart: periodStart ? periodStart.toISOString() : null,
        currentPeriodEnd: periodEnd ? periodEnd.toISOString() : null,
      });
    } catch (err) {
      console.error("Subscription Error:", err);
      res.status(500).json({ success: false, message: err.message });
    }
  } else {
    res.status(405).json({ message: "Method Not Allowed" });
  }
};
