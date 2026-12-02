require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const adminRoutes = require("./routes/adminRoutes");
const authRoutes = require("./routes/authRoutes");
const executiveRoutes = require("./routes/executiveRoutes");
const { verifyToken, requireWardExec, requireWardExecOrContractor } = require("./middleware/authMiddleware");

const app = express();
const PORT = process.env.PORT || 5000;
const CORS_ORIGIN = process.env.CORS_ORIGIN;
const allowedOrigins = CORS_ORIGIN
  ? CORS_ORIGIN.split(",").map((o) => o.trim())
  : ["http://localhost:5173", "http://localhost:3000", "*"];

// Security middleware: set secure HTTP headers
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" }
}));

// CORS policy
app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin || allowedOrigins.includes("*") || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error("CORS policy violation: origin not allowed"));
    },
    credentials: true,
  })
);
app.use(express.json({ limit: "2mb" }));

const { query } = require("./db");
const { projectToApi, grievanceToApi, parseProjectId, validWard } = require("./db/mappers");

// Effective ward of a project/grievance row: ward_number, else the digits in the "Ward 04" label
const WARD_EXPR = "COALESCE(ward_number, NULLIF(SUBSTRING(ward FROM '(\\d+)'), '')::int)";

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => "\\" + c);

// GET /api/projects - Returns list of civic infrastructure projects
app.get("/api/projects", async (req, res) => {
  try {
    const rawWard = req.query.ward ? String(req.query.ward).trim() : "";
    const rawWardNumber = req.query.wardNumber ? Number(req.query.wardNumber) : null;
    const rawStatus = req.query.status ? String(req.query.status).trim() : "";
    const rawSector = req.query.sector ? String(req.query.sector).trim() : "";
    const rawQ = req.query.q ? String(req.query.q).trim() : "";

    const where = [];
    const params = [];
    const add = (sql, value) => {
      params.push(value);
      where.push(sql.replace(/\?/g, `$${params.length}`));
    };

    if (rawWardNumber && Number.isInteger(rawWardNumber)) {
      add(`${WARD_EXPR} = ?`, rawWardNumber);
    } else if (rawWard && rawWard.toLowerCase() !== "all") {
      const requestedNumMatch = rawWard.match(/(\d+)/);
      if (requestedNumMatch) {
        add(`${WARD_EXPR} = ?`, Number(requestedNumMatch[1]));
      } else {
        add("LOWER(ward) = LOWER(?)", rawWard);
      }
    }

    if (rawStatus && rawStatus.toLowerCase() !== "all") {
      add("UPPER(status) = UPPER(?)", rawStatus);
    }

    if (rawSector && rawSector.toLowerCase() !== "all") {
      add("LOWER(sector) = LOWER(?)", rawSector);
    }

    if (rawQ) {
      add(
        "(title ILIKE ? OR contractor ILIKE ? OR location ILIKE ? OR description ILIKE ? OR ward ILIKE ? OR sector ILIKE ?)",
        `%${escapeLike(rawQ)}%`
      );
    }

    const { rows } = await query(
      `SELECT * FROM projects ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC, id DESC`,
      params
    );
    res.json(rows.map(projectToApi));
  } catch (error) {
    console.error("[Server] Error retrieving projects:", error);
    res.status(500).json({ error: "Internal server error while retrieving projects." });
  }
});

// PUT /api/projects/:id - Update project progress and status (Staff / Ward Exec / Contractor / Admin)
app.put("/api/projects/:id", verifyToken, requireWardExecOrContractor, async (req, res) => {
  try {
    const projectId = parseProjectId(req.params.id);
    const { progress, status, remarks, imageUrl } = req.body;

    const { rows } = projectId ? await query("SELECT * FROM projects WHERE id = $1", [projectId]) : { rows: [] };
    const targetRow = rows[0];
    if (!targetRow) {
      return res.status(404).json({ error: "Project not found" });
    }
    const targetProject = projectToApi(targetRow);

    // Role check: Contractor can only update their assigned project and must attach a progress photo
    if (req.user.role === "CONTRACTOR") {
      const isAssigned =
        (targetProject.contractorId && targetProject.contractorId === req.user.uid) ||
        (targetProject.contractorEmail &&
          targetProject.contractorEmail.toLowerCase() === String(req.user.email || "").toLowerCase());
      if (!isAssigned) {
        return res.status(403).json({ error: "Forbidden: You are not assigned to this project." });
      }
      if (!imageUrl || typeof imageUrl !== "string" || !imageUrl.trim()) {
        return res.status(400).json({ error: "A site progress photo is required to save milestone progress." });
      }
    } else if (req.user.role === "WARD_EXEC") {
      const projWard = extractWardNumber(targetProject);
      if (projWard && Number(req.user.wardNumber) !== projWard) {
        return res.status(403).json({ error: "Forbidden: You can only update projects in your assigned ward." });
      }
    }

    const updates = { updatedAt: new Date().toISOString() };
    if (progress !== undefined) {
      updates.progress = Math.min(100, Math.max(0, Number(progress)));
    }
    if (status) {
      updates.status = String(status).toUpperCase();
    }
    if (remarks !== undefined) {
      updates.contractorRemarks = String(remarks);
    }
    if (typeof imageUrl === "string" && imageUrl.trim()) {
      const trimmedImg = imageUrl.trim();
      const isHttpUrl = /^https?:\/\/.+/i.test(trimmedImg);
      const isDataImage = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmedImg);
      if (!isHttpUrl && !isDataImage) {
        return res.status(400).json({ error: "Invalid progress image format. Please upload JPG, PNG, or WebP." });
      }
      if (trimmedImg.length > 750000) {
        return res.status(400).json({ error: "Progress photo is too large. Please choose a smaller image." });
      }
      updates.imageUrl = trimmedImg;
      updates.lastProgressPhotoAt = new Date().toISOString();
    }

    await docRef.set(updates, { merge: true });

    res.json({ message: "Project updated successfully", project: { ...targetProject, ...updates } });
  } catch (err) {
    console.error("[Server] Error updating project:", err);
    res.status(500).json({ error: "Failed to update project" });
  }
});

