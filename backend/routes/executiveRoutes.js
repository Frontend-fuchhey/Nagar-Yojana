const express = require("express");
const { query, withTransaction } = require("../db");
const { verifyToken, requireWardExec, requireWardExecOrContractor } = require("../middleware/authMiddleware");
const { sendContractorCredentials } = require("../services/emailService");
const { generateTemporaryPassword } = require("../utils/passwordHelper");
const { hashPassword, newUid } = require("../utils/authHelper");
const { userToApi, projectToApi, parseProjectId, validWard } = require("../db/mappers");

const router = express.Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isValidDate = (s) => DATE_RE.test(s) && !Number.isNaN(Date.parse(s));

/**
 * POST /api/executive/create-project
 * Allows Ward Executive (or Super Admin) to create a civic project for their ward.
 */
router.post("/create-project", verifyToken, requireWardExec, async (req, res) => {
  try {
    const { title, sector, location, budget, startDate, endDate, targetDate, date, description, imageUrl } = req.body;

    if (!title || typeof title !== "string" || !title.trim()) {
      return res.status(400).json({ error: "Project title is required." });
    }

    if (!budget || (typeof budget !== "string" && typeof budget !== "number")) {
      return res.status(400).json({ error: "Budget allocation is required." });
    }

    const cleanStartDate = typeof startDate === "string" ? startDate.trim() : "";
    const cleanEndDate = typeof endDate === "string" ? endDate.trim() : String(targetDate || date || "").trim();

    if (cleanStartDate && !isValidDate(cleanStartDate)) {
      return res.status(400).json({ error: "Start date must be a valid date (YYYY-MM-DD)." });
    }
    if (cleanEndDate && !isValidDate(cleanEndDate)) {
      return res.status(400).json({ error: "End date must be a valid date (YYYY-MM-DD)." });
    }
    if (cleanStartDate && cleanEndDate && cleanEndDate < cleanStartDate) {
      return res.status(400).json({ error: "End date cannot be earlier than start date." });
    }

    let cleanImageUrl = null;
    if (typeof imageUrl === "string" && imageUrl.trim()) {
      const trimmedImg = imageUrl.trim();
      const isHttpUrl = /^https?:\/\/.+/i.test(trimmedImg);
      const isDataImage = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmedImg);
      if (!isHttpUrl && !isDataImage) {
        return res.status(400).json({ error: "Invalid project image format. Please upload a PNG, JPG, or WebP image." });
      }
      if (trimmedImg.length > 750000) {
        return res.status(400).json({ error: "Project image is too large. Please choose a smaller image." });
      }
      cleanImageUrl = trimmedImg;
    }

    // Ward is strictly tied to logged-in Ward Executive unless Super Admin
    let wardNumber = req.user.wardNumber;
    if (req.user.role === "SUPER_ADMIN" && req.body.wardNumber) {
      wardNumber = validWard(req.body.wardNumber);
      if (!wardNumber) {
        return res.status(400).json({ error: "wardNumber must be an integer from 1 to 19." });
      }
    }
    wardNumber = validWard(wardNumber) || 4;

    const wardFormatted = `Ward ${wardNumber < 10 ? "0" + wardNumber : wardNumber}`;
    const cleanTitle = title.trim();
    const cleanSector = sector ? String(sector).trim() : "Roads & Drainage";
    const cleanLocation = location ? String(location).trim() : `Ward ${wardNumber}, Biratnagar`;
    const cleanBudget = String(budget).trim();
    const cleanTargetDate = cleanEndDate || "TBD";
    const cleanDescription = (description || `Infrastructure development project in ${wardFormatted}`).trim();

    // id = Date.now(); bump on the rare same-millisecond collision.
    let newId = Date.now();
    let row;
    for (let attempt = 0; attempt < 5 && !row; attempt++, newId++) {
      const { rows } = await query(
        `INSERT INTO projects (id, title, status, location, contractor, contractor_id, contractor_email, description,
                               budget, progress, sector, ward, ward_number, featured, start_date, end_date, date,
                               date_label, image_url, created_by)
         VALUES ($1, $2, 'ACTIVE', $3, 'Pending Appointment', NULL, NULL, $4, $5, 0, $6, $7, $8, FALSE, $9, $10, $11,
                 'Target Completion', $12, $13)
         ON CONFLICT (id) DO NOTHING
         RETURNING *`,
        [
          newId,
          cleanTitle,
          cleanLocation,
          cleanDescription,
          cleanBudget,
          cleanSector,
          wardFormatted,
          wardNumber,
          cleanStartDate || null,
          cleanEndDate || null,
          cleanTargetDate,
          cleanImageUrl,
          req.user.email || req.user.uid,
        ]
      );
      row = rows[0];
    }
    if (!row) throw new Error("Could not allocate a project id.");

    return res.status(201).json({ message: "Project successfully created.", project: projectToApi(row) });
  } catch (error) {
    console.error("[ExecutiveRoutes] Error creating project:", error);
    return res.status(500).json({ error: "Failed to create project.", details: error.message });
  }
});

