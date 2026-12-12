/**
 * Referral programme — all reads/writes of referral data happen here, with the
 * Admin SDK. The app never writes these collections (see docs/REFERRAL.md for
 * the Firestore rules that enforce it).
 *
 * Referral lifecycle (referrals/{inviteeUid}.status):
 *   pending_activity → invitee entered a code, has not posted/applied yet
 *   qualified        → first post/application seen; invitee got their Boost
 *                      credit; referrer's points wait for the hold period
 *   awarded          → referrer got their points
 *   capped           → valid, but the referrer hit the monthly cap (no points)
 *   rejected         → the qualifying activity disappeared during the hold
 */

const crypto = require("crypto");
const { admin, db, auth } = require("../../firebaseAdmin");
const {
  REFERRAL_CONFIG: CONFIG,
  COLLECTIONS: C,
  CODE_ALPHABET,
  CODE_LENGTH,
} = require("./config");
const { HttpError } = require("./auth");

const { FieldValue, Timestamp } = admin.firestore;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// ── helpers ──────────────────────────────────────────────────────────────────

const toMillis = (value) => {
  if (!value) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return new Date(value).getTime() || 0;
  if (typeof value.seconds === "number") return value.seconds * 1000;
  return 0;
};

const monthKey = (ms) => new Date(ms).toISOString().slice(0, 7); // "2026-12"

const hashDevice = (deviceId) =>
  typeof deviceId === "string" && deviceId.trim()
    ? crypto.createHash("sha256").update(`buez-referral:${deviceId.trim()}`).digest("hex")
    : null;

const normalizeCode = (raw) =>
  typeof raw === "string" ? raw.toUpperCase().replace(/[\s-]/g, "") : "";

const generateCode = () => {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
};

const newAccountFields = (uid) => ({
  uid,
  code: null,
  points: 0,
  lifetimeReferrals: 0,
  boostCredits: 0,
  ambassador: false,
  ambassadorAt: null,
  monthlyAwards: {},
  deviceHash: null,
  createdAt: FieldValue.serverTimestamp(),
  updatedAt: FieldValue.serverTimestamp(),
});

const ledgerRef = () => db.collection(C.ledger).doc();
const accountRef = (uid) => db.collection(C.accounts).doc(uid);
const referralRef = (uid) => db.collection(C.referrals).doc(uid);
const inviteUrlFor = (code) =>
  code ? `${CONFIG.inviteBaseUrl.replace(/\/+$/, "")}/invite/${code}` : null;

// ── account / code ───────────────────────────────────────────────────────────

