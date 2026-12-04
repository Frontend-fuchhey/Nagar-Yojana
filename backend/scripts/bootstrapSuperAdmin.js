#!/usr/bin/env node

/**
 * Bootstrap Super Admin CLI Script (PostgreSQL + bcrypt)
 *
 * Usage:
 *   node backend/scripts/bootstrapSuperAdmin.js <email> <password> [fullName]
 *
 * Example:
 *   node backend/scripts/bootstrapSuperAdmin.js superadmin@biratnagar.gov.np P@ssword123 "Biratnagar Chief Admin"
 */

const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const { pool, query } = require("../db");
const { hashPassword, newUid } = require("../utils/authHelper");

async function bootstrap() {
  const [email, password, fullNameArg] = process.argv.slice(2);
  const fullName = (fullNameArg || "Super Administrator").trim();

  if (!email || !password) {
    console.error("❌ Error: Missing required arguments.");
    console.log("\nUsage:");
    console.log("  node backend/scripts/bootstrapSuperAdmin.js <email> <password> [fullName]\n");
    process.exit(1);
  }
  if (password.length < 6) {
    console.error("❌ Error: Password must be at least 6 characters long.");
    process.exit(1);
  }

  const cleanEmail = email.trim().toLowerCase();
  console.log(`\n🚀 Initializing Super Admin bootstrap for: ${cleanEmail}`);

  const { rows } = await query(
    `INSERT INTO users (uid, email, password_hash, full_name, display_name, role, is_active,
                        must_change_password, password_updated_at)
     VALUES ($1, $2, $3, $4, $4, 'SUPER_ADMIN', TRUE, FALSE, NOW())
     ON CONFLICT ((LOWER(email))) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           full_name = EXCLUDED.full_name,
           display_name = EXCLUDED.display_name,
           role = 'SUPER_ADMIN',
           is_active = TRUE,
           must_change_password = FALSE,
           password_updated_at = NOW()
     RETURNING uid, (xmax = 0) AS inserted`,
    [newUid(), cleanEmail, await hashPassword(password), fullName]
  );
  await query("DELETE FROM login_lockouts WHERE email = $1", [cleanEmail]);

  console.log(rows[0].inserted ? "✅ Created new Super Admin." : "ℹ️ Existing user updated and promoted to Super Admin.");
  console.log("\n========================================================");
  console.log("🎉 Super Admin bootstrap completed successfully!");
  console.log(`   UID:      ${rows[0].uid}`);
  console.log(`   Email:    ${cleanEmail}`);
  console.log(`   Name:     ${fullName}`);
  console.log("   Role:     SUPER_ADMIN");
  console.log("========================================================\n");
}

bootstrap()
  .catch((err) => {
    console.error("❌ Fatal bootstrap error:", err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
