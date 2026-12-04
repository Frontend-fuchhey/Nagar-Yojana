const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const { Pool, types } = require("pg");

// BIGINT (int8) -> JS number. Project ids are Date.now() values, well within Number.MAX_SAFE_INTEGER.
types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
// DATE -> plain 'YYYY-MM-DD' string (avoid timezone shifts from JS Date conversion).
types.setTypeParser(1082, (v) => v);

if (!process.env.DATABASE_URL) {
  console.error("[db] DATABASE_URL is not set. Add your Neon connection string to backend/.env");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Neon requires TLS. When the URL carries sslmode (e.g. sslmode=verify-full) it decides;
  // otherwise use TLS with certificate verification.
  ssl:
    process.env.PGSSL === "disable"
      ? false
      : /[?&]sslmode=/.test(process.env.DATABASE_URL || "")
      ? undefined
      : { rejectUnauthorized: true },
  max: Number(process.env.PG_POOL_MAX) || 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

pool.on("error", (err) => {
  console.error("[db] Unexpected idle client error:", err.message);
});

const query = (text, params) => pool.query(text, params);

/** Run fn(client) inside BEGIN/COMMIT, rolling back on any error. */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, withTransaction };