/** Makes sure the user has a referral account with a unique code. */
async function ensureAccount(uid, deviceHash) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const candidate = generateCode();
    const result = await db.runTransaction(async (tx) => {
      const accRef = accountRef(uid);
      const codeRef = db.collection(C.codes).doc(candidate);
      const deviceRef = deviceHash ? db.collection(C.devices).doc(deviceHash) : null;
      const [accSnap, codeSnap, deviceSnap] = await Promise.all([
        tx.get(accRef),
        tx.get(codeRef),
        deviceRef ? tx.get(deviceRef) : Promise.resolve(null),
      ]);

      // First account seen on a device "owns" it for referral purposes.
      if (deviceRef && !deviceSnap.exists) {
        tx.set(deviceRef, { uid, firstSeenAt: FieldValue.serverTimestamp() });
      }

      const account = accSnap.exists ? accSnap.data() : null;
      if (account?.code) {
        if (deviceHash && !account.deviceHash) {
          tx.update(accRef, { deviceHash, updatedAt: FieldValue.serverTimestamp() });
        }
        return { ...account, deviceHash: account.deviceHash || deviceHash };
      }
      if (codeSnap.exists) return null; // collision → retry with a new code

      tx.set(codeRef, { uid, createdAt: FieldValue.serverTimestamp() });
      if (account) {
        tx.update(accRef, {
          code: candidate,
          ...(deviceHash && !account.deviceHash ? { deviceHash } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return { ...account, code: candidate };
      }
      const fresh = { ...newAccountFields(uid), code: candidate, deviceHash };
      tx.set(accRef, fresh);
      return { ...fresh, points: 0, boostCredits: 0, lifetimeReferrals: 0 };
    });
    if (result) return result;
  }
  throw new HttpError(500, "code_generation_failed");
}

// ── eligibility for entering a code ─────────────────────────────────────────

async function hasAnyActivity(uid) {
  const [posts, applications] = await Promise.all([
    db.collection("taskRequests").where("userId", "==", uid).limit(1).get(),
    db.collection("taskRequests").where("appliedWorkerIds", "array-contains", uid).limit(1).get(),
  ]);
  return !posts.empty || !applications.empty;
}

/** Can this user still enter a referral code? */
async function getCodeEntryEligibility(uid) {
  const referralSnap = await referralRef(uid).get();
  if (referralSnap.exists) return { eligible: false, reason: "already_referred" };

  const userRecord = await auth.getUser(uid);
  const createdMs = new Date(userRecord.metadata.creationTime).getTime();
  if (Date.now() - createdMs > CONFIG.codeEntryWindowDays * DAY_MS) {
    return { eligible: false, reason: "too_late" };
  }
  if (await hasAnyActivity(uid)) return { eligible: false, reason: "not_new" };
  return { eligible: true, reason: null };
}

// ── apply a code ─────────────────────────────────────────────────────────────

async function applyCode(decoded, rawCode, deviceId) {
  const uid = decoded.uid;
  const code = normalizeCode(rawCode);
  if (!/^[A-Z0-9]{4,12}$/.test(code)) throw new HttpError(400, "invalid_code");

  const deviceHash = hashDevice(deviceId);
  if (!deviceHash) throw new HttpError(400, "invalid_request");

  const codeSnap = await db.collection(C.codes).doc(code).get();
  if (!codeSnap.exists) throw new HttpError(404, "invalid_code");
  const referrerUid = codeSnap.data().uid;
  if (referrerUid === uid) throw new HttpError(409, "self_referral");

  const existing = await referralRef(uid).get();
  if (existing.exists) {
    if (existing.data().referrerUid === referrerUid) {
      return { ok: true, status: existing.data().status };
    }
    throw new HttpError(409, "already_referred");
  }

  const eligibility = await getCodeEntryEligibility(uid);
  if (!eligibility.eligible) throw new HttpError(409, eligibility.reason);

  const [referrerUser, referrerAccount, referrerReferral, deviceSnap] = await Promise.all([
    db.collection("users").doc(referrerUid).get(),
    accountRef(referrerUid).get(),
    referralRef(referrerUid).get(),
    db.collection(C.devices).doc(deviceHash).get(),
  ]);
  if (!referrerUser.exists || referrerUser.data()?.isDeleted === true) {
    throw new HttpError(404, "invalid_code");
  }
  // Same phone as the referrer, or a phone another Buez account already used.
  if (CONFIG.enforceDeviceChecks) {
    if (referrerAccount.exists && referrerAccount.data()?.deviceHash === deviceHash) {
      throw new HttpError(409, "self_referral");
    }
    if (deviceSnap.exists && deviceSnap.data()?.uid !== uid) {
      throw new HttpError(409, "device_used");
    }
  }
  // A invites B and B invites A.
  if (referrerReferral.exists && referrerReferral.data()?.referrerUid === uid) {
    throw new HttpError(409, "self_referral");
  }

  await db.runTransaction(async (tx) => {
    const refRef = referralRef(uid);
    const devRef = db.collection(C.devices).doc(deviceHash);
    const [refSnap, devSnap] = await Promise.all([tx.get(refRef), tx.get(devRef)]);
    if (refSnap.exists) throw new HttpError(409, "already_referred");
    if (CONFIG.enforceDeviceChecks && devSnap.exists && devSnap.data()?.uid !== uid) {
      throw new HttpError(409, "device_used");
    }
    if (!devSnap.exists) tx.set(devRef, { uid, firstSeenAt: FieldValue.serverTimestamp() });
    tx.set(refRef, {
      inviteeUid: uid,
      referrerUid,
      code,
      status: "pending_activity",
      inviteeDeviceHash: deviceHash,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });

  console.log(`[referral] code applied invitee=${uid} referrer=${referrerUid}`);
  return { ok: true, status: "pending_activity" };
}

// ── qualifying activity ─────────────────────────────────────────────────────

async function reportActivity(decoded, action, refId) {
  const uid = decoded.uid;
  if (!["post", "application"].includes(action) || typeof refId !== "string" || !refId) {
    throw new HttpError(400, "invalid_request");
  }

  const refSnap = await referralRef(uid).get();
  if (!refSnap.exists) {
    console.log(`[referral] activity ${uid}: no referral code on this account`);
    return { status: "none" };
  }
  const referral = refSnap.data();
  if (referral.status !== "pending_activity") return { status: referral.status };

  // Email/password accounts must have verified their email first. The ID
  // token's claim can be up to an hour old (issued before the user clicked the
  // link), so a "false" claim is re-checked against Firebase Auth.
  const provider = decoded.firebase?.sign_in_provider;
  if (provider === "password" && decoded.email_verified !== true) {
    const userRecord = await auth.getUser(uid).catch(() => null);
    if (!userRecord?.emailVerified) {
      console.log(`[referral] activity ${uid}: email not verified`);
      return { status: "pending_activity", reason: "email_unverified" };
    }
  }

  const notYet = (reason) => {
    console.log(`[referral] activity ${uid} ${action} ${refId}: ${reason}`);
    return { status: "pending_activity", reason };
  };

  const taskSnap = await db.collection("taskRequests").doc(refId).get();
  if (!taskSnap.exists) return notYet("not_found");
  const task = taskSnap.data();

  if (action === "post") {
    const ageMs = Date.now() - toMillis(task.createdAt);
    if (task.userId !== uid || ageMs > CONFIG.qualifyingPostMaxAgeHours * HOUR_MS) {
      return notYet("not_eligible");
    }
  } else {
    const applied = Array.isArray(task.appliedWorkerIds) && task.appliedWorkerIds.includes(uid);
    if (!applied || task.userId === uid) return notYet("not_eligible");
    // Applying to the referrer's own task doesn't count (collusion).
    if (task.userId === referral.referrerUid) return notYet("referrer_task");
  }

  const now = Date.now();
  const qualified = await db.runTransaction(async (tx) => {
    const [freshRef, inviteeAcc] = await Promise.all([
      tx.get(referralRef(uid)),
      tx.get(accountRef(uid)),
    ]);
    if (!freshRef.exists || freshRef.data().status !== "pending_activity") return false;

    tx.update(referralRef(uid), {
      status: "qualified",
      qualifyingAction: action,
      qualifyingRefId: refId,
      qualifiedAt: FieldValue.serverTimestamp(),
      awardAfter: Timestamp.fromMillis(now + CONFIG.holdHours * HOUR_MS),
      updatedAt: FieldValue.serverTimestamp(),
    });

    const credits = CONFIG.inviteeBoostCredits;
    if (credits > 0) {
      if (inviteeAcc.exists) {
        tx.update(accountRef(uid), {
          boostCredits: FieldValue.increment(credits),
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        tx.set(accountRef(uid), { ...newAccountFields(uid), boostCredits: credits });
      }
      tx.set(ledgerRef(), {
        uid,
        type: "invitee_bonus",
        points: 0,
        boostCredits: credits,
        referralId: uid,
        createdAt: FieldValue.serverTimestamp(),
      });
    }
    return true;
  });

  if (!qualified) {
    const latest = await referralRef(uid).get();
    return { status: latest.data()?.status || "none" };
  }

  console.log(`[referral] qualified invitee=${uid} via ${action} ${refId}`);
  if (CONFIG.holdHours === 0) {
    await settleForReferrer(referral.referrerUid).catch((e) =>
      console.error("[referral] immediate settle failed:", e),
    );
  }
  return { status: "qualified", inviteeReward: { boostCredits: CONFIG.inviteeBoostCredits } };
}

// ── settlement (pays referrers after the hold) ──────────────────────────────

async function isActivityStillValid(referral) {
  const [taskSnap, inviteeSnap] = await Promise.all([
    db.collection("taskRequests").doc(referral.qualifyingRefId).get(),
    db.collection("users").doc(referral.inviteeUid).get(),
  ]);
  if (!inviteeSnap.exists || inviteeSnap.data()?.isDeleted === true) return false;
  if (!taskSnap.exists) return false;
  if (referral.qualifyingAction === "post") {
    return taskSnap.data()?.userId === referral.inviteeUid;
  }
  return true;
}

/** Pays out every matured referral of this referrer. Safe to call repeatedly. */
async function settleForReferrer(referrerUid) {
  const snap = await db
    .collection(C.referrals)
    .where("referrerUid", "==", referrerUid)
    .where("status", "==", "qualified")
    .get();

  const now = Date.now();
  const due = snap.docs.filter((d) => toMillis(d.data().awardAfter) <= now);

  for (const docSnap of due) {
    const referral = docSnap.data();
    const valid = await isActivityStillValid(referral).catch(() => true);

    await db.runTransaction(async (tx) => {
      const [fresh, accSnap] = await Promise.all([
        tx.get(docSnap.ref),
        tx.get(accountRef(referrerUid)),
      ]);
      if (!fresh.exists || fresh.data().status !== "qualified") return;

      if (!valid) {
        tx.update(docSnap.ref, {
          status: "rejected",
          rejectReason: "activity_removed",
          updatedAt: FieldValue.serverTimestamp(),
        });
        return;
      }

      const account = accSnap.exists ? accSnap.data() : newAccountFields(referrerUid);
      const key = monthKey(now);
      const thisMonth = Number(account.monthlyAwards?.[key] || 0);

      if (thisMonth >= CONFIG.monthlyCap) {
        tx.update(docSnap.ref, {
          status: "capped",
          cappedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return;
      }

      const lifetime = Number(account.lifetimeReferrals || 0) + 1;
      const becomesAmbassador =
        !account.ambassador && lifetime >= CONFIG.ambassadorThreshold;

      const accountUpdate = {
        points: FieldValue.increment(CONFIG.pointsPerReferral),
        lifetimeReferrals: FieldValue.increment(1),
        [`monthlyAwards.${key}`]: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
        ...(becomesAmbassador
          ? { ambassador: true, ambassadorAt: FieldValue.serverTimestamp() }
          : {}),
      };
      if (accSnap.exists) {
        tx.update(accountRef(referrerUid), accountUpdate);
      } else {
        tx.set(accountRef(referrerUid), {
          ...newAccountFields(referrerUid),
          points: CONFIG.pointsPerReferral,
          lifetimeReferrals: 1,
          monthlyAwards: { [key]: 1 },
          ambassador: becomesAmbassador,
          ambassadorAt: becomesAmbassador ? FieldValue.serverTimestamp() : null,
        });
      }

      tx.update(docSnap.ref, {
        status: "awarded",
        awardedAt: FieldValue.serverTimestamp(),
        pointsAwarded: CONFIG.pointsPerReferral,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(ledgerRef(), {
        uid: referrerUid,
        type: "referral_award",
        points: CONFIG.pointsPerReferral,
        boostCredits: 0,
        referralId: referral.inviteeUid,
        createdAt: FieldValue.serverTimestamp(),
      });
    });
  }
  return due.length;
}

// ── rewards ──────────────────────────────────────────────────────────────────

async function redeemReward(uid, rewardId) {
  const reward = CONFIG.rewards.find((r) => r.id === rewardId);
  if (!reward) throw new HttpError(404, "reward_not_found");
  if (!reward.available) throw new HttpError(409, "reward_unavailable");

  return db.runTransaction(async (tx) => {
    const accSnap = await tx.get(accountRef(uid));
    const points = Number(accSnap.data()?.points || 0);
    if (!accSnap.exists || points < reward.cost) {
      throw new HttpError(409, "insufficient_points");
    }

    const update = {
      points: FieldValue.increment(-reward.cost),
      updatedAt: FieldValue.serverTimestamp(),
    };
    let creditsDelta = 0;
    switch (reward.type) {
      case "boost_credit":
        creditsDelta = reward.amount;
        update.boostCredits = FieldValue.increment(reward.amount);
        break;
      default:
        throw new HttpError(409, "reward_unavailable");
    }

    tx.update(accountRef(uid), update);
    tx.set(ledgerRef(), {
      uid,
      type: "redeem",
      rewardId: reward.id,
      points: -reward.cost,
      boostCredits: creditsDelta,
      createdAt: FieldValue.serverTimestamp(),
    });
    return {
      ok: true,
      rewardId: reward.id,
      points: points - reward.cost,
      boostCredits: Number(accSnap.data()?.boostCredits || 0) + creditsDelta,
    };
  });
}

async function boostPost(uid, postId) {
  if (typeof postId !== "string" || !postId) throw new HttpError(400, "invalid_request");
  const postRef = db.collection("taskRequests").doc(postId);

  return db.runTransaction(async (tx) => {
    const [accSnap, postSnap] = await Promise.all([tx.get(accountRef(uid)), tx.get(postRef)]);
    const credits = Number(accSnap.data()?.boostCredits || 0);
    if (credits < 1) throw new HttpError(409, "no_boost_credits");
    if (!postSnap.exists || postSnap.data()?.userId !== uid) {
      throw new HttpError(404, "post_not_found");
    }
    if (postSnap.data()?.status !== "Active") throw new HttpError(409, "post_not_active");

    // Boosting an already boosted post extends it.
    const now = Date.now();
    const base = Math.max(now, toMillis(postSnap.data()?.boostedUntil));
    const boostedUntil = Timestamp.fromMillis(base + CONFIG.boostHours * HOUR_MS);

    tx.update(postRef, {
      boostedUntil,
      boostedAt: FieldValue.serverTimestamp(),
      boostCount: FieldValue.increment(1),
    });
    tx.update(accountRef(uid), {
      boostCredits: FieldValue.increment(-1),
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(ledgerRef(), {
      uid,
      type: "boost_applied",
      postId,
      points: 0,
      boostCredits: -1,
      createdAt: FieldValue.serverTimestamp(),
    });
    return {
      ok: true,
      postId,
      boostedUntil: boostedUntil.toDate().toISOString(),
      boostCredits: credits - 1,
    };
  });
}

// ── summary for the app ─────────────────────────────────────────────────────

async function getSummary(decoded, deviceId) {
  const uid = decoded.uid;
  await settleForReferrer(uid).catch((e) => console.error("[referral] settle failed:", e));

  const account = await ensureAccount(uid, hashDevice(deviceId));
  const freshAccount = (await accountRef(uid).get()).data() || account;

  const [sentSnap, ownReferralSnap, eligibility] = await Promise.all([
    db.collection(C.referrals).where("referrerUid", "==", uid).limit(500).get(),
    referralRef(uid).get(),
    getCodeEntryEligibility(uid).catch(() => ({ eligible: false, reason: "error" })),
  ]);

  const counts = { pending: 0, qualified: 0, awarded: 0, capped: 0, rejected: 0 };
  sentSnap.docs.forEach((d) => {
    const s = d.data().status;
    if (s === "pending_activity") counts.pending += 1;
    else if (s in counts) counts[s] += 1;
  });

  const points = Number(freshAccount.points || 0);
  const sorted = [...CONFIG.rewards].sort((a, b) => a.cost - b.cost);
  const next = sorted.find((r) => r.cost > points) || null;

  return {
    code: freshAccount.code,
    inviteUrl: inviteUrlFor(freshAccount.code),
    points,
    boostCredits: Number(freshAccount.boostCredits || 0),
    lifetimeReferrals: Number(freshAccount.lifetimeReferrals || 0),
    ambassador: freshAccount.ambassador === true,
    referrals: counts,
    referredBy: ownReferralSnap.exists ? { status: ownReferralSnap.data().status } : null,
    canEnterCode: eligibility.eligible,
    nextMilestone: next ? { rewardId: next.id, cost: next.cost } : null,
    rewards: sorted.map(({ id, cost, type, amount, available }) => ({
      id,
      cost,
      type,
      amount,
      available,
    })),
    config: {
      pointsPerReferral: CONFIG.pointsPerReferral,
      holdHours: CONFIG.holdHours,
      ambassadorThreshold: CONFIG.ambassadorThreshold,
      inviteeBoostCredits: CONFIG.inviteeBoostCredits,
      boostHours: CONFIG.boostHours,
      codeEntryWindowDays: CONFIG.codeEntryWindowDays,
    },
  };
}

/** Public, unauthenticated: does this code exist? (invite page) */
async function isKnownCode(rawCode) {
  const code = normalizeCode(rawCode);
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return null;
  const snap = await db.collection(C.codes).doc(code).get();
  return snap.exists ? code : null;
}

module.exports = {
  getSummary,
  applyCode,
  reportActivity,
  redeemReward,
  boostPost,
  settleForReferrer,
  isKnownCode,
  // exported for tests
  _internal: { normalizeCode, generateCode, hashDevice, monthKey, toMillis },
};
