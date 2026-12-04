/**
 * Row mappers: convert snake_case SQL rows into the camelCase objects the
 * frontend expects (wardNumber, fullName, mustChangePassword, ...).
 */

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

function userToApi(row) {
  if (!row) return null;
  return {
    uid: row.uid,
    email: row.email,
    fullName: row.full_name,
    displayName: row.display_name,
    companyName: row.company_name,
    phone: row.phone,
    role: row.role,
    designation: row.designation,
    wardNumber: row.ward_number,
    executiveId: row.executive_id,
    contractorId: row.contractor_id,
    servicePeriod: row.service_period,
    projectId: row.project_id !== null && row.project_id !== undefined ? String(row.project_id) : null,
    projectTitle: row.project_title,
    appointedBy: row.appointed_by,
    isActive: row.is_active,
    mustChangePassword: row.must_change_password,
    passwordUpdatedAt: iso(row.password_updated_at),
    lastPasswordResetAt: iso(row.last_password_reset_at),
    lastLoginAt: iso(row.last_login_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function projectToApi(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    location: row.location,
    description: row.description,
    budget: row.budget,
    progress: row.progress,
    sector: row.sector,
    ward: row.ward,
    wardNumber: row.ward_number,
    featured: row.featured,
    startDate: row.start_date,
    endDate: row.end_date,
    date: row.date,
    dateLabel: row.date_label,
    imageUrl: row.image_url,
    contractor: row.contractor,
    contractorId: row.contractor_id,
    contractorEmail: row.contractor_email,
    contractorPhone: row.contractor_phone,
    contractorRemarks: row.contractor_remarks,
    lastReportedBy: row.last_reported_by,
    lastProgressPhotoAt: iso(row.last_progress_photo_at),
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function grievanceToApi(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id !== null && row.project_id !== undefined ? String(row.project_id) : null,
    projectTitle: row.project_title,
    ward: row.ward,
    wardNumber: row.ward_number,
    name: row.name,
    phone: row.phone,
    issueType: row.issue_type,
    description: row.description,
    status: row.status,
    submittedBy: row.submitted_by,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/** Parse a project id from a route/body value; returns null when not a positive integer. */
function parseProjectId(value) {
  const s = String(value ?? "").trim();
  if (!/^\d{1,15}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

/** Ward number in 1..19 or null. */
function validWard(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 19 ? n : null;
}

module.exports = { userToApi, projectToApi, grievanceToApi, parseProjectId, validWard };