/**
 * POST /api/executive/provision-contractor
 * Appoints and provisions a civic contractor for a project within the executive's ward.
 * Dispatches onboarding email via Resend:
 * - Sender strictly: "Nagar Yojana <admin@shrawankarki.com.np>"
 * - Subject: "Ward {Ward Number} | {Project Title} - Contractor Assignment"
 */
router.post("/provision-contractor", verifyToken, requireWardExec, async (req, res) => {
  try {
    const rawEmail = req.body.email || req.body.gmail;
    const rawName = req.body.companyName || req.body.fullName || req.body.name;
    const rawPhone = req.body.phone || req.body.number;
    const rawProjectId = req.body.projectId;

    if (!rawEmail || typeof rawEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail.trim())) {
      return res.status(400).json({ error: "A valid contractor email address is required." });
    }
    if (!rawName || typeof rawName !== "string" || !rawName.trim()) {
      return res.status(400).json({ error: "Contractor or Company name is required." });
    }
    if (!rawProjectId) {
      return res.status(400).json({ error: "Assigned Project ID is required." });
    }

    const cleanEmail = rawEmail.trim().toLowerCase();
    const cleanName = rawName.trim();
    const cleanPhone = rawPhone ? String(rawPhone).trim() : null;
    const projectIdStr = String(rawProjectId);

    // 2. Fetch Project details from Firestore
    let projectDocRef = adminDb.collection("projects").doc(projectIdStr);
    let projectSnap = await projectDocRef.get();
    let projectData = projectSnap.exists ? projectSnap.data() : null;

    // Ward number determination
    let wardNumber = req.user.wardNumber;
    if (projectData && projectData.wardNumber) {
      wardNumber = Number(projectData.wardNumber);
    } else if (req.user.role === "SUPER_ADMIN" && req.body.wardNumber) {
      wardNumber = Number(req.body.wardNumber);
    }
    wardNumber = Number(wardNumber) || 4;

    const projectTitle = projectData?.title || req.body.projectTitle || "Civic Infrastructure Project";

    // 3. Calculate sequential Contractor ID for this ward: CON-{wardNumber}-{seq}
    const existingContractorsSnap = await adminDb
      .collection("users")
      .where("role", "==", "CONTRACTOR")
      .where("wardNumber", "==", wardNumber)
      .get();

    const seqNumber = existingContractorsSnap.size + 1;
    const contractorId = `CON-${wardNumber}-${seqNumber}`;

    // 4. Generate secure, copy-friendly temporary password
    const tempPassword = generateTemporaryPassword(10);

    // 5. Create user in Firebase Auth
    let userRecord;
    try {
      userRecord = await adminAuth.createUser({
        email: cleanEmail,
        password: tempPassword,
        displayName: cleanName,
      });
    } catch (authError) {
      if (authError.code === "auth/email-already-exists") {
        return res.status(409).json({
          error: `A user account with email '${cleanEmail}' already exists.`,
        });
      }
      throw authError;
    }

    // 6. Set custom claims & write Firestore user profile
    try {
      await adminAuth.setCustomUserClaims(userRecord.uid, {
        role: "CONTRACTOR",
        wardNumber,
        contractorId,
        projectId: projectIdStr,
      });

      const userDocData = {
        uid: userRecord.uid,
        contractorId,
        email: cleanEmail,
        companyName: cleanName,
        fullName: cleanName,
        phone: cleanPhone,
        role: "CONTRACTOR",
        wardNumber,
        projectId: projectIdStr,
        projectTitle,
        isActive: true,
        mustChangePassword: true,
        appointedBy: req.user.uid || req.user.email || "Ward Executive",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      };

      await adminDb.collection("users").doc(userRecord.uid).set(userDocData);

      // 7. Update Project document with contractor assignment
      await projectDocRef.set(
        {
          contractorId: userRecord.uid,
          contractor: cleanName,
          contractorEmail: cleanEmail,
          contractorPhone: cleanPhone,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );

      // Clear any prior lockout record for this email
      try {
        await adminDb.collection("loginLockouts").doc(cleanEmail).delete();
      } catch (lErr) {}
    } catch (err) {
      // Rollback auth user if database writes fail
      try {
        await adminAuth.deleteUser(userRecord.uid);
      } catch (delErr) {}
      throw err;
    }

    // 8. Dispatch official onboarding email via Resend
    let emailDispatched = true;
    try {
      await sendContractorCredentials({
        name: cleanName,
        companyName: cleanName,
        email: cleanEmail,
        wardNumber,
        tempPassword,
        contractorId,
        projectTitle,
        projectId: projectIdStr,
      });
    } catch (emailErr) {
      console.warn("[ExecutiveRoutes] Contractor email sending warning:", emailErr.message);
      emailDispatched = false;
    }

    return res.status(201).json({
      message: "Contractor successfully appointed and provisioned.",
      uid: userRecord.uid,
      contractorId,
      wardNumber,
      projectId: projectIdStr,
      emailSent: emailDispatched,
    });
  } catch (error) {
    console.error("[ExecutiveRoutes] Error provisioning contractor:", error);
    return res.status(500).json({
      error: "Failed to provision contractor.",
      details: error.message,
    });
  }
});

