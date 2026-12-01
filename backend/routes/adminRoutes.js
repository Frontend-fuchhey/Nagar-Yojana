const express = require("express");
const { query, withTransaction } = require("../db");
const { verifyToken, requireSuperAdmin, requireWardExec } = require("../middleware/authMiddleware");
const { sendWardExecCredentials, sendPasswordResetEmailService, sendAdminCredentials } = require("../services/emailService");
const { generateTemporaryPassword } = require("../utils/passwordHelper");
const { hashPassword, newUid, signResetToken } = require("../utils/authHelper");
const { userToApi } = require("../db/mappers");
const { buildResetLink } = require("./authRoutes");

const router = express.Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const pad2 = (n) => (n < 10 ? "0" + n : String(n));

const isUniqueViolation = (err) => err && err.code === "23505";

/**
 * Next sequential ID for a ward, e.g. WE-4-3 / CON-4-3.
 * Uses the highest existing sequence (not a row count) so deleted rows never cause a duplicate.
 */
async function nextSequentialId(client, { prefix, role, column, ward }) {
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS count,
            COALESCE(MAX(NULLIF(SUBSTRING(${column} FROM '-(\\d+)$'), '')::int), 0) AS max_seq
       FROM users
      WHERE role = $1 AND ward_number = $2`,
    [role, ward]
  );
  const { count, max_seq } = rows[0];
  return { id: `${prefix}-${ward}-${max_seq + 1}`, currentCount: count };
}

function postFor(u) {
  if (u.role === "SUPER_ADMIN") return "Super Administrator";
  if (u.role === "WARD_EXEC") return `Ward Executive (Ward ${u.wardNumber ? pad2(u.wardNumber) : "N/A"})`;
  if (u.role === "CONTRACTOR") return `Civic Contractor (Ward ${u.wardNumber ? pad2(u.wardNumber) : "N/A"})`;
  return "Municipal Staff";
}

/**
 * POST /api/admin/provision-ward-exec
 *
 * Provisions a new Ward Executive for a designated ward (1 - 19):
 * 1. Validates payload (fullName/name, phone/number, email/gmail, wardNumber, servicePeriod/timePeriod)
 * 2. Calculates sequential executive ID for the ward (e.g. WE-4-1, WE-4-2, WE-12-1)
 * 3. Generates a temporary password (bcrypt-hashed in the users table)
 * 4. Stores the user row with role WARD_EXEC, wardNumber, executiveId
 * 5. Dispatches onboarding email with login credentials and sequential ID
 */
router.post("/provision-ward-exec", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const rawEmail = req.body.email || req.body.gmail;
    const rawFullName = req.body.fullName || req.body.name;
    const rawPhone = req.body.phone || req.body.number;
    const rawWardNumber = req.body.wardNumber;
    const rawServicePeriod = req.body.servicePeriod || req.body.timePeriod;

    if (!rawEmail || typeof rawEmail !== "string" || !EMAIL_RE.test(rawEmail.trim())) {
      return res.status(400).json({ error: "A valid email address is required." });
    }

    const ward = Number(rawWardNumber);
    if (!Number.isInteger(ward) || ward < 1 || ward > 19) {
      return res.status(400).json({
        error: "Invalid wardNumber. Biratnagar Metropolitan City comprises wards 1 through 19 (must be an integer from 1 to 19).",
      });
    }

    if (!rawFullName || typeof rawFullName !== "string" || !rawFullName.trim()) {
      return res.status(400).json({ error: "Full name is required." });
    }

    const cleanEmail = rawEmail.trim().toLowerCase();
    const cleanFullName = rawFullName.trim();
    const cleanPhone = rawPhone ? String(rawPhone).trim() : null;
    const cleanServicePeriod =
      rawServicePeriod && typeof rawServicePeriod === "string" && rawServicePeriod.trim()
        ? rawServicePeriod.trim()
        : "2081 - 2086 B.S.";

    const tempPassword = generateTemporaryPassword(10);
    const passwordHash = await hashPassword(tempPassword);
    const uid = newUid();

    let executiveId;
    try {
      executiveId = await withTransaction(async (client) => {
        // Serialize ID allocation per ward.
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`WE-${ward}`]);
        const { id } = await nextSequentialId(client, {
          prefix: "WE",
          role: "WARD_EXEC",
          column: "executive_id",
          ward,
        });
        await client.query(
          `INSERT INTO users (uid, email, password_hash, full_name, display_name, phone, role, ward_number,
                              executive_id, service_period, is_active, must_change_password)
           VALUES ($1, $2, $3, $4, $4, $5, 'WARD_EXEC', $6, $7, $8, TRUE, TRUE)`,
          [uid, cleanEmail, passwordHash, cleanFullName, cleanPhone, ward, id, cleanServicePeriod]
        );
        await client.query("DELETE FROM login_lockouts WHERE email = $1", [cleanEmail]);
        return id;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return res.status(409).json({
          error: `A user account with email '${cleanEmail}' already exists in the system.`,
        });
      }
      throw err;
    }

    let emailDispatched = true;
    try {
      await sendWardExecCredentials({
        name: cleanFullName,
        fullName: cleanFullName,
        email: cleanEmail,
        wardNumber: ward,
        servicePeriod: cleanServicePeriod,
        executiveId,
        tempPassword,
      });
    } catch (emailErr) {
      console.error("[AdminRoutes] Warning: Email dispatch encountered an issue:", emailErr.message);
      emailDispatched = false;
    }

    return res.status(201).json({
      message: "Ward Executive successfully provisioned",
      uid,
      executiveId,
      wardNumber: ward,
      emailSent: emailDispatched,
    });
  } catch (error) {
    console.error("[AdminRoutes] Error provisioning Ward Executive:", error);
    return res.status(500).json({
      error: "An unexpected error occurred while provisioning the Ward Executive.",
      details: error.message,
    });
  }
});

/**
 * GET /api/admin/ward-execs
 * Lists all registered Ward Executives, sorted by wardNumber, then executiveId.
 */
router.get("/ward-execs", verifyToken, requireWardExec, async (req, res) => {
  try {
    const { rows } = await query("SELECT * FROM users WHERE role = 'WARD_EXEC'");
    const executives = rows.map(userToApi);
    executives.sort((a, b) => {
      const wardA = Number(a.wardNumber) || 0;
      const wardB = Number(b.wardNumber) || 0;
      if (wardA !== wardB) return wardA - wardB;
      return String(a.executiveId || "").localeCompare(String(b.executiveId || ""), undefined, { numeric: true });
    });
    return res.json({ executives });
  } catch (error) {
    console.error("[AdminRoutes] Error listing Ward Executives:", error);
    return res.status(500).json({ error: "Failed to retrieve Ward Executives list.", details: error.message });
  }
});

/**
 * GET /api/admin/next-id/:wardNumber
 * Returns the next anticipated sequential ID for a given ward (e.g. { nextExecutiveId: 'WE-4-1' }).
 */
router.get("/next-id/:wardNumber", verifyToken, requireWardExec, async (req, res) => {
  try {
    const ward = Number(req.params.wardNumber);
    if (!Number.isInteger(ward) || ward < 1 || ward > 19) {
      return res.status(400).json({
        error: "Invalid wardNumber. Biratnagar Metropolitan City comprises wards 1 through 19 (must be an integer from 1 to 19).",
      });
    }

    const { id, currentCount } = await nextSequentialId(
      { query: (t, p) => query(t, p) },
      { prefix: "WE", role: "WARD_EXEC", column: "executive_id", ward }
    );

    return res.json({ nextExecutiveId: id, wardNumber: ward, currentCount });
  } catch (error) {
    console.error("[AdminRoutes] Error calculating next executive ID:", error);
    return res.status(500).json({ error: "Failed to calculate next executive ID.", details: error.message });
  }
});

/**
 * GET /api/admin/users
 * Super Admin only: lists all municipal users with name, email, post/role, and sign-in metadata.
 */
router.get("/users", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const { rows } = await query("SELECT * FROM users");
    const users = rows.map((row) => {
      const u = userToApi(row);
      return {
        ...u,
        fullName: u.fullName || u.companyName || u.displayName || "System User",
        post: postFor(u),
        creationTime: u.createdAt,
        lastSignInTime: u.lastLoginAt,
        isActive: u.isActive !== false,
      };
    });

    const roleWeight = { SUPER_ADMIN: 1, WARD_EXEC: 2, CONTRACTOR: 3 };
    users.sort((a, b) => {
      const weightA = roleWeight[a.role] || 99;
      const weightB = roleWeight[b.role] || 99;
      if (weightA !== weightB) return weightA - weightB;
      const wardA = Number(a.wardNumber) || 0;
      const wardB = Number(b.wardNumber) || 0;
      if (wardA !== wardB) return wardA - wardB;
      return String(a.fullName || "").localeCompare(String(b.fullName || ""));
    });

    return res.json({ users });
  } catch (error) {
    console.error("[AdminRoutes] Error listing all users:", error);
    return res.status(500).json({ error: "Failed to retrieve users list.", details: error.message });
  }
});

/**
 * POST /api/admin/users/reset-password  { email, name? }
 * Super Admin only: generates a password reset link and emails it to that user.
 */
router.post("/users/reset-password", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    if (!email || !email.includes("@")) {
      return res.status(400).json({ error: "A valid email is required." });
    }

    const { rows } = await query("SELECT * FROM users WHERE LOWER(email) = $1", [email]);
    if (!rows[0]) {
      return res.status(404).json({ error: `No account exists for ${email}.` });
    }

    const resetLink = buildResetLink(signResetToken(rows[0]));
    let emailSent = false;
    try {
      emailSent = await sendPasswordResetEmailService({
        email,
        name: req.body.name || email.split("@")[0],
        resetLink,
      });
    } catch (e) {
      console.warn("[AdminRoutes] Email dispatch warning:", e.message);
    }

    return res.json({
      success: true,
      email,
      emailSent,
      resetLink,
      message: `Password reset email dispatched to ${email}.`,
    });
  } catch (error) {
    console.error("[AdminRoutes] Error resetting user password:", error);
    return res.status(500).json({ error: "Failed to generate password reset for user.", details: error.message });
  }
});

/**
 * GET /api/admin/lockouts
 * Super Admin only: lists accounts that are currently locked out (24h lockout).
 */
router.get("/lockouts", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const now = Date.now();
    const snap = await adminDb.collection("loginLockouts").where("lockedUntil", ">", admin.firestore.Timestamp.fromMillis(now)).get();
    const lockouts = snap.docs.map((d) => {
      const data = d.data();
      return {
        email: data.email || d.id,
        failedAttempts: data.failedAttempts || 0,
        lockedUntil: data.lockedUntil ? data.lockedUntil.toMillis() : null,
        lastFailedAt: data.lastFailedAt ? data.lastFailedAt.toMillis() : null,
      };
    });
    lockouts.sort((a, b) => (b.lastFailedAt || 0) - (a.lastFailedAt || 0));
    return res.json({ lockouts });
  } catch (error) {
    console.error("[AdminRoutes] Error listing lockouts:", error);
    return res.status(500).json({ error: "Failed to list locked accounts." });
  }
});

/**
 * POST /api/admin/lockouts/unlock  { email }
 * Super Admin only: removes the lockout record so the account can sign in again.
 */
router.post("/lockouts/unlock", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    if (!email || email.includes("/")) {
      return res.status(400).json({ error: "A valid email is required." });
    }
    await adminDb.collection("loginLockouts").doc(email).delete();
    return res.json({ unlocked: true, email });
  } catch (error) {
    console.error("[AdminRoutes] Error unlocking account:", error);
    return res.status(500).json({ error: "Failed to unlock account." });
  }
});

/**
 * DELETE /api/admin/ward-exec/:uid
 * Super Admin only: deletes a Ward Executive from Firebase Auth and Firestore.
 */
router.delete("/ward-exec/:uid", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const { uid } = req.params;
    if (!uid) {
      return res.status(400).json({ error: "Executive UID is required." });
    }

    const userDocRef = adminDb.collection("users").doc(uid);
    const userSnap = await userDocRef.get();
    let userData = userSnap.exists ? userSnap.data() : null;

    // 1. Delete from Firebase Auth by UID
    try {
      await adminAuth.deleteUser(uid);
    } catch (authErr) {
      if (authErr.code !== "auth/user-not-found") {
        console.warn("[AdminRoutes] Warning deleting user by UID from Auth:", authErr.message);
      }
    }

    // 1b. If email is known (or queryable), also verify no Auth user remains with that email
    const emailToClean = userData?.email || req.query?.email || req.body?.email;
    if (emailToClean) {
      try {
        const authRecord = await adminAuth.getUserByEmail(emailToClean.toLowerCase().trim());
        if (authRecord && authRecord.uid) {
          await adminAuth.deleteUser(authRecord.uid);
        }
      } catch (e) {
        // user-not-found is expected and fine
      }
    }

    // 2. Delete primary user document from Firestore
    await userDocRef.delete();

    // 2b. Also purge any secondary or stray docs in `users` matching this email
    if (emailToClean) {
      try {
        const strayDocs = await adminDb
          .collection("users")
          .where("email", "==", emailToClean.toLowerCase().trim())
          .get();
        const batch = adminDb.batch();
        strayDocs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      } catch (e) {
        console.warn("[AdminRoutes] Warning cleaning stray Firestore docs:", e.message);
      }
    }

    // 3. Clean up any lockout document for this email
    if (emailToClean) {
      try {
        await adminDb.collection("loginLockouts").doc(emailToClean.toLowerCase().trim()).delete();
      } catch (e) {
        // ignore
      }
    }

    return res.json({
      message: "Ward Executive successfully removed and access revoked.",
      uid,
      wardNumber: userData?.wardNumber || null,
      email: userData?.email || null,
    });
  } catch (error) {
    console.error("[AdminRoutes] Error deleting Ward Executive:", error);
    return res.status(500).json({
      error: "Failed to revoke access and delete Ward Executive.",
      details: error.message,
    });
  }
});

/**
 * POST /api/admin/ward-exec/:uid/resend
 * Super Admin only: refreshes temporary password and dispatches onboarding credentials email.
 */
router.post("/ward-exec/:uid/resend", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const { uid } = req.params;
    if (!uid) {
      return res.status(400).json({ error: "Executive UID is required." });
    }

    const userDocRef = adminDb.collection("users").doc(uid);
    const userSnap = await userDocRef.get();
    if (!userSnap.exists) {
      return res.status(404).json({ error: "Executive profile not found." });
    }

    const data = userSnap.data();

    // Generate new secure, copy-friendly temporary password
    const tempPassword = generateTemporaryPassword(10);

    // Update password in Firebase Auth
    await adminAuth.updateUser(uid, { password: tempPassword });

    // Update mustChangePassword in Firestore
    await userDocRef.update({
      mustChangePassword: true,
      lastPasswordResetAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    // Clear any lockout record for this email so login succeeds immediately
    if (data.email) {
      try {
        await adminDb.collection("loginLockouts").doc(data.email.toLowerCase().trim()).delete();
      } catch (lErr) {}
    }

    // Send email
    let emailSent = true;
    try {
      await sendWardExecCredentials({
        name: data.fullName,
        fullName: data.fullName,
        email: data.email,
        wardNumber: data.wardNumber,
        servicePeriod: data.servicePeriod,
        executiveId: data.executiveId,
        tempPassword,
      });
    } catch (e) {
      console.warn("Failed sending email:", e.message);
      emailSent = false;
    }

    return res.json({
      message: "Credentials refreshed and dispatched.",
      email: data.email,
      emailSent,
    });
  } catch (error) {
    console.error("[AdminRoutes] Error resending credentials:", error);
    return res.status(500).json({
      error: "Failed to resend credentials.",
      details: error.message,
    });
  }
});

/**
 * POST /api/admin/toggle-system-status
 * Toggles maintenance break (freezes Ward Executive logins, allows only Super Admin).
 */
router.post("/toggle-system-status", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const { systemActive } = req.body;
    const isActive = Boolean(systemActive);
    await adminDb.collection("systemSettings").doc("maintenance").set(
      {
        systemActive: isActive,
        maintenanceMode: !isActive,
        updatedAt: new Date().toISOString(),
        updatedBy: req.user?.email || req.user?.uid || "SUPER_ADMIN",
      },
      { merge: true }
    );

    return res.json({
      success: true,
      systemActive: isActive,
      maintenanceMode: !isActive,
      message: isActive
        ? "Municipal system is active. Ward Executive logins are enabled."
        : "Maintenance break is active. Ward Executive logins are frozen.",
    });
  } catch (error) {
    console.error("[AdminRoutes] Error toggling system status:", error);
    return res.status(500).json({
      error: "Failed to toggle system maintenance status.",
      details: error.message,
    });
  }
});


/**
 * GET /api/admin/admins
 * Super Admin only: lists all registered Super Administrators with profile and auth metadata.
 */
router.get("/admins", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const snapshot = await adminDb.collection("users").where("role", "==", "SUPER_ADMIN").get();

    let authUsersList = [];
    try {
      const listRes = await adminAuth.listUsers(1000);
      authUsersList = listRes.users || [];
    } catch (authErr) {
      console.warn("[AdminRoutes] auth.listUsers warning:", authErr.message);
    }

    const adminsList = [];
    const processedUids = new Set();

    snapshot.forEach((doc) => {
      const d = doc.data();
      const authU = authUsersList.find(
        (u) => u.uid === doc.id || (d.email && u.email && u.email.toLowerCase() === d.email.toLowerCase())
      );
      processedUids.add(doc.id);
      if (authU) processedUids.add(authU.uid);

      adminsList.push({
        uid: doc.id,
        ...d,
        email: d.email || authU?.email || "",
        fullName: d.fullName || d.displayName || authU?.displayName || "System Administrator",
        designation: d.designation || "Super Administrator",
        role: "SUPER_ADMIN",
        creationTime: authU?.metadata?.creationTime || d.createdAt || null,
        lastSignInTime: authU?.metadata?.lastSignInTime || d.lastLoginAt || null,
        isActive: d.isActive !== false,
      });
    });

    authUsersList.forEach((authU) => {
      if (!processedUids.has(authU.uid)) {
        const isSuperAdmin = authU.customClaims?.role === "SUPER_ADMIN" || authU.email?.toLowerCase().includes("admin");
        if (isSuperAdmin) {
          processedUids.add(authU.uid);
          adminsList.push({
            uid: authU.uid,
            email: authU.email || "",
            fullName: authU.displayName || authU.email?.split("@")[0] || "System Administrator",
            designation: "Super Administrator",
            role: "SUPER_ADMIN",
            creationTime: authU.metadata?.creationTime || null,
            lastSignInTime: authU.metadata?.lastSignInTime || null,
            isActive: true,
          });
        }
      }
    });

    adminsList.sort((a, b) => String(a.fullName || "").localeCompare(String(b.fullName || "")));
    return res.json({ admins: adminsList });
  } catch (error) {
    console.error("[AdminRoutes] Error listing administrators:", error);
    return res.status(500).json({
      error: "Failed to retrieve administrators directory.",
      details: error.message
    });
  }
});

/**
 * POST /api/admin/provision-admin
 * Super Admin only: provisions a new Super Administrator account.
 */
router.post("/provision-admin", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const rawEmail = req.body.email;
    const rawFullName = req.body.fullName || req.body.name;
    const rawPhone = req.body.phone;
    const rawDesignation = req.body.designation;

    if (!rawEmail || typeof rawEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail.trim())) {
      return res.status(400).json({ error: "A valid email address is required." });
    }

    if (!rawFullName || typeof rawFullName !== "string" || !rawFullName.trim()) {
      return res.status(400).json({ error: "Full name is required." });
    }

    const cleanEmail = rawEmail.trim().toLowerCase();
    const cleanFullName = rawFullName.trim();
    const cleanPhone = rawPhone ? String(rawPhone).trim() : null;
    const cleanDesignation = (rawDesignation && typeof rawDesignation === "string" && rawDesignation.trim())
      ? rawDesignation.trim()
      : "Super Administrator";

    // Generate secure temporary password
    const tempPassword = generateTemporaryPassword(10);

    // Create Firebase Auth user
    let userRecord;
    try {
      userRecord = await adminAuth.createUser({
        email: cleanEmail,
        password: tempPassword,
        displayName: cleanFullName
      });
    } catch (authError) {
      if (authError.code === "auth/email-already-exists") {
        return res.status(409).json({
          error: `An account with email '${cleanEmail}' already exists in the system.`
        });
      }
      throw authError;
    }

    // Set Custom Claims & Save Firestore Profile
    try {
      await adminAuth.setCustomUserClaims(userRecord.uid, {
        role: "SUPER_ADMIN"
      });

      const userDocData = {
        uid: userRecord.uid,
        email: cleanEmail,
        fullName: cleanFullName,
        phone: cleanPhone,
        designation: cleanDesignation,
        role: "SUPER_ADMIN",
        isActive: true,
        mustChangePassword: true,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      };

      await adminDb.collection("users").doc(userRecord.uid).set(userDocData);

      // Clear any lockout record
      try {
        await adminDb.collection("loginLockouts").doc(cleanEmail).delete();
      } catch (lockErr) {}

      // Dispatch onboarding email
      let emailSent = false;
      try {
        emailSent = await sendAdminCredentials({
          name: cleanFullName,
          email: cleanEmail,
          tempPassword,
          designation: cleanDesignation
        });
      } catch (emailErr) {
        console.warn("[AdminRoutes] Email dispatch warning:", emailErr.message);
      }

      return res.status(201).json({
        success: true,
        message: "Administrator provisioned successfully.",
        admin: {
          uid: userRecord.uid,
          email: cleanEmail,
          fullName: cleanFullName,
          phone: cleanPhone,
          designation: cleanDesignation,
          role: "SUPER_ADMIN",
          tempPassword,
          emailSent
        }
      });
    } catch (saveError) {
      console.error("[AdminRoutes] Rollback: Deleting orphan auth admin user:", saveError.message);
      try {
        await adminAuth.deleteUser(userRecord.uid);
      } catch (delErr) {
        console.error("[AdminRoutes] Cleanup error:", delErr.message);
      }
      throw saveError;
    }
  } catch (error) {
    console.error("[AdminRoutes] Error provisioning administrator:", error);
    return res.status(500).json({
      error: "Failed to provision administrator.",
      details: error.message
    });
  }
});

/**
 * POST /api/admin/admins/:uid/resend
 * Super Admin only: Regenerates temporary password and re-dispatches credentials.
 */
router.post("/admins/:uid/resend", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const { uid } = req.params;
    let userDoc = await adminDb.collection("users").doc(uid).get();
    let d = userDoc.exists ? userDoc.data() : null;

    let email = d?.email;
    let fullName = d?.fullName || d?.displayName;
    let designation = d?.designation || "Super Administrator";

    if (!email) {
      const authU = await adminAuth.getUser(uid);
      email = authU.email;
      fullName = fullName || authU.displayName;
    }

    if (!email) {
      return res.status(404).json({ error: "Administrator email not found." });
    }

    const tempPassword = generateTemporaryPassword(10);
    await adminAuth.updateUser(uid, { password: tempPassword });

    // Clear lockout
    try {
      await adminDb.collection("loginLockouts").doc(email.toLowerCase()).delete();
    } catch (e) {}

    let emailSent = false;
    try {
      emailSent = await sendAdminCredentials({
        name: fullName || "Administrator",
        email,
        tempPassword,
        designation
      });
    } catch (e) {
      console.warn("[AdminRoutes] Resend email warning:", e.message);
    }

    return res.json({
      success: true,
      message: `Credentials re-dispatched to ${email}.`,
      tempPassword,
      emailSent
    });
  } catch (error) {
    console.error("[AdminRoutes] Error resending admin credentials:", error);
    return res.status(500).json({
      error: "Failed to resend administrator credentials.",
      details: error.message
    });
  }
});

/**
 * DELETE /api/admin/admins/:uid
 * Super Admin only: Revokes and deletes an administrator account.
 */
router.delete("/admins/:uid", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const { uid } = req.params;

    // Disallow self-deletion
    if (req.user && req.user.uid === uid) {
      return res.status(400).json({
        error: "Security restriction: You cannot revoke your own administrative account."
      });
    }

    // Guard: Prevent deleting the last Super Admin
    const superAdminSnap = await adminDb.collection("users").where("role", "==", "SUPER_ADMIN").get();
    if (superAdminSnap.size <= 1) {
      return res.status(400).json({
        error: "Security restriction: Cannot remove the sole remaining Super Administrator."
      });
    }

    // Delete Firestore record
    await adminDb.collection("users").doc(uid).delete().catch(() => {});

    // Delete Auth user
    try {
      await adminAuth.deleteUser(uid);
    } catch (authErr) {
      if (authErr.code !== "auth/user-not-found") {
        console.warn("[AdminRoutes] Auth delete warning for admin:", authErr.message);
      }
    }

    return res.json({
      success: true,
      deleted: true,
      message: "Administrator account revoked successfully."
    });
  } catch (error) {
    console.error("[AdminRoutes] Error deleting administrator:", error);
    return res.status(500).json({
      error: "Failed to revoke administrator account.",
      details: error.message
    });
  }
});

/**
 * DELETE /api/admin/users/:uid
 * Super Admin only: permanently deletes a user account from Firebase Authentication,
 * Firestore (`users` collection, including stray docs by email), and `loginLockouts`.
 */
router.delete("/users/:uid", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const { uid } = req.params;
    if (!uid) {
      return res.status(400).json({ error: "User UID is required." });
    }

    const userDocRef = adminDb.collection("users").doc(uid);
    const userSnap = await userDocRef.get();
    const userData = userSnap.exists ? userSnap.data() : null;

    let authRecordByUid = null;
    try {
      authRecordByUid = await adminAuth.getUser(uid);
    } catch (e) {
      if (e.code !== "auth/user-not-found") {
        console.warn("[AdminRoutes] getUser warning during delete:", e.message);
      }
    }

    const emailToClean = (
      userData?.email ||
      authRecordByUid?.email ||
      req.query?.email ||
      req.body?.email ||
      ""
    )
      .toLowerCase()
      .trim();

    // Disallow self-deletion
    const requesterEmail = (req.user?.email || "").toLowerCase().trim();
    if (
      (req.user && req.user.uid === uid) ||
      (emailToClean && requesterEmail && emailToClean === requesterEmail)
    ) {
      return res.status(400).json({
        error: "Security restriction: You cannot delete your own account.",
      });
    }

    // Guard: Prevent deleting the sole remaining Super Admin
    const isTargetSuperAdmin =
      userData?.role === "SUPER_ADMIN" ||
      authRecordByUid?.customClaims?.role === "SUPER_ADMIN";
    if (isTargetSuperAdmin) {
      const superAdminSnap = await adminDb
        .collection("users")
        .where("role", "==", "SUPER_ADMIN")
        .get();
      if (superAdminSnap.size <= 1) {
        return res.status(400).json({
          error: "Security restriction: Cannot delete the sole remaining Super Administrator.",
        });
      }
    }

    // 1. Delete from Firebase Auth by UID
    try {
      await adminAuth.deleteUser(uid);
    } catch (authErr) {
      if (authErr.code !== "auth/user-not-found") {
        console.warn("[AdminRoutes] Auth delete warning for user:", authErr.message);
      }
    }

    // 1b. Also ensure no Firebase Auth record remains for this email
    if (emailToClean) {
      try {
        const authByEmail = await adminAuth.getUserByEmail(emailToClean);
        if (authByEmail && authByEmail.uid) {
          await adminAuth.deleteUser(authByEmail.uid);
        }
      } catch (e) {
        // auth/user-not-found is expected
      }
    }

    // 2. Delete primary Firestore user document
    await userDocRef.delete().catch(() => {});

    // 2b. Purge any stray Firestore `users` documents matching this email
    if (emailToClean) {
      try {
        const strayDocs = await adminDb
          .collection("users")
          .where("email", "==", emailToClean)
          .get();
        if (!strayDocs.empty) {
          const batch = adminDb.batch();
          strayDocs.forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
      } catch (e) {
        console.warn("[AdminRoutes] Warning cleaning stray Firestore user docs:", e.message);
      }
    }

    // 3. Clean up any login lockout document for this email
    if (emailToClean) {
      await adminDb.collection("loginLockouts").doc(emailToClean).delete().catch(() => {});
    }

    return res.json({
      success: true,
      deleted: true,
      uid,
      email: emailToClean || null,
      message: "User account permanently deleted from authentication and database.",
    });
  } catch (error) {
    console.error("[AdminRoutes] Error deleting user account:", error);
    return res.status(500).json({
      error: "Failed to delete user account.",
      details: error.message,
    });
  }
});

module.exports = router;
