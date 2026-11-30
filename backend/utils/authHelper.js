const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const BCRYPT_ROUNDS = Number(process.env.BCRYPT_ROUNDS) || 12;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "12h";
const RESET_EXPIRES_IN = "1h";

let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET must be set (at least 32 characters) in production.");
  }
  JWT_SECRET = crypto.randomBytes(48).toString("hex");
  console.warn(
    "[auth] JWT_SECRET is missing or shorter than 32 chars. Using a random secret for this process; " +
      "all sessions will end when the server restarts. Set JWT_SECRET in backend/.env."
  );
}

const hashPassword = (plain) => bcrypt.hash(plain, BCRYPT_ROUNDS);

async function verifyPassword(plain, hash) {
  if (!hash || typeof plain !== "string") return false;
  return bcrypt.compare(plain, hash);
}

/** New user id. */
const newUid = () => crypto.randomUUID();

/**
 * Session token. Claims: uid, email, role, wardNumber, executiveId, contractorId, projectId.
 * issuedAtMs should come from the database clock (NOW()), the same clock that stamps
 * password_updated_at, so revocation never depends on app/DB clock skew.
 */
function signSessionToken(userRow, issuedAtMs = Date.now()) {
  const authTime = Math.floor(Date.now() / 1000);
  return jwt.sign(
    {
      uid: userRow.uid,
      email: userRow.email,
      role: userRow.role,
      wardNumber: userRow.ward_number ?? null,
      executiveId: userRow.executive_id ?? null,
      contractorId: userRow.contractor_id ?? null,
      projectId: userRow.project_id !== null && userRow.project_id !== undefined ? String(userRow.project_id) : null,
      auth_time: authTime,
      // Millisecond issue time, so a password change revokes every token issued before it.
      iat_ms: issuedAtMs,
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN, subject: userRow.uid }
  );
}

const verifySessionToken = (token) => jwt.verify(token, JWT_SECRET);

/**
 * Password-reset token. It is signed with JWT_SECRET + the user's current password hash,
 * so it stops working as soon as the password changes (single use) or after 1 hour.
 */
function signResetToken(userRow) {
  return jwt.sign({ uid: userRow.uid, purpose: "reset" }, JWT_SECRET + (userRow.password_hash || ""), {
    expiresIn: RESET_EXPIRES_IN,
  });
}

function decodeResetTokenUid(token) {
  const decoded = jwt.decode(token);
  return decoded && decoded.purpose === "reset" ? decoded.uid : null;
}

function verifyResetToken(token, userRow) {
  const payload = jwt.verify(token, JWT_SECRET + (userRow.password_hash || ""));
  if (payload.purpose !== "reset" || payload.uid !== userRow.uid) throw new Error("Invalid reset token");
  return payload;
}

/** Password strength rules: 6-128 chars, upper + lower case, number, symbol. */
function validateStrongPassword(rawPassword) {
  const cleanPassword = (typeof rawPassword === "string" ? rawPassword : "")
    .trim()
    .replace(/[​-‍﻿ ]/g, "");

  if (cleanPassword.length < 6 || cleanPassword.length > 128) {
    return { error: "New password must be between 6 and 128 characters." };
  }
  if (
    !/[A-Z]/.test(cleanPassword) ||
    !/[a-z]/.test(cleanPassword) ||
    !/\d/.test(cleanPassword) ||
    !/[^A-Za-z0-9\s]/.test(cleanPassword)
  ) {
    return { error: "New password must contain capital and small letters, a number, and a symbol." };
  }
  return { password: cleanPassword };
}

function normalizeEmail(raw) {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(email) || email.length > 254) return null;
  return email;
}

module.exports = {
  hashPassword,
  verifyPassword,
  newUid,
  signSessionToken,
  verifySessionToken,
  signResetToken,
  decodeResetTokenUid,
  verifyResetToken,
  validateStrongPassword,
  normalizeEmail,
};
