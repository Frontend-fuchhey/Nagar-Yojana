const express = require("express");
const crypto = require("crypto");
const { admin, adminAuth, adminDb } = require("../firebaseAdmin");
const { verifyToken, requireSuperAdmin, requireWardExec } = require("../middleware/authMiddleware");
const { sendWardExecCredentials, sendPasswordResetEmailService, sendAdminCredentials } = require("../services/emailService");
const { generateTemporaryPassword } = require("../utils/passwordHelper");

const router = express.Router();

/**
 * POST /api/admin/provision-ward-exec
 *
 * Provisions a new Ward Executive for a designated ward (1 - 19):
 * 1. Validates payload (fullName/name, phone/number, email/gmail, wardNumber, servicePeriod/timePeriod)
 * 2. Calculates sequential executive ID for the ward (e.g. WE-4-1, WE-4-2, WE-12-1)
 * 3. Generates secure random 8-character temporary password
 * 4. Creates user in Firebase Auth
 * 5. Sets custom user claims: { role: 'WARD_EXEC', wardNumber, executiveId }
 * 6. Stores user document in Firestore `users/{uid}`
 * 7. Dispatches onboarding email with login credentials and sequential ID
 */
router.post("/provision-ward-exec", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const rawEmail = req.body.email || req.body.gmail;
    const rawFullName = req.body.fullName || req.body.name;
    const rawPhone = req.body.phone || req.body.number;
    const rawWardNumber = req.body.wardNumber;
    const rawServicePeriod = req.body.servicePeriod || req.body.timePeriod;

    // 1. Validate required fields
    if (!rawEmail || typeof rawEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail.trim())) {
      return res.status(400).json({
        error: "A valid email address is required."
      });
    }

    const ward = Number(rawWardNumber);
    if (!Number.isInteger(ward) || ward < 1 || ward > 19) {
      return res.status(400).json({
        error: "Invalid wardNumber. Biratnagar Metropolitan City comprises wards 1 through 19 (must be an integer from 1 to 19)."
      });
    }

    if (!rawFullName || typeof rawFullName !== "string" || !rawFullName.trim()) {
      return res.status(400).json({
        error: "Full name is required."
      });
    }

    const cleanEmail = rawEmail.trim().toLowerCase();
    const cleanFullName = rawFullName.trim();
    const cleanPhone = rawPhone ? String(rawPhone).trim() : null;
    const cleanServicePeriod = (rawServicePeriod && typeof rawServicePeriod === "string" && rawServicePeriod.trim())
      ? rawServicePeriod.trim()
      : "2081 - 2086 B.S.";

    // 2. Calculate sequential executive ID for the ward
    const existingExecsSnap = await adminDb
      .collection("users")
      .where("role", "==", "WARD_EXEC")
      .where("wardNumber", "==", ward)
      .get();

    const seqNumber = existingExecsSnap.size + 1;
    const executiveId = `WE-${ward}-${seqNumber}`;

    // 3. Generate secure, copy-friendly temporary password
    const tempPassword = generateTemporaryPassword(10);

    // 4. Create user in Firebase Auth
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
          error: `A user account with email '${cleanEmail}' already exists in the system.`
        });
      }
      if (authError.code === "auth/invalid-password") {
        return res.status(400).json({
          error: "Generated temporary password does not meet Firebase Auth criteria."
        });
      }
      throw authError;
    }

    // 5. Assign Custom User Claims in Firebase Auth & 6. Save Firestore doc
    try {
      await adminAuth.setCustomUserClaims(userRecord.uid, {
        role: "WARD_EXEC",
        wardNumber: ward,
        executiveId
      });

      const userDocData = {
        uid: userRecord.uid,
        executiveId,
        email: cleanEmail,
        fullName: cleanFullName,
        phone: cleanPhone,
        role: "WARD_EXEC",
        wardNumber: ward,
        servicePeriod: cleanServicePeriod,
        isActive: true,
        mustChangePassword: true,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      };

      await adminDb.collection("users").doc(userRecord.uid).set(userDocData);
    } catch (saveError) {
      console.error("[AdminRoutes] Rollback: Deleting orphan auth user due to error:", saveError.message);
      try {
        await adminAuth.deleteUser(userRecord.uid);
      } catch (delErr) {
        console.error("[AdminRoutes] Failed to clean up user during rollback:", delErr.message);
      }
      throw saveError;
    }

    // Clear any prior lockout record for this email
    try {
      await adminDb.collection("loginLockouts").doc(cleanEmail).delete();
    } catch (lErr) {}

    // 7. Dispatch onboarding credentials email
    let emailDispatched = true;
    try {
      await sendWardExecCredentials({
        name: cleanFullName,
        fullName: cleanFullName,
        email: cleanEmail,
        wardNumber: ward,
        servicePeriod: cleanServicePeriod,
        executiveId,
        tempPassword
      });
    } catch (emailErr) {
      console.error("[AdminRoutes] Warning: Email dispatch encountered an issue:", emailErr.message);
      emailDispatched = false;
    }

    // 8. Return HTTP 201 Created
    return res.status(201).json({
      message: "Ward Executive successfully provisioned",
      uid: userRecord.uid,
      executiveId,
      wardNumber: ward,
      emailSent: emailDispatched
    });
  } catch (error) {
    console.error("[AdminRoutes] Error provisioning Ward Executive:", error);
    return res.status(500).json({
      error: "An unexpected error occurred while provisioning the Ward Executive.",
      details: error.message
    });
  }
});

