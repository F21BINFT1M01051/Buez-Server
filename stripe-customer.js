/**
 * One Stripe Customer per Buez user.
 *
 * Before this, /api/payment-sheet created a new Customer on every attempt.
 * That left duplicates and, on upgrades, put the newly entered card on a
 * different Customer than the one that owns the subscription, so Stripe kept
 * charging the old card.
 *
 * Resolution order: users/{uid}.stripeCustomerId -> the Customer of the
 * user's current subscription -> a new Customer (saved back to the user).
 */
const stripe = require("./stripe-server");
const { db } = require("./firebaseAdmin");

const isUsableCustomer = (customer) => customer && !customer.deleted;

async function retrieveCustomerSafe(customerId) {
  if (!customerId) return null;
  try {
    const customer = await stripe.customers.retrieve(customerId);
    return isUsableCustomer(customer) ? customer : null;
  } catch (error) {
    console.warn(`stripe-customer: customer ${customerId} not retrievable:`, error.message);
    return null;
  }
}

async function customerFromSubscription(subscriptionId) {
  if (!subscriptionId) return null;
  try {
    const sub = await stripe.subscriptions.retrieve(subscriptionId);
    const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
    return retrieveCustomerSafe(customerId);
  } catch (error) {
    console.warn(`stripe-customer: subscription ${subscriptionId} not retrievable:`, error.message);
    return null;
  }
}

/**
 * @returns {Promise<{ customerId: string, created: boolean }>}
 */
async function resolveCustomerId({ userId, email }) {
  const ref = userId ? db.collection("users").doc(userId) : null;
  const snap = ref ? await ref.get() : null;
  const userData = snap?.exists ? snap.data() || {} : {};
  // Only write back onto an existing user record — never create a stub doc.
  const userRef = snap?.exists ? ref : null;

  const existing =
    (await retrieveCustomerSafe(userData.stripeCustomerId)) ||
    (await customerFromSubscription(userData.subscriptionId));

  if (existing) {
    if (userRef && userData.stripeCustomerId !== existing.id) {
      await userRef.set({ stripeCustomerId: existing.id }, { merge: true });
    }
    return { customerId: existing.id, created: false };
  }

  const customer = await stripe.customers.create({
    email,
    metadata: { userId },
  });
  if (userRef) {
    await userRef.set({ stripeCustomerId: customer.id }, { merge: true });
  }
  return { customerId: customer.id, created: true };
}

/**
 * Offer eligibility: refused only while a paid period is still running.
 * Lapsed, cancelled-and-expired and never-subscribed users are eligible;
 * founders on free days are not "subscribed" and are eligible too.
 */
const toDate = (value) => {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
};

async function hasActivePaidPeriod(userId, now = new Date()) {
  if (!userId) return false;
  const snap = await db.collection("users").doc(userId).get();
  const data = snap.exists ? snap.data() : null;
  if (!data?.isSubscribed) return false;
  const end = toDate(data.subscriptionEnd);
  return !end || end.getTime() > now.getTime();
}

module.exports = { resolveCustomerId, hasActivePaidPeriod };