/**
 * GET /api/executive/contractors
 * Returns all contractors appointed for the Ward Executive's ward (or all for Super Admin).
 */
router.get("/contractors", verifyToken, requireWardExec, async (req, res) => {
  try {
    let q = adminDb.collection("users").where("role", "==", "CONTRACTOR");
    if (req.user.role !== "SUPER_ADMIN" && req.user.wardNumber) {
      q = q.where("wardNumber", "==", Number(req.user.wardNumber));
    }

    const snap = await q.get();
    const contractors = [];
    snap.forEach((doc) => contractors.push(doc.data()));

    return res.json({ contractors });
  } catch (error) {
    console.error("[ExecutiveRoutes] Error listing contractors:", error);
    return res.status(500).json({ error: "Failed to list contractors.", details: error.message });
  }
});

/**
 * POST /api/executive/contractor/:uid/resend
 * Refreshes contractor password and resends assignment email.
 */
router.post("/contractor/:uid/resend", verifyToken, requireWardExec, async (req, res) => {
  try {
    const { uid } = req.params;
    const userDocRef = adminDb.collection("users").doc(uid);
    const snap = await userDocRef.get();
    if (!snap.exists) {
      return res.status(404).json({ error: "Contractor profile not found." });
    }

    const data = snap.data();
    // Security check: must belong to caller's ward
    if (req.user.role !== "SUPER_ADMIN" && Number(data.wardNumber) !== Number(req.user.wardNumber)) {
      return res.status(403).json({ error: "Cannot manage contractors outside your ward." });
    }

    // Generate new secure, copy-friendly temporary password
    const tempPassword = generateTemporaryPassword(10);

    await adminAuth.updateUser(uid, { password: tempPassword });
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

    let emailSent = true;
    try {
      await sendContractorCredentials({
        name: data.companyName || data.fullName,
        companyName: data.companyName,
        email: data.email,
        wardNumber: data.wardNumber,
        tempPassword,
        contractorId: data.contractorId,
        projectTitle: data.projectTitle,
        projectId: data.projectId,
      });
    } catch (e) {
      emailSent = false;
    }

    return res.json({ message: "Credentials resent successfully.", emailSent });
  } catch (error) {
    console.error("[ExecutiveRoutes] Error resending contractor credentials:", error);
    return res.status(500).json({ error: "Failed to resend credentials.", details: error.message });
  }
});

