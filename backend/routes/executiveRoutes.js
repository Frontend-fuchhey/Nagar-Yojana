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

    const projectId = parseProjectId(rawProjectId);
    if (!projectId) {
      return res.status(400).json({ error: "Assigned Project ID is invalid." });
    }

    const cleanEmail = rawEmail.trim().toLowerCase();
    const cleanName = rawName.trim();
    const cleanPhone = rawPhone ? String(rawPhone).trim() : null;
    const projectIdStr = String(projectId);

    const { rows: projRows } = await query("SELECT * FROM projects WHERE id = $1", [projectId]);
    const projectData = projRows[0];
    if (!projectData) {
      return res.status(404).json({ error: "Assigned project not found." });
    }

    // Ward Executives can only appoint contractors to projects in their own ward
    if (
      req.user.role === "WARD_EXEC" &&
      projectData.ward_number &&
      Number(projectData.ward_number) !== Number(req.user.wardNumber)
    ) {
      return res.status(403).json({ error: "You can only appoint contractors to projects in your assigned ward." });
    }

    let wardNumber = req.user.wardNumber;
    if (projectData.ward_number) {
      wardNumber = Number(projectData.ward_number);
    } else if (req.user.role === "SUPER_ADMIN" && req.body.wardNumber) {
      wardNumber = Number(req.body.wardNumber);
    }
    wardNumber = validWard(wardNumber) || 4;

    const projectTitle = projectData.title || req.body.projectTitle || "Civic Infrastructure Project";

    const tempPassword = generateTemporaryPassword(10);
    const passwordHash = await hashPassword(tempPassword);
    const uid = newUid();

    let contractorId;
    try {
      contractorId = await withTransaction(async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`CON-${wardNumber}`]);
        const { rows } = await client.query(
          `SELECT COALESCE(MAX(NULLIF(SUBSTRING(contractor_id FROM '-(\\d+)$'), '')::int), 0) AS max_seq
             FROM users WHERE role = 'CONTRACTOR' AND ward_number = $1`,
          [wardNumber]
        );
        const id = `CON-${wardNumber}-${rows[0].max_seq + 1}`;

        await client.query(
          `INSERT INTO users (uid, email, password_hash, company_name, full_name, display_name, phone, role, ward_number,
                              contractor_id, project_id, project_title, appointed_by, is_active, must_change_password)
           VALUES ($1, $2, $3, $4, $4, $4, $5, 'CONTRACTOR', $6, $7, $8, $9, $10, TRUE, TRUE)`,
          [
            uid,
            cleanEmail,
            passwordHash,
            cleanName,
            cleanPhone,
            wardNumber,
            id,
            projectId,
            projectTitle,
            req.user.uid || req.user.email || "Ward Executive",
          ]
        );

        await client.query(
          `UPDATE projects
              SET contractor_id = $2, contractor = $3, contractor_email = $4, contractor_phone = $5
            WHERE id = $1`,
          [projectId, uid, cleanName, cleanEmail, cleanPhone]
        );

        await client.query("DELETE FROM login_lockouts WHERE email = $1", [cleanEmail]);
        return id;
      });
    } catch (err) {
      if (err.code === "23505") {
        return res.status(409).json({ error: `A user account with email '${cleanEmail}' already exists.` });
      }
      throw err;
    }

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
      uid,
      contractorId,
      wardNumber,
      projectId: projectIdStr,
      emailSent: emailDispatched,
    });
  } catch (error) {
    console.error("[ExecutiveRoutes] Error provisioning contractor:", error);
    return res.status(500).json({ error: "Failed to provision contractor.", details: error.message });
  }
});

/**
 * GET /api/executive/contractors
 * Returns all contractors appointed for the Ward Executive's ward (or all for Super Admin).
 */
