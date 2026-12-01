const express = require("express");
const { query, withTransaction } = require("../db");
const { verifyToken } = require("../middleware/authMiddleware");
const { userToApi } = require("../db/mappers");
const {
  hashPassword,
  verifyPassword,
  signSessionToken,
  decodeResetTokenUid,
  verifyResetToken,
  signResetToken,
  validateStrongPassword,
  normalizeEmail,
} = require("../utils/authHelper");
const { sendPasswordResetEmailService } = require("../services/emailService");

const router = express.Router();

const MAX_ATTEMPTS = 3;
const LOCK_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours

// ---------------------------------------------------------------------------
// Basic per-IP rate limiting (in-memory) to reduce abuse of unauthenticated routes
// ---------------------------------------------------------------------------
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQUESTS = 30;
const ipHits = new Map();

function rateLimit(req, res, next) {
  const now = Date.now();
  const ip = req.ip || "unknown";
  const entry = ipHits.get(ip);
  if (!entry || now - entry.start > RATE_WINDOW_MS) {
    ipHits.set(ip, { start: now, count: 1 });
    return next();
  }
  entry.count += 1;
  if (entry.count > RATE_MAX_REQUESTS) {
    return res.status(429).json({ error: "Too many requests. Please slow down." });
  }
  next();
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of ipHits) {
    if (now - entry.start > RATE_WINDOW_MS) ipHits.delete(ip);
  }
}, RATE_WINDOW_MS).unref();

// ---------------------------------------------------------------------------
// Lockout helpers (login_lockouts table)
// ---------------------------------------------------------------------------
function summarize(row) {
  const lockedUntilMs = row && row.locked_until ? new Date(row.locked_until).getTime() : null;
  const locked = !!lockedUntilMs && lockedUntilMs > Date.now();
  const attempts = locked ? MAX_ATTEMPTS : Math.min((row && row.failed_attempts) || 0, MAX_ATTEMPTS);
  return {
    locked,
    lockedUntil: locked ? lockedUntilMs : null,
    failedAttempts: attempts,
    remainingAttempts: locked ? 0 : Math.max(0, MAX_ATTEMPTS - attempts),
  };
}

async function getLockout(email) {
  const { rows } = await query("SELECT * FROM login_lockouts WHERE email = $1", [email]);
  return summarize(rows[0] || null);
}

/** Records one failed sign-in. The 3rd failure locks the email for 24 hours. */
async function recordFailure(email) {
  return withTransaction(async (client) => {
    // Serialize concurrent failures for the same email.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [email]);
    const { rows } = await client.query("SELECT * FROM login_lockouts WHERE email = $1", [email]);
    const current = rows[0] || null;
    const state = summarize(current);

    // Already locked: do not extend or increment.
    if (state.locked) return state;

    // A previous lock that has expired starts a fresh count.
    const expired = current && current.locked_until && new Date(current.locked_until).getTime() <= Date.now();
    const previous = expired ? 0 : (current && current.failed_attempts) || 0;
    const failedAttempts = previous + 1;
    const lockedUntil = failedAttempts >= MAX_ATTEMPTS ? new Date(Date.now() + LOCK_DURATION_MS) : null;

    const { rows: saved } = await client.query(
      `INSERT INTO login_lockouts (email, failed_attempts, locked_until, last_failed_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (email) DO UPDATE
         SET failed_attempts = EXCLUDED.failed_attempts,
             locked_until    = EXCLUDED.locked_until,
             last_failed_at  = EXCLUDED.last_failed_at
       RETURNING *`,
      [email, failedAttempts, lockedUntil]
    );
    return summarize(saved[0]);
  });
}

const clearFailures = (email) => query("DELETE FROM login_lockouts WHERE email = $1", [email]);

// ---------------------------------------------------------------------------
// Session endpoints (sign-in, profile, password reset)
// ---------------------------------------------------------------------------

/**
 * POST /api/auth/login  { email, password }
 * Verifies the bcrypt password, enforces the 3-strike / 24h lockout, and returns
 * { token, user }. Failures return { code, ...lockoutStatus } so the client can
 * show remaining attempts.
 */
