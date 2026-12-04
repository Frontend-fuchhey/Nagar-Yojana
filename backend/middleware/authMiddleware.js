const { query } = require("../db");
const { verifySessionToken } = require("../utils/authHelper");

/**
 * Verifies the JWT from the Authorization header, then reloads the user from
 * PostgreSQL so role, ward and active status are always current (a deleted or
 * deactivated account loses access immediately).
 * Attaches req.user = { uid, email, role, wardNumber, executiveId, contractorId, projectId, displayName, auth_time }.
 */
async function verifyToken(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      error: "Unauthorized: Missing or malformed Authorization header. Expected format: 'Bearer <token>'.",
    });
  }

  const token = authHeader.split(" ")[1];
  if (!token) {
    return res.status(401).json({ error: "Unauthorized: Token missing from Authorization header." });
  }

  let payload;
  try {
    payload = verifySessionToken(token);
  } catch (error) {
    return res.status(401).json({
      error: "Unauthorized: Invalid or expired token.",
      details: error.name === "TokenExpiredError" ? "auth/id-token-expired" : "auth/invalid-token",
    });
  }

  try {
    const { rows } = await query("SELECT * FROM users WHERE uid = $1", [payload.uid]);
    const user = rows[0];
    if (!user || user.is_active === false) {
      return res.status(401).json({
        error: "Unauthorized: Account no longer exists or has been deactivated.",
        details: "auth/user-disabled",
      });
    }

    // Tokens issued before the latest password change/reset are revoked.
    const changedAt = Math.max(
      user.password_updated_at ? user.password_updated_at.getTime() : 0,
      user.last_password_reset_at ? user.last_password_reset_at.getTime() : 0
    );
    const issuedAtMs = Number(payload.iat_ms) || payload.iat * 1000;
    if (changedAt && issuedAtMs < changedAt) {
      return res.status(401).json({
        error: "Unauthorized: Session expired after a password change. Please sign in again.",
        details: "auth/id-token-revoked",
      });
    }

    req.user = {
      uid: user.uid,
      email: user.email,
      role: user.role,
      wardNumber: user.ward_number,
      executiveId: user.executive_id,
      contractorId: user.contractor_id,
      projectId: user.project_id !== null ? String(user.project_id) : null,
      displayName: user.company_name || user.full_name || user.display_name || null,
      auth_time: payload.auth_time || payload.iat,
    };
    next();
  } catch (error) {
    console.error("[AuthMiddleware] verifyToken DB error:", error.message);
    return res.status(500).json({ error: "Could not verify session." });
  }
}

function requireRoles(allowedRoles, message) {
  return (req, res, next) => {
    if (req.user && allowedRoles.includes(req.user.role)) return next();
    return res.status(403).json({ error: message });
  };
}

/** SUPER_ADMIN only. */
const requireSuperAdmin = requireRoles(
  ["SUPER_ADMIN"],
  "Forbidden: Super Admin privileges required to access this resource."
);

/** WARD_EXEC, STAFF, ADMIN or SUPER_ADMIN. */
const requireWardExec = requireRoles(
  ["SUPER_ADMIN", "ADMIN", "WARD_EXEC", "STAFF"],
  "Forbidden: Ward Executive, Staff, or Super Admin access required."
);

/** CONTRACTOR or SUPER_ADMIN. */
const requireContractor = requireRoles(
  ["SUPER_ADMIN", "CONTRACTOR"],
  "Forbidden: Contractor credentials required to access this resource."
);

/** WARD_EXEC, STAFF, ADMIN, CONTRACTOR or SUPER_ADMIN. */
const requireWardExecOrContractor = requireRoles(
  ["SUPER_ADMIN", "ADMIN", "WARD_EXEC", "STAFF", "CONTRACTOR"],
  "Forbidden: Authorized Executive or Contractor credentials required."
);

module.exports = {
  verifyToken,
  requireSuperAdmin,
  requireWardExec,
  requireContractor,
  requireWardExecOrContractor,
  requireStaffOrAdmin: requireWardExec,
};