/**
 * GET /api/admin/ward-execs
 * Lists all registered Ward Executives.
 * Accessible to Super Admin and authenticated staff.
 * Returns array sorted by wardNumber, then executiveId.
 */
router.get("/ward-execs", verifyToken, requireWardExec, async (req, res) => {
  try {
    const snapshot = await adminDb
      .collection("users")
      .where("role", "==", "WARD_EXEC")
      .get();

    const executives = [];
    snapshot.forEach((doc) => {
      executives.push(doc.data());
    });

    // Sort by wardNumber ascending, then executiveId ascending
    executives.sort((a, b) => {
      const wardA = Number(a.wardNumber) || 0;
      const wardB = Number(b.wardNumber) || 0;
      if (wardA !== wardB) {
        return wardA - wardB;
      }
      return String(a.executiveId || "").localeCompare(String(b.executiveId || ""), undefined, { numeric: true });
    });

    return res.json({ executives });
  } catch (error) {
    console.error("[AdminRoutes] Error listing Ward Executives:", error);
    return res.status(500).json({
      error: "Failed to retrieve Ward Executives list.",
      details: error.message
    });
  }
});

/**
 * GET /api/admin/next-id/:wardNumber
 * Returns the next anticipated sequential ID for a given ward (e.g. { nextExecutiveId: 'WE-4-1' }).
 * Allows the admin UI to display a live preview before provisioning.
 * Accessible to Super Admin and authenticated staff.
 */
router.get("/next-id/:wardNumber", verifyToken, requireWardExec, async (req, res) => {
  try {
    const ward = Number(req.params.wardNumber);
    if (!Number.isInteger(ward) || ward < 1 || ward > 19) {
      return res.status(400).json({
        error: "Invalid wardNumber. Biratnagar Metropolitan City comprises wards 1 through 19 (must be an integer from 1 to 19)."
      });
    }

    const existingExecsSnap = await adminDb
      .collection("users")
      .where("role", "==", "WARD_EXEC")
      .where("wardNumber", "==", ward)
      .get();

    const seqNumber = existingExecsSnap.size + 1;
    const nextExecutiveId = `WE-${ward}-${seqNumber}`;

    return res.json({
      nextExecutiveId,
      wardNumber: ward,
      currentCount: existingExecsSnap.size
    });
  } catch (error) {
    console.error("[AdminRoutes] Error calculating next executive ID:", error);
    return res.status(500).json({
      error: "Failed to calculate next executive ID.",
      details: error.message
    });
  }
});

/**
 * GET /api/admin/users
 * Super Admin only: lists all registered and logged-in municipal users with name, email, post/role, and auth metadata.
 */