router.post("/login", rateLimit, async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const password = (typeof req.body.password === "string" ? req.body.password : "")
      .trim()
      .replace(/[​-‍﻿ ]/g, "");
    if (!email || !password) {
      return res.status(400).json({ code: "auth/invalid-credential", error: "Email and password are required." });
    }

    const lock = await getLockout(email);
    if (lock.locked) {
      return res.status(423).json({ code: "auth/account-locked", error: "Account locked.", ...lock });
    }

    const { rows } = await query("SELECT * FROM users WHERE LOWER(email) = $1", [email]);
    const user = rows[0];
    const ok = user ? await verifyPassword(password, user.password_hash) : false;

    if (!ok) {
      const status = await recordFailure(email);
      return res.status(401).json({
        code: status.locked ? "auth/account-locked" : "auth/invalid-credential",
        error: "Incorrect email or password.",
        ...status,
      });
    }

    if (user.is_active === false) {
      return res.status(403).json({ code: "auth/user-disabled", error: "This account has been deactivated." });
    }

    await clearFailures(email);
    const { rows: updated } = await query(
      "UPDATE users SET last_login_at = NOW() WHERE uid = $1 RETURNING *",
      [user.uid]
    );

    return res.json({
      token: signSessionToken(updated[0], updated[0].last_login_at.getTime()),
      user: userToApi(updated[0]),
    });
  } catch (err) {
    console.error("[auth] login error:", err.message);
    return res.status(500).json({ error: "Could not sign in. Please try again." });
  }
});

/**
 * GET /api/auth/me
 * Returns the signed-in user's profile.
 */
router.get("/me", verifyToken, async (req, res) => {
  try {
    const { rows } = await query("SELECT * FROM users WHERE uid = $1", [req.user.uid]);
    if (!rows[0]) return res.status(404).json({ error: "Profile not found." });
    return res.json({ user: userToApi(rows[0]) });
  } catch (err) {
    console.error("[auth] me error:", err.message);
    return res.status(500).json({ error: "Could not load profile." });
  }
});

/**
 * POST /api/auth/verify-password  { password }
 * Authenticated re-authentication: checks the current password and returns a fresh
 * session token (new auth_time), used before sensitive changes such as change-password.
 * Does not count toward the sign-in lockout.
 */
router.post("/verify-password", rateLimit, verifyToken, async (req, res) => {
  try {
    const password = (typeof req.body.password === "string" ? req.body.password : "")
      .trim()
      .replace(/[​-‍﻿ ]/g, "");
    const { rows } = await query("SELECT *, NOW() AS db_now FROM users WHERE uid = $1", [req.user.uid]);
    const ok = rows[0] ? await verifyPassword(password, rows[0].password_hash) : false;
    if (!ok) {
      return res.status(401).json({ code: "auth/wrong-password", error: "Current password is incorrect." });
    }
    return res.json({ token: signSessionToken(rows[0], rows[0].db_now.getTime()), user: userToApi(rows[0]) });
  } catch (err) {
    console.error("[auth] verify-password error:", err.message);
    return res.status(500).json({ error: "Could not verify password." });
  }
});

/**
 * POST /api/auth/request-password-reset  { email }
 * Public "forgot password": emails a reset link if the account exists.
 * Always answers 200 so it cannot be used to discover accounts.
 */
router.post("/request-password-reset", rateLimit, async (req, res) => {
  const email = normalizeEmail(req.body.email);
  if (!email) return res.status(400).json({ error: "A valid email is required." });
  try {
    const { rows } = await query("SELECT * FROM users WHERE LOWER(email) = $1", [email]);
    if (rows[0]) {
      const resetLink = buildResetLink(signResetToken(rows[0]));
      await sendPasswordResetEmailService({
        email,
        name: rows[0].full_name || rows[0].company_name || email.split("@")[0],
        resetLink,
      }).catch((e) => console.warn("[auth] reset email warning:", e.message));
    }
  } catch (err) {
    console.error("[auth] request-password-reset error:", err.message);
  }
  return res.json({ success: true });
});