router.get("/contractors", verifyToken, requireWardExec, async (req, res) => {
  try {
    let rows;
    if (req.user.role !== "SUPER_ADMIN" && req.user.wardNumber) {
      ({ rows } = await query("SELECT * FROM users WHERE role = 'CONTRACTOR' AND ward_number = $1", [
        Number(req.user.wardNumber),
      ]));
    } else {
      ({ rows } = await query("SELECT * FROM users WHERE role = 'CONTRACTOR'"));
    }
    return res.json({ contractors: rows.map(userToApi) });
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
    const { rows } = await query("SELECT * FROM users WHERE uid = $1", [uid]);
    const data = rows[0];
    if (!data) {
      return res.status(404).json({ error: "Contractor profile not found." });
    }

    if (req.user.role !== "SUPER_ADMIN" && Number(data.ward_number) !== Number(req.user.wardNumber)) {
      return res.status(403).json({ error: "Cannot manage contractors outside your ward." });
    }

    const tempPassword = generateTemporaryPassword(10);
    await query(
      `UPDATE users SET password_hash = $2, must_change_password = TRUE, last_password_reset_at = NOW()
        WHERE uid = $1`,
      [uid, await hashPassword(tempPassword)]
    );

    if (data.email) {
      await query("DELETE FROM login_lockouts WHERE email = $1", [data.email.toLowerCase().trim()]).catch(() => {});
    }

    let emailSent = true;
    try {
      await sendContractorCredentials({
        name: data.company_name || data.full_name,
        companyName: data.company_name,
        email: data.email,
        wardNumber: data.ward_number,
        tempPassword,
        contractorId: data.contractor_id,
        projectTitle: data.project_title,
        projectId: data.project_id !== null ? String(data.project_id) : null,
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
    const { rows } = await query("SELECT * FROM users WHERE uid = $1", [uid]);
    const data = rows[0];
    if (!data) {
      return res.status(404).json({ error: "Contractor profile not found." });
    }

    if (req.user.role !== "SUPER_ADMIN" && Number(data.ward_number) !== Number(req.user.wardNumber)) {
      return res.status(403).json({ error: "Cannot delete contractor from another ward." });
    }

    await withTransaction(async (client) => {
      if (data.project_id !== null) {
        await client.query(
          `UPDATE projects
              SET contractor_id = NULL, contractor = 'Pending Appointment', contractor_email = NULL
            WHERE id = $1`,
          [data.project_id]
        );
      }
      await client.query("DELETE FROM users WHERE uid = $1", [uid]);
    });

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
    const projectId = parseProjectId(req.params.id);
    const { progress, status, remarks } = req.body;

    const { rows } = projectId ? await query("SELECT * FROM projects WHERE id = $1", [projectId]) : { rows: [] };
    const project = rows[0];
    if (!project) {
      return res.status(404).json({ error: "Project not found." });
    }

    if (req.user.role === "CONTRACTOR") {
      if (project.contractor_id && project.contractor_id !== req.user.uid) {
        return res.status(403).json({ error: "Forbidden: You are not assigned to this project." });
      }
    }

    const sets = ["updated_at = NOW()", "last_reported_by = $2"];
    const params = [projectId, req.user.displayName || req.user.email || req.user.role];
    const updatedFields = { lastReportedBy: params[1] };

    if (progress !== undefined) {
      const p = Math.min(100, Math.max(0, Math.round(Number(progress)) || 0));
      params.push(p);
      sets.push(`progress = $${params.length}`);
      updatedFields.progress = p;
    }
    if (status) {
      const s = String(status).toUpperCase();
      params.push(s);
      sets.push(`status = $${params.length}`);
      updatedFields.status = s;
    }
    if (remarks !== undefined) {
      params.push(String(remarks));
      sets.push(`contractor_remarks = $${params.length}`);
      updatedFields.contractorRemarks = String(remarks);
    }

    const { rows: saved } = await query(
      `UPDATE projects SET ${sets.join(", ")} WHERE id = $1 RETURNING updated_at`,
      params
    );
    updatedFields.updatedAt = saved[0].updated_at.toISOString();

    return res.json({ message: "Project progress updated successfully.", updatedFields });
  } catch (error) {
    console.error("[ExecutiveRoutes] Error updating progress:", error);
    return res.status(500).json({ error: "Failed to update progress.", details: error.message });
  }
});

module.exports = router;
