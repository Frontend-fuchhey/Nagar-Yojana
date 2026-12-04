-- Run this ONLY if you already created the tables from the original schema
-- (without password_hash). New databases get the column from schema.sql.
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