/**
 * POST /api/auth/reset-password  { token, newPassword }
 * Completes a reset started from an emailed link.
 */
router.post("/reset-password", rateLimit, async (req, res) => {
  try {
    const token = typeof req.body.token === "string" ? req.body.token.trim() : "";
    const uid = token ? decodeResetTokenUid(token) : null;
    if (!uid) return res.status(400).json({ error: "This reset link is invalid." });

    const { rows } = await query("SELECT * FROM users WHERE uid = $1", [uid]);
    const user = rows[0];
    try {
      if (!user) throw new Error("missing user");
      verifyResetToken(token, user);
    } catch (e) {
      return res.status(400).json({ error: "This reset link is invalid or has expired. Please request a new one." });
    }

    const check = validateStrongPassword(req.body.newPassword);
    if (check.error) return res.status(400).json({ error: check.error });

    await query(
      `UPDATE users SET password_hash = $2, must_change_password = FALSE, password_updated_at = NOW()
       WHERE uid = $1`,
      [uid, await hashPassword(check.password)]
    );
    await clearFailures(user.email.toLowerCase());

    return res.json({ success: true, message: "Password updated successfully. You can now sign in." });
  } catch (err) {
    console.error("[auth] reset-password error:", err.message);
    return res.status(500).json({ error: "Failed to reset password. Please try again." });
  }
});

function buildResetLink(token) {
  const base = (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/+$/, "");
  return `${base}/?resetToken=${encodeURIComponent(token)}`;
}

// ---------------------------------------------------------------------------
// Lockout endpoints (unchanged API)
// ---------------------------------------------------------------------------

/**
 * POST /api/auth/lockout-status  { email }
 * Reports whether an email is currently locked and how many attempts remain.
 */
router.post("/lockout-status", rateLimit, async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    if (!email) return res.status(400).json({ error: "A valid email is required." });

    const snap = await adminDb.collection(COLLECTION).doc(email).get();
    return res.json(summarize(snap.exists ? snap.data() : null));
  } catch (err) {
    console.error("[auth] lockout-status error:", err.message);
    return res.status(500).json({ error: "Could not check lockout status." });
  }
});

/**
 * POST /api/auth/record-failure  { email }
 * Records a failed sign-in. The 3rd failure locks the email for 24 hours.
 */
router.post("/record-failure", rateLimit, async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    if (!email) return res.status(400).json({ error: "A valid email is required." });

    const ref = adminDb.collection(COLLECTION).doc(email);
    const result = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = snap.exists ? snap.data() : {};
      const state = summarize(current);

      // Already locked: do not extend or increment.
      if (state.locked) return state;

      // A previous lock that has expired starts a fresh count.
      const expired = toMillis(current.lockedUntil) && toMillis(current.lockedUntil) <= Date.now();
      const previous = expired ? 0 : current.failedAttempts || 0;
      const failedAttempts = previous + 1;

      const update = {
        email,
        failedAttempts,
        lockedUntil: null,
        lastFailedAt: admin.firestore.Timestamp.now(),
      };
      if (failedAttempts >= MAX_ATTEMPTS) {
        update.lockedUntil = admin.firestore.Timestamp.fromMillis(Date.now() + LOCK_DURATION_MS);
      }
      tx.set(ref, update, { merge: true });
      return summarize(update);
    });

    return res.json(result);
  } catch (err) {
    console.error("[auth] record-failure error:", err.message);
    return res.status(500).json({ error: "Could not record failed attempt." });
  }
});

/**
 * POST /api/auth/clear-failures
 * Authenticated: resets the failure counter for the signed-in user's email.
 */
router.post("/clear-failures", rateLimit, verifyToken, async (req, res) => {
  try {
    const email = normalizeEmail(req.user.email);
    if (!email) return res.status(400).json({ error: "Token has no valid email." });
    await adminDb.collection(COLLECTION).doc(email).delete();
    return res.json({ cleared: true });
  } catch (err) {
    console.error("[auth] clear-failures error:", err.message);
    return res.status(500).json({ error: "Could not clear failed attempts." });
  }
});