/**
 * DELETE /api/executive/contractor/:uid
 * Revokes contractor access and deletes profile.
 */
router.delete("/contractor/:uid", verifyToken, requireWardExec, async (req, res) => {
  try {
    const { uid } = req.params;
    const userDocRef = adminDb.collection("users").doc(uid);
    const snap = await userDocRef.get();
    if (!snap.exists) {
      return res.status(404).json({ error: "Contractor profile not found." });
    }

    const data = snap.data();
    if (req.user.role !== "SUPER_ADMIN" && Number(data.wardNumber) !== Number(req.user.wardNumber)) {
      return res.status(403).json({ error: "Cannot delete contractor from another ward." });
    }

    // If contractor is linked to a project, clear the contractor fields
    if (data.projectId) {
      try {
        await adminDb.collection("projects").doc(String(data.projectId)).update({
          contractorId: null,
          contractor: "Pending Appointment",
          contractorEmail: null,
          updatedAt: new Date().toISOString(),
        });
      } catch (pErr) {}
    }

    // Delete Firestore user document
    await userDocRef.delete();

    // Delete Firebase Auth user
    try {
      await adminAuth.deleteUser(uid);
    } catch (aErr) {}

    return res.json({ message: "Contractor appointment revoked successfully." });
  } catch (error) {
    console.error("[ExecutiveRoutes] Error deleting contractor:", error);
    return res.status(500).json({ error: "Failed to revoke contractor.", details: error.message });
  }
});

/**
 * PUT /api/executive/projects/:id/progress
 * Allows Contractor or Ward Executive to report physical completion milestones.
 */
router.put("/projects/:id/progress", verifyToken, requireWardExecOrContractor, async (req, res) => {
  try {
    const { id } = req.params;
    const { progress, status, remarks } = req.body;

    const projectDocRef = adminDb.collection("projects").doc(String(id));
    const snap = await projectDocRef.get();

    if (!snap.exists) {
      return res.status(404).json({ error: "Project not found." });
    }

    const project = snap.data();

    // If caller is CONTRACTOR, ensure they are assigned to this project
    if (req.user.role === "CONTRACTOR") {
      if (project.contractorId && project.contractorId !== req.user.uid) {
        return res.status(403).json({ error: "Forbidden: You are not assigned to this project." });
      }
    }

    const updates = {
      updatedAt: new Date().toISOString(),
      lastReportedBy: req.user.displayName || req.user.email || req.user.role,
    };

    if (progress !== undefined) {
      updates.progress = Math.min(100, Math.max(0, Number(progress)));
    }
    if (status) {
      updates.status = String(status).toUpperCase();
    }
    if (remarks !== undefined) {
      updates.contractorRemarks = String(remarks);
    }

    await projectDocRef.update(updates);

    return res.json({
      message: "Project progress updated successfully.",
      updatedFields: updates,
    });
  } catch (error) {
    console.error("[ExecutiveRoutes] Error updating progress:", error);
    return res.status(500).json({ error: "Failed to update progress.", details: error.message });
  }
});

module.exports = router;
