BEGIN;

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$ BEGIN NEW.updated_at = NOW(); RETURN NEW; END; $$ LANGUAGE plpgsql;

CREATE TABLE users (
  uid                     TEXT PRIMARY KEY,
  email                   TEXT NOT NULL,
  password_hash           TEXT,  -- bcrypt hash
  full_name               TEXT,
  display_name            TEXT,
  company_name            TEXT,
  phone                   TEXT,
  role                    TEXT NOT NULL DEFAULT 'WARD_EXEC'
                          CHECK (role IN ('SUPER_ADMIN','ADMIN','WARD_EXEC','STAFF','CONTRACTOR','USER')),
  designation             TEXT,
  ward_number             INTEGER
                          CHECK (ward_number IS NULL OR ward_number BETWEEN 1 AND 19),
  executive_id            TEXT UNIQUE,
  contractor_id           TEXT UNIQUE,
  service_period          TEXT,
  project_id              BIGINT,
  project_title           TEXT,
  appointed_by            TEXT,
  is_active               BOOLEAN NOT NULL DEFAULT TRUE,
  must_change_password    BOOLEAN NOT NULL DEFAULT FALSE,
  password_updated_at     TIMESTAMPTZ,
  last_password_reset_at  TIMESTAMPTZ,
  last_login_at           TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX users_email_lower_uq ON users (LOWER(email));
CREATE INDEX users_role_ward_idx ON users (role, ward_number);
CREATE INDEX users_project_id_idx ON users (project_id);

CREATE TRIGGER users_set_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE projects (
  id                      BIGINT PRIMARY KEY,
  title                   TEXT NOT NULL,
  status                  TEXT NOT NULL DEFAULT 'ACTIVE',
  location                TEXT,
  description             TEXT,
  budget                  TEXT NOT NULL,
  progress                INTEGER NOT NULL DEFAULT 0
                          CHECK (progress BETWEEN 0 AND 100),
  sector                  TEXT DEFAULT 'Roads & Drainage',
  ward                    TEXT,
  ward_number             INTEGER
                          CHECK (ward_number IS NULL OR ward_number BETWEEN 1 AND 19),
  featured                BOOLEAN NOT NULL DEFAULT FALSE,
  start_date              DATE,
  end_date                DATE,
  date                    TEXT DEFAULT 'TBD',
  date_label              TEXT DEFAULT 'Target Completion',
  image_url               TEXT,
  contractor              TEXT DEFAULT 'Pending Appointment',
  contractor_id           TEXT,
  contractor_email        TEXT,
  contractor_phone        TEXT,
  contractor_remarks      TEXT,
  last_reported_by        TEXT,
  last_progress_photo_at  TIMESTAMPTZ,
  created_by              TEXT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ,
  CONSTRAINT projects_dates_chk CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date),
  CONSTRAINT projects_image_len_chk CHECK (image_url IS NULL OR LENGTH(image_url) <= 750000)
);

CREATE INDEX projects_ward_number_idx ON projects (ward_number);
CREATE INDEX projects_ward_idx ON projects (ward);
CREATE INDEX projects_status_idx ON projects (status);
CREATE INDEX projects_sector_idx ON projects (LOWER(sector));
CREATE INDEX projects_contractor_id_idx ON projects (contractor_id);
CREATE INDEX projects_contractor_email_idx ON projects (LOWER(contractor_email));
CREATE INDEX projects_created_at_idx ON projects (created_at DESC);

CREATE TRIGGER projects_set_updated_at
  BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE users
  ADD CONSTRAINT users_project_fk
  FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE SET NULL;

ALTER TABLE projects
  ADD CONSTRAINT projects_contractor_fk
  FOREIGN KEY (contractor_id) REFERENCES users (uid) ON DELETE SET NULL;

CREATE TABLE grievances (
  id               TEXT PRIMARY KEY,
  project_id       BIGINT REFERENCES projects (id) ON DELETE SET NULL,
  project_title    TEXT DEFAULT 'Civic Project',
  ward             TEXT DEFAULT 'General',
  ward_number      INTEGER
                   CHECK (ward_number IS NULL OR ward_number BETWEEN 1 AND 19),
  name             TEXT DEFAULT 'Anonymous Citizen',
  phone            TEXT DEFAULT 'N/A',
  issue_type       TEXT DEFAULT 'General Issue',
  description      TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT 'OPEN',
  submitted_by     TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ
);

CREATE INDEX grievances_ward_number_idx ON grievances (ward_number);
CREATE INDEX grievances_ward_idx ON grievances (ward);
CREATE INDEX grievances_status_idx ON grievances (status);
CREATE INDEX grievances_project_id_idx ON grievances (project_id);
CREATE INDEX grievances_created_at_idx ON grievances (created_at DESC);

CREATE TRIGGER grievances_set_updated_at
  BEFORE UPDATE ON grievances
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE login_lockouts (
  email            TEXT PRIMARY KEY,
  failed_attempts  INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until     TIMESTAMPTZ,
  last_failed_at   TIMESTAMPTZ
);

CREATE INDEX login_lockouts_locked_until_idx ON login_lockouts (locked_until);

CREATE TABLE system_settings (
  id                TEXT PRIMARY KEY,
  system_active     BOOLEAN NOT NULL DEFAULT TRUE,
  maintenance_mode  BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by        TEXT,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER system_settings_set_updated_at
  BEFORE UPDATE ON system_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO system_settings (id, system_active, maintenance_mode, updated_by)
VALUES ('maintenance', TRUE, FALSE, 'SYSTEM');

CREATE TABLE audit_logs (
  id           BIGSERIAL PRIMARY KEY,
  action       TEXT NOT NULL,
  actor_uid    TEXT,
  actor_email  TEXT,
  target_type  TEXT,
  target_id    TEXT,
  details      JSONB,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX audit_logs_created_at_idx ON audit_logs (created_at DESC);
CREATE INDEX audit_logs_actor_uid_idx ON audit_logs (actor_uid);

COMMIT;
