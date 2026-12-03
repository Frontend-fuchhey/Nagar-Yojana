/**
 * Auth client for the NagarYojana API (bcrypt + JWT on the backend).
 *
 * The exported functions keep familiar names and
 * call shapes (signInWithEmailAndPassword, onAuthStateChanged,
 * user.getIdToken(), ...), so existing screens keep working unchanged.
 *
 * The session token lives in sessionStorage, matching the old
 * browserSessionPersistence behaviour (cleared when the tab/browser closes).
 */
import { API_BASE_URL } from './apiConfig';

const TOKEN_KEY = 'ny_auth_token';
const USER_KEY = 'ny_auth_user';

const listeners = new Set();

function decodeJwt(token) {
  try {
    const part = token.split('.')[1];
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

function readToken() {
  const token = sessionStorage.getItem(TOKEN_KEY);
  if (!token) return null;
  const claims = decodeJwt(token);
  if (!claims || (claims.exp && claims.exp * 1000 <= Date.now())) {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
    return null;
  }
  return token;
}

/** Signed-in user object. getIdToken() always returns the latest token. */
function buildUser(profile) {
  if (!profile) return null;
  return {
    uid: profile.uid,
    email: profile.email,
    displayName: profile.companyName || profile.fullName || profile.displayName || null,
    profile,
    async getIdToken() {
      const token = readToken();
      if (!token) throw authError('auth/id-token-expired', 'Session expired. Please sign in again.');
      return token;
    },
    async getIdTokenResult() {
      const token = await this.getIdToken();
      return { token, claims: decodeJwt(token) || {} };
    },
  };
}

function loadStoredUser() {
  if (!readToken()) return null;
  try {
    return buildUser(JSON.parse(sessionStorage.getItem(USER_KEY)));
  } catch {
    return null;
  }
}

export const auth = { currentUser: loadStoredUser() };

function setSession(token, profile, { notify = true } = {}) {
  if (token) {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(USER_KEY, JSON.stringify(profile));
    auth.currentUser = buildUser(profile);
  } else {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
    auth.currentUser = null;
  }
  if (notify) listeners.forEach((cb) => cb(auth.currentUser));
}

function authError(code, message, extra = {}) {
  const err = new Error(message || code);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

async function post(path, body, token) {
  const res = await fetch(`${API_BASE_URL}/api/auth/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

// Kept for call-site compatibility; persistence is always per browser session.
export const browserSessionPersistence = 'SESSION';
export async function setPersistence() {}

export async function signInWithEmailAndPassword(_auth, email, password) {
  let result;
  try {
    result = await post('login', { email, password });
  } catch {
    throw authError('auth/network-request-failed', 'Could not reach the server. Check your connection.');
  }
  const { ok, status, data } = result;
  if (!ok) {
    const lockStatus =
      data && typeof data.remainingAttempts === 'number'
        ? {
            locked: !!data.locked,
            lockedUntil: data.lockedUntil ?? null,
            failedAttempts: data.failedAttempts,
            remainingAttempts: data.remainingAttempts,
          }
        : null;
    const code = data.code || (status === 429 ? 'auth/too-many-requests' : 'auth/internal-error');
    throw authError(code, data.error, { lockStatus });
  }
  setSession(data.token, data.user);
  return { user: auth.currentUser };
}

export async function signOut() {
  setSession(null, null);
}

export function onAuthStateChanged(_auth, callback) {
  listeners.add(callback);
  // Report the restored session once, asynchronously.
  const timer = setTimeout(() => callback(auth.currentUser), 0);
  return () => {
    clearTimeout(timer);
    listeners.delete(callback);
  };
}

export async function sendPasswordResetEmail(_auth, email) {
  const { ok, data } = await post('request-password-reset', { email });
  if (!ok) throw authError('auth/internal-error', data.error || 'Failed to send reset email.');
}

export const EmailAuthProvider = {
  credential: (email, password) => ({ email, password }),
};

/** Confirms the current password and refreshes the session token (fresh auth_time). */
export async function reauthenticateWithCredential(user, credential) {
  const token = await user.getIdToken();
  const { ok, status, data } = await post('verify-password', { password: credential.password }, token);
  if (!ok) {
    if (status === 401 && data.code === 'auth/wrong-password') {
      throw authError('auth/wrong-password', data.error);
    }
    if (status === 429) throw authError('auth/too-many-requests', data.error);
    throw authError(data.code || 'auth/internal-error', data.error || 'Could not verify your password.');
  }
  setSession(data.token, data.user, { notify: false });
  return { user: auth.currentUser };
}

/** Completes a password reset from an emailed link. */
export async function confirmPasswordReset(token, newPassword) {
  const { ok, data } = await post('reset-password', { token, newPassword });
  if (!ok) throw authError('auth/invalid-action-code', data.error || 'Could not reset password.');
  return data;
}

/** Signed-in user's profile from the database (replaces reading users/{uid}). */
export async function fetchMyProfile(user) {
  const token = await user.getIdToken();
  const res = await fetch(`${API_BASE_URL}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Profile request failed (${res.status})`);
  const data = await res.json();
  return data.user || null;
}

/** Current maintenance state (replaces reading systemSettings/maintenance). */
export async function fetchSystemStatus() {
  const res = await fetch(`${API_BASE_URL}/api/auth/system-status?t=${Date.now()}`);
  if (!res.ok) throw new Error(`System status request failed (${res.status})`);
  return res.json();
}