/**
 * GET /api/auth/system-status
 * Returns current municipal system status (systemActive / maintenanceMode).
 */
router.get("/system-status", async (req, res) => {
  try {
    res.set({
      "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
      Pragma: "no-cache",
      Expires: "0",
    });
    const snap = await adminDb.collection("systemSettings").doc("maintenance").get();
    if (!snap.exists) {
      return res.json({ systemActive: true, maintenanceMode: false });
    }
    const data = snap.data();
    const isActive = data.systemActive !== undefined ? Boolean(data.systemActive) : !data.maintenanceMode;
    return res.json({ systemActive: isActive, maintenanceMode: !isActive });
  } catch (err) {
    console.warn("[auth] system-status check fallback:", err.message);
    return res.json({ systemActive: true, maintenanceMode: false });
  }
});

function validateStrongPassword(rawPassword) {
  const cleanPassword = (typeof rawPassword === "string" ? rawPassword : "")
    .trim()
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, "");

  if (cleanPassword.length < 6 || cleanPassword.length > 128) {
    return { error: "New password must be between 6 and 128 characters." };
  }

  if (
    !/[A-Z]/.test(cleanPassword) ||
    !/[a-z]/.test(cleanPassword) ||
    !/\d/.test(cleanPassword) ||
    !/[^A-Za-z0-9\s]/.test(cleanPassword)
  ) {
    return {
      error: "New password must contain capital and small letters, a number, and a symbol.",
    };
  }

  return { password: cleanPassword };
}

/**
 * POST /api/auth/complete-first-login-password
 * Authenticated: updates the signed-in user's password in Firebase Auth
 * ONLY when `mustChangePassword === true` in Firestore, then clears the flag.
 */
router.post("/complete-first-login-password", rateLimit, verifyToken, async (req, res) => {
  try {
    const uid = req.user.uid;
    const userDocSnap = await adminDb.collection("users").doc(uid).get();
    if (!userDocSnap.exists || userDocSnap.data()?.mustChangePassword !== true) {
      return res.status(403).json({
        error: "Password update requires confirming your current password from your profile.",
      });
    }

    const check = validateStrongPassword(req.body.newPassword);
    if (check.error) {
      return res.status(400).json({ error: check.error });
    }

    await adminAuth.updateUser(uid, { password: check.password });

    await adminDb.collection("users").doc(uid).set(
      {
        mustChangePassword: false,
        passwordUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    return res.json({
      success: true,
      message: "Password updated successfully.",
    });
  } catch (err) {
    console.error("[auth] complete-first-login-password error:", err.message);
    return res.status(500).json({
      error: "Failed to update password. Please try again.",
    });
  }
});

/**
 * POST /api/auth/change-password
 * Authenticated: requires recent re-authentication with the user's current password
 * (enforced via Firebase ID token `auth_time`), updates Firebase Auth securely,
 * and records `passwordUpdatedAt` in Firestore. No password is ever stored in Firestore.
 */
router.post("/change-password", rateLimit, verifyToken, async (req, res) => {
  try {
    const uid = req.user.uid;
    const authTimeSec = Number(req.user.auth_time || 0);
    const nowSec = Math.floor(Date.now() / 1000);

    // Enforce that the user just re-authenticated with their current password (within 2 minutes)
    if (!authTimeSec || nowSec - authTimeSec > 120) {
      return res.status(401).json({
        error: "Please verify your current password before updating to a new password.",
      });
    }

    const check = validateStrongPassword(req.body.newPassword);
    if (check.error) {
      return res.status(400).json({ error: check.error });
    }

    await adminAuth.updateUser(uid, { password: check.password });

    await adminDb.collection("users").doc(uid).set(
      {
        mustChangePassword: false,
        passwordUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    return res.json({
      success: true,
      message: "Password updated successfully.",
    });
  } catch (err) {
    console.error("[auth] change-password error:", err.message);
    return res.status(500).json({
      error: "Failed to update password. Please try again.",
    });
  }
});

module.exports = router;
