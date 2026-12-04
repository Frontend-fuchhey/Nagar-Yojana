#!/usr/bin/env node
/**
 * Creates all tables from backend/db/schema.sql on the database in DATABASE_URL.
 * Usage: npm run db:init   (run once on an empty database)
 */
const fs = require("fs");
const path = require("path");
const { pool } = require("../db");

(async () => {
  const sql = fs.readFileSync(path.join(__dirname, "..", "db", "schema.sql"), "utf8");
  await pool.query(sql);
  console.log("✅ Schema created.");
})()
  .catch((err) => {
    console.error("❌ Schema creation failed:", err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