// GET /api/grievances - Retrieve grievances from Firestore (Staff / Ward Exec / Admin only)
app.get("/api/grievances", verifyToken, requireWardExec, async (req, res) => {
  try {
    const { adminDb } = require("./firebaseAdmin");
    const requestedWard = req.query.wardNumber ? Number(req.query.wardNumber) : null;
    const effectiveWard =
      req.user.role === "SUPER_ADMIN" ? requestedWard : Number(req.user.wardNumber) || requestedWard;

    let q = adminDb.collection("grievances");
    if (effectiveWard) {
      q = q.where("wardNumber", "==", effectiveWard);
    }
    const snap = await q.get();
    const list = [];
    snap.forEach((doc) => list.push({ id: doc.id, ...doc.data() }));
    list.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    res.json(list);
  } catch (err) {
    console.error("[Server] Error fetching grievances:", err);
    res.status(500).json({ error: "Failed to fetch grievances" });
  }
});

// POST /api/grievances - Submit new citizen grievance and persist to Firestore
app.post("/api/grievances", async (req, res) => {
  try {
    const { adminDb } = require("./firebaseAdmin");
    const { projectId, projectTitle, ward, wardNumber, name, phone, issueType, description } = req.body;
    const parsedWardNum =
      Number(wardNumber) ||
      (typeof ward === "string" && ward.match(/(\d+)/) ? Number(ward.match(/(\d+)/)[1]) : null);
    const id = `GRV-${Date.now().toString().slice(-6)}`;
    const newGrievance = {
      id,
      projectId: projectId ? String(projectId) : null,
      projectTitle: projectTitle || "Civic Project",
      ward: ward || (parsedWardNum ? `Ward ${parsedWardNum < 10 ? "0" + parsedWardNum : parsedWardNum}` : "General"),
      wardNumber: parsedWardNum,
      name: name || "Anonymous Citizen",
      phone: phone || "N/A",
      issueType: issueType || "General Issue",
      description: description || "",
      status: "OPEN",
      createdAt: new Date().toISOString(),
    };
    await adminDb.collection("grievances").doc(id).set(newGrievance);
    res.status(201).json(newGrievance);
  } catch (err) {
    console.error("[Server] Error registering grievance:", err);
    res.status(500).json({ error: "Failed to register grievance" });
  }
});

// PATCH /api/grievances/:id/status - Update grievance status in Firestore (Staff / Ward Exec / Admin only)
app.patch("/api/grievances/:id/status", verifyToken, requireWardExec, async (req, res) => {
  try {
    const { adminDb } = require("./firebaseAdmin");
    const { id } = req.params;
    const { status } = req.body;
    const docRef = adminDb.collection("grievances").doc(String(id));
    const snap = await docRef.get();
    if (!snap.exists) {
      return res.status(404).json({ error: "Grievance not found" });
    }
    const grv = snap.data();
    const updatedStatus = status ? String(status).toUpperCase() : grv.status;
    await docRef.set({ status: updatedStatus, updatedAt: new Date().toISOString() }, { merge: true });
    res.json({ message: "Grievance status updated", grievance: { ...grv, status: updatedStatus } });
  } catch (err) {
    console.error("[Server] Error updating grievance status:", err);
    res.status(500).json({ error: "Failed to update grievance status" });
  }
});

// Mount API routers
app.use("/api/admin", adminRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/executive", executiveRoutes);

// Root health check route for UptimeRobot / monitoring
app.get("/", (req, res) => {
  res.status(200).send("NagarYojana API is awake and running!");
});

// Health check endpoint
app.get("/health", (req, res) => {
  res.json({ status: "ok", service: "Nagarयोजना API (Biratnagar)" });
});

// 404 Catch-All Middleware
app.use((req, res) => {
  res.status(404).json({ error: `Route ${req.originalUrl} not found.` });
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error("Unhandled server error:", err);
  res.status(500).json({ error: "An unexpected server error occurred." });
});

app.listen(PORT, () => {
  console.log(`Nagarयोजना Backend API running on http://localhost:${PORT}`);
});