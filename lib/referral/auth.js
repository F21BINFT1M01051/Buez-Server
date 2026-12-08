const { auth } = require("../../firebaseAdmin");

class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

/**
 * Verifies the Firebase ID token sent as `Authorization: Bearer <token>`.
 * Returns the decoded token (uid, email_verified, firebase.sign_in_provider).
 */
async function requireUser(req) {
  const header = req.headers.authorization || req.headers.Authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) throw new HttpError(401, "unauthenticated");
  try {
    return await auth.verifyIdToken(match[1]);
  } catch (error) {
    console.error("[referral] verifyIdToken failed:", error?.code || error?.message);
    throw new HttpError(401, "unauthenticated");
  }
}

module.exports = { requireUser, HttpError };
