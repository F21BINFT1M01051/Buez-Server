# Invite a Friend — referral programme (phase 1)

Phase 1 (Christmas 2026): referral codes and invite links, double-sided rewards,
backend validation, points and redeemable 24-hour Post Boosts, and the
permanent Ambassador badge. Premium rewards are in the catalogue but switched
off (`available: false`).

## Flow

1. **Code.** `POST /api/referral/me` creates the user's code (7 characters, no
   0/O/1/I/L) the first time they open *Invite & Rewards*. The response also
   carries the summary the screen shows.
2. **Invite link.** `https://buez-server-khaki.vercel.app/invite/<CODE>`
   - iOS with the app installed: Universal Link (the AASA file covers `/*`) →
     the app saves the code.
   - Everyone else: landing page (`lib/referral/invitePage.js`, served by `api/referral.js`) with the code, a copy button,
     *Open in Büez* (`buez://invite/<CODE>`) and store links.
3. **Code entry.** The code is applied by `POST /api/referral/apply`:
   - automatically after signup/login when it came from a link,
   - from the optional field on the email signup form,
   - from the one-time "Have a referral code?" prompt on Home (covers
     Google/Apple/Facebook/Instagram sign-ups),
   - from *Invite & Rewards* while the account is still eligible.
4. **Qualification.** After the invited user's first post
   (`PostRequest` → `savePost`) or first application (`OfferDetail.handleApply`),
   the app calls `POST /api/referral/activity`. The server checks the task
   itself. The invited friend gets **1 Boost credit right away**, and the
   referral becomes `qualified`.
5. **Payout.** After `holdHours` (24 h), the referrer gets **10 points**. This
   happens the next time the referrer opens *Invite & Rewards*
   (`/me` settles matured referrals), so no cron job is needed. If the
   qualifying post or the invited account was deleted during the hold, the
   referral is `rejected`.
6. **Rewards.** `POST /api/referral/redeem` (`boost_24h`, 20 points →
   1 Boost credit) and `POST /api/referral/boost` (1 credit → the post's
   `boostedUntil` + 24 h; boosting an already boosted post extends it). Boosted
   posts are shown first in the Home feed with a "Boosted" label.
7. **Ambassador.** Set permanently when `lifetimeReferrals` reaches 5. Spending
   points never removes it.

All settings are in `lib/referral/config.js`.

## Fair-use rules (server-side)

| Rule | Where |
|---|---|
| Only accounts created in the last 7 days **with no post and no application** can enter a code | `applyCode` → `getCodeEntryEligibility` |
| One referral per account, can't be changed | `referrals/{inviteeUid}` created once in a transaction |
| No self-referral: own code, the referrer's own phone, or A↔B loops | `applyCode` |
| One account per phone: the first account seen on a device owns it (`referralDevices/{sha256}`) | `applyCode` / `ensureAccount` |
| Email/password accounts must have verified their email to qualify | `reportActivity` |
| Applying to the **referrer's own task** doesn't qualify | `reportActivity` |
| A post only qualifies within 48 h of creation, and only by its owner | `reportActivity` |
| 24 h hold; the activity is checked again before points are paid | `settleForReferrer` |
| Max 10 paid referrals per referrer per calendar month (UTC); the rest are `capped` | `settleForReferrer` |
| Every point and credit movement is logged in `referralLedger` | all writes |

Device IDs come from `react-native-device-info` `getUniqueId()`. On Android it
stays the same after a reinstall. On iOS (`identifierForVendor`) it changes
when every app from the same vendor is deleted, so the device check is weaker
on iOS.

## Collections (written only by this server)

| Collection | Doc id | Contents |
|---|---|---|
| `referralCodes` | CODE | `uid` |
| `referralAccounts` | uid | `code, points, boostCredits, lifetimeReferrals, ambassador, monthlyAwards, deviceHash` |
| `referrals` | invitee uid | `referrerUid, code, status, qualifyingAction, qualifyingRefId, awardAfter, …` |
| `referralLedger` | auto | `uid, type, points, boostCredits, referralId/rewardId/postId, createdAt` |
| `referralDevices` | sha256(deviceId) | `uid` of the first account on the device |
| `taskRequests` (existing) | — | new fields `boostedUntil`, `boostedAt`, `boostCount` |

Reporting (Firebase console or a script): conversions = `referrals` grouped by
`status`; redemptions = `referralLedger` where `type == "redeem"`; boosts =
`type == "boost_applied"`. The app also sends the events
`referral_link_shared`, `referral_code_applied`, `referral_qualified`,
`referral_reward_redeemed` and `post_boost_applied` to Sentry breadcrumbs and
Clarity. Those depend on consent, so use them for trends only.

## ⚠️ Firestore security rules — required before release

The Admin SDK bypasses rules, so the server works with any rules. The fair-use
guarantees only hold if **the app can't write these collections or
`boostedUntil` itself**.

Add the following to the rules in the Firebase console. Firestore allows a
request if **any** matching rule allows it, so if the current rules have a
catch-all such as `match /{document=**} { allow read, write: if request.auth != null; }`,
these blocks change nothing. In that case, the catch-all has to be narrowed so
it doesn't cover the referral collections.

```
// Referral programme — written only by Buez-Server (Admin SDK).
match /referralAccounts/{uid} {
  allow read: if request.auth != null;          // Ambassador badge on profiles
  allow write: if false;
}
match /referrals/{inviteeUid} {
  allow read: if request.auth != null && request.auth.uid == inviteeUid;
  allow write: if false;
}
match /referralCodes/{code}     { allow read, write: if false; }
match /referralLedger/{id}      { allow read, write: if false; }
match /referralDevices/{id}     { allow read, write: if false; }

// Inside the existing taskRequests rule: the app must not set boost fields.
//   create: !('boostedUntil' in request.resource.data)
//   update: !request.resource.data.diff(resource.data)
//              .affectedKeys().hasAny(['boostedUntil', 'boostedAt', 'boostCount'])
```

## Deployment

> **Testing switches** in `lib/referral/config.js` — reset both **before the
> app release**:
> - `enforceDeviceChecks: false` → `true` (otherwise several accounts on one
>   phone can refer each other)
> - `holdHours: 0` → `24` (otherwise points are paid before the activity can
>   be checked again)

> The Hobby plan allows at most **12 serverless functions** per deployment and
> every `api/*.js` file is one. There are exactly 12 now, so new endpoints
> must be added as actions of an existing function, like `api/referral.js`.
> A 13th file makes the whole deployment fail, and the previous one stays live.

1. Merge to `master`. Vercel deploys **only `master`** for this project, so
   this goes straight to production. The endpoints are additive: existing
   routes don't change, and older app builds never call them.
2. No new environment variables. Optional: `REFERRAL_INVITE_BASE_URL`, and
   `IOS_STORE_URL` / `ANDROID_STORE_URL` (already used by `/get`) for the
   invite page store buttons.
3. Publish the Firestore rules above.
4. Smoke test:
   - `curl -i https://buez-server-khaki.vercel.app/invite/TEST123` → page with "isn't valid anymore"
   - `curl -i -X POST https://buez-server-khaki.vercel.app/api/referral/me` → `401 {"error":"unauthenticated"}`
5. Release the app build that contains the referral screens.

## Phase 2 (not built)

- Premium rewards: add a fulfilment branch in `redeemReward()` (Stripe
  customer-balance credit for active subscribers, a time-limited entitlement
  for others) and set `available: true`.
- Deterministic install attribution (Android Install Referrer, or
  Branch/AppsFlyer for iOS).
- Push notification to the referrer when points are paid (needs a Vercel cron
  or a Firestore trigger).