router.get("/users", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const snapshot = await adminDb.collection("users").get();

    // Fetch auth users to get accurate metadata (creationTime, lastSignInTime)
    let authUsersList = [];
    try {
      const listRes = await adminAuth.listUsers(1000);
      authUsersList = listRes.users || [];
    } catch (authErr) {
      console.warn("[AdminRoutes] auth.listUsers warning:", authErr.message);
    }

    const mergedList = [];
    const processedUids = new Set();

    // 1. Process from Firestore collection
    snapshot.forEach((doc) => {
      const d = doc.data();
      const authU = authUsersList.find(
        (u) => u.uid === doc.id || (d.email && u.email && u.email.toLowerCase() === d.email.toLowerCase())
      );
      processedUids.add(doc.id);
      if (authU) processedUids.add(authU.uid);

      let post = "Municipal Staff";
      if (d.role === "SUPER_ADMIN") {
        post = "Super Administrator";
      } else if (d.role === "WARD_EXEC") {
        post = `Ward Executive (Ward ${d.wardNumber ? (d.wardNumber < 10 ? '0' + d.wardNumber : d.wardNumber) : 'N/A'})`;
      } else if (d.role === "CONTRACTOR") {
        post = `Civic Contractor (Ward ${d.wardNumber ? (d.wardNumber < 10 ? '0' + d.wardNumber : d.wardNumber) : 'N/A'})`;
      }

      mergedList.push({
        uid: doc.id,
        ...d,
        email: d.email || authU?.email || "",
        fullName: d.fullName || d.companyName || d.displayName || authU?.displayName || "System User",
        role: d.role || authU?.customClaims?.role || "WARD_EXEC",
        post,
        creationTime: authU?.metadata?.creationTime || d.createdAt || null,
        lastSignInTime: authU?.metadata?.lastSignInTime || d.lastLoginAt || null,
        isActive: d.isActive !== false,
      });
    });

    // 2. Add any Firebase Auth users that might not have a Firestore doc yet
    authUsersList.forEach((authU) => {
      if (!processedUids.has(authU.uid)) {
        processedUids.add(authU.uid);
        const role = authU.customClaims?.role || (authU.email?.includes("admin") ? "SUPER_ADMIN" : "USER");
        let post = "Municipal Staff";
        if (role === "SUPER_ADMIN") {
          post = "Super Administrator";
        } else if (role === "WARD_EXEC") {
          post = `Ward Executive (Ward ${authU.customClaims?.wardNumber || 'N/A'})`;
        } else if (role === "CONTRACTOR") {
          post = "Civic Contractor";
        }

        mergedList.push({
          uid: authU.uid,
          email: authU.email || "",
          fullName: authU.displayName || authU.email?.split("@")[0] || "Administrator",
          role,
          post,
          wardNumber: authU.customClaims?.wardNumber || null,
          creationTime: authU.metadata?.creationTime || null,
          lastSignInTime: authU.metadata?.lastSignInTime || null,
          isActive: true,
        });
      }
    });

    // Sort by role precedence (SUPER_ADMIN first, then WARD_EXEC, then CONTRACTOR), then by ward/name
    const roleWeight = { SUPER_ADMIN: 1, WARD_EXEC: 2, CONTRACTOR: 3 };
    mergedList.sort((a, b) => {
      const weightA = roleWeight[a.role] || 99;
      const weightB = roleWeight[b.role] || 99;
      if (weightA !== weightB) return weightA - weightB;
      const wardA = Number(a.wardNumber) || 0;
      const wardB = Number(b.wardNumber) || 0;
      if (wardA !== wardB) return wardA - wardB;
      return String(a.fullName || "").localeCompare(String(b.fullName || ""));
    });

    return res.json({ users: mergedList });
  } catch (error) {
    console.error("[AdminRoutes] Error listing all users:", error);
    return res.status(500).json({
      error: "Failed to retrieve users list.",
      details: error.message
    });
  }
});

/**
 * POST /api/admin/users/reset-password
 * Super Admin only: Generates a password reset link and dispatches email to that user.
 */
router.post("/users/reset-password", verifyToken, requireSuperAdmin, async (req, res) => {
  try {
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    if (!email || !email.includes("@")) {
      return res.status(400).json({ error: "A valid email is required." });
    }

    const resetLink = await adminAuth.generatePasswordResetLink(email);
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
    return res.status(500).json({
      error: "Failed to generate password reset for user.",
      details: error.message,
    });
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
