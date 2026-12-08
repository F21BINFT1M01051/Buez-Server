/**
 * Referral API — one Vercel function (the build only picks up api/*.js), routed
 * by vercel.json: /api/referral/<action> → /api/referral.js?action=<action>.
 *
 * All actions are POST and require `Authorization: Bearer <Firebase ID token>`.
 *   me       { deviceId }        → summary (creates the code on first call,
 *                                   pays out matured referrals)
 *   apply    { code, deviceId }  → attach the caller to a referrer
 *   activity { action, refId }   → "post" | "application" — qualifies a referral
 *   redeem   { rewardId }        → spend points on a reward
 *   boost    { postId }          → spend one Boost credit on an own post
 *
 * Also GET /invite/<CODE> → ?action=invite (public landing page). It lives in
 * this function because the Hobby plan allows at most 12 functions.
 */

const { requireUser, HttpError } = require("../lib/referral/auth");
const service = require("../lib/referral/service");
const renderInvitePage = require("../lib/referral/invitePage");

const handlers = {
  me: (user, body) => service.getSummary(user, body.deviceId),
  apply: (user, body) => service.applyCode(user, body.code, body.deviceId),
  activity: (user, body) => service.reportActivity(user, body.action, body.refId),
  redeem: (user, body) => service.redeemReward(user.uid, body.rewardId),
  boost: (user, body) => service.boostPost(user.uid, body.postId),
};

module.exports = async (req, res) => {
  if (req.query.action === "invite") return renderInvitePage(req, res);

  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }

  const action = String(req.query.action || "").replace(/[^a-z]/g, "");
  const handler = handlers[action];
  if (!handler) return res.status(404).json({ error: "unknown_action" });

  try {
    const user = await requireUser(req);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const result = await handler(user, body);
    return res.status(200).json(result);
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.status >= 500) console.error(`[referral] ${action}:`, error);
      return res.status(error.status).json({ error: error.code });
    }
    console.error(`[referral] ${action} failed:`, error);
    return res.status(500).json({ error: "server_error" });
  }
};
