const stripe = require("../stripe-server");
const { resolveCustomerId } = require("../stripe-customer");

module.exports = async (req, res) => {
  if (req.method === "POST") {
    const { email, userId } = req.body;

    try {
      // Reuse the user's Customer (the one that owns their subscription) so
      // the card collected here can actually be charged by an upgrade.
      const { customerId } = await resolveCustomerId({ userId, email });
      const setupIntent = await stripe.setupIntents.create({
        customer: customerId,
        payment_method_types: ["card"],
      });
      res.status(200).json({
        setupIntentClientSecret: setupIntent.client_secret,
        customerId,
      });
    } catch (error) {
      console.error("SetupIntent Error:", error);
      res.status(500).json({ error: error.message });
    }
  } else {
    res.status(405).json({ message: "Method Not Allowed" });
  }
};
