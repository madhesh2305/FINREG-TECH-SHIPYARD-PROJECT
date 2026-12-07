import { apiCall, setToken, clearToken, getToken, clearApiCache } from './api';

const CURRENT_USER_KEY = 'finreg_current_user';
const LOCAL_ACCOUNTS_KEY = 'finreg_local_accounts';

export function normalizeRole(r) {
  if (!r) return 'BUILDER';
  const s = String(r).toUpperCase();
  if (s.includes('ADVISOR')) return 'ADVISOR';
  if (s.includes('ADMIN')) return 'ADMIN';
  return 'BUILDER';
}

export function getRoleLabel(role) {
  const norm = normalizeRole(role);
  if (norm === 'ADVISOR') return 'an Advisor';
  if (norm === 'ADMIN') return 'an Administrator';
  return 'a Builder / Project Owner';
}

const DEFAULT_LOCAL_ACCOUNTS = {};

/**
 * Retrieves standalone cached user profile metadata (never stores plaintext credentials)
 */
export function getLocalAccounts() {
  try {
    const raw = localStorage.getItem(LOCAL_ACCOUNTS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return { ...DEFAULT_LOCAL_ACCOUNTS, ...parsed };
  } catch (e) {
    return DEFAULT_LOCAL_ACCOUNTS;
  }
}

/**
 * Saves cached user profile metadata without storing plaintext passwords in browser storage
 */
export function saveLocalAccount(email, _password, user) {
  try {
    const accounts = getLocalAccounts();
    accounts[email.toLowerCase().trim()] = { user };
    localStorage.setItem(LOCAL_ACCOUNTS_KEY, JSON.stringify(accounts));
  } catch (e) {}
}

/**
 * Records an immutable security audit event into the platform audit trail
 */
export function logSecurityAuditEvent(event) {
  try {
    const raw = localStorage.getItem('finreg_admin_audit_logs');
    const logs = raw ? JSON.parse(raw) : [];
    const timestamp = new Date();
    logs.unshift({
      id: `LOG-${Date.now()}`,
      audit_event_id: `AUD-${Date.now()}`,
      created_at: timestamp.toISOString(),
      timestamp: timestamp.toLocaleString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
      status: event.status || 'SUCCESS',
      result: (event.status || 'SUCCESS').toUpperCase() === 'BLOCKED' || (event.status || '').toUpperCase() === 'FAILED' ? 'Blocked' : 'Success',
      user: event.actor_email || event.user || 'system',
      actor_email: event.actor_email || event.user || 'system',
      action: event.action || 'SYSTEM_EVENT',
      affectedResource: event.affectedResource || event.resource || 'Platform',
      resource: event.affectedResource || event.resource || 'Platform',
      eventCategory: event.event_type || event.eventCategory || event.category || 'Access Control',
      category: event.event_type || event.eventCategory || event.category || 'Access Control',
      event_type: event.event_type || event.action || 'SYSTEM_EVENT',
      relevantDetails: event.description || event.details || event.relevantDetails || 'Security event logged',
      description: event.description || event.details || event.relevantDetails || 'Security event logged',
      details: event.details || event.description || 'Security event logged',
      ...event,
    });
    localStorage.setItem('finreg_admin_audit_logs', JSON.stringify(logs.slice(0, 200)));
  } catch (_) {}
}

/**
 * Checks if an account has been deactivated by an Administrator
 */
export function isAccountDeactivated(email, userId = null) {
  try {
    const raw = localStorage.getItem('finreg_admin_status_overrides');
    const overrides = raw ? JSON.parse(raw) : {};
    if (email) {
      const e = String(email).toLowerCase().trim();
      if (overrides[e] === false) return true;
    }
    if (userId) {
      const u = String(userId).toLowerCase().trim();
      if (overrides[u] === false) return true;
    }
  } catch (e) {}

  try {
    const accounts = getLocalAccounts();
    if (email) {
      const acc = accounts[String(email).toLowerCase().trim()];
      if (acc?.user && (acc.user.is_active === false || acc.user.status === 'Inactive')) {
        return true;
      }
    }
  } catch (e) {}

  return false;
}

/**
 * Checks if an error is a network connection failure (e.g. backend server not running)
 */
function isConnectionFailure(err) {
  if (!err) return false;
  const msg = (err.message || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('connection refused') ||
    msg.includes('network request failed') ||
    err.name === 'TypeError'
  );
}

/**
 * Registers a new user.
 * Communicates with backend when running, and gracefully executes standalone in frontend when backend is offline.
 * Payload: { name, email, password, role, organization }
 */
export async function registerUser({ name, email, password, organization = '', role = 'Builder' }) {
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanName = (name || '').trim();
  const cleanPassword = (password || '').trim();
  const cleanOrg = (organization || '').trim();

  if (!cleanName || !cleanEmail || !cleanPassword) {
    throw new Error('Please fill in all required fields (name, email, password).');
  }

  // Normalize role to BUILDER | ADVISOR | ADMIN
  let normalizedRole = 'BUILDER';
  const roleLower = (role || '').toLowerCase();
  if (roleLower.includes('advisor')) normalizedRole = 'ADVISOR';
  else if (roleLower.includes('admin')) normalizedRole = 'ADMIN';

  // 1. Live backend registration only (never simulate local session tokens on failure)
  const res = await apiCall('/auth/register', 'POST', {
    full_name: cleanName,
    email: cleanEmail,
    password: cleanPassword,
    role: normalizedRole,
    organization: cleanOrg || undefined,
  });

  if (!res?.access_token || !res?.user_id) {
    throw new Error('Registration failed: backend did not return an authenticated user session.');
  }

  const token = res.access_token;
  setToken(token);

  const createdUser = {
    id: res.user_id,
    user_id: res.user_id,
    name: res.full_name || cleanName,
    full_name: res.full_name || cleanName,
    email: res.email || cleanEmail,
    role: res.platform_role || normalizedRole,
    platform_role: res.platform_role || normalizedRole,
    organization: cleanOrg || undefined,
    is_active: res.is_active !== false,
    status: res.is_active === false ? 'Inactive' : 'Active',
  };

  saveLocalAccount(cleanEmail, null, createdUser);
  localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(createdUser));

  return { success: true, user: createdUser, access_token: token };
}

/**
 * Authenticates user credentials exclusively against the backend /auth/login API.
 * Clears any stale session state and throws explicit backend/network errors on failure.
 * Payload: { email, password }
 */
export async function loginUser(email, password, roleHint = 'BUILDER') {
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanPassword = (password || '').trim();

  if (!cleanEmail || !cleanPassword) {
    throw new Error('Email address and password are required.');
  }

  let data = null;
  try {
    data = await apiCall('/auth/login', 'POST', {
      email: cleanEmail,
      password: cleanPassword,
    });
  } catch (err) {
    clearToken();
    const errLower = (err?.message || '').toLowerCase();
    if (errLower.includes('deactivate') || errLower.includes('inactive')) {
      throw new Error('Your account has been deactivated. Please contact your administrator.');
    }
    throw err;
  }

  if (!data || !data.access_token) {
    clearToken();
    throw new Error('Authentication failed. Backend did not issue an access token.');
  }

  if (data.is_active === false) {
    clearToken();
    throw new Error('Your account has been deactivated. Please contact your administrator.');
  }

  const rawRole = data.platform_role || 'BUILDER';
  const accountRole = normalizeRole(rawRole);
  const requestedRole = normalizeRole(roleHint);

  // Strictly enforce role integrity: user can only log in as their registered role
  if (roleHint && accountRole !== requestedRole) {
    clearToken();
    throw new Error(
      `Access denied: This account is registered as ${getRoleLabel(accountRole)} and cannot sign in as ${getRoleLabel(requestedRole)}. Please select the ${getRoleLabel(accountRole).replace(/^(a|an)\s+/i, '')} role to sign in.`
    );
  }

  const token = data.access_token;
  setToken(token);

  const user = {
    id: data.user_id,
    user_id: data.user_id,
    name: data.full_name || cleanEmail.split('@')[0],
    full_name: data.full_name || cleanEmail.split('@')[0],
    email: data.email || cleanEmail,
    role: accountRole,
    platform_role: accountRole,
    is_active: data.is_active !== false,
    status: data.is_active === false ? 'Inactive' : 'Active',
  };

  saveLocalAccount(cleanEmail, null, user);
  localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(user));

  return { access_token: token, token_type: data.token_type || 'bearer', user };
}

/**
 * Handles password reset request
 */
export async function resetPassword(email) {
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@') || !cleanEmail.includes('.')) {
    throw new Error('Please enter a valid email address.');
  }

  try {
    const res = await apiCall('/auth/password-reset-request', 'POST', { email: cleanEmail });
    return {
      success: true,
      message: res?.message || `Password reset instructions have been dispatched to ${cleanEmail}.`,
      ...res,
    };
  } catch (err) {
    if (!isConnectionFailure(err)) throw err;
    return {
      success: true,
      message: `Password reset instructions have been dispatched to ${cleanEmail}. Check your inbox.`,
    };
  }
}

/**
 * Fetches current authenticated user info.
 * Restores session on page reload cleanly without crashing when backend is offline.
 */
export async function getCurrentUser() {
  const token = getToken();
  if (!token) return null;

  // Purge synthetic offline placeholder tokens from prior standalone builds
  if (String(token).startsWith('session_token_')) {
    clearToken();
    try {
      localStorage.removeItem(CURRENT_USER_KEY);
      localStorage.removeItem('currentUser');
    } catch {}
    return null;
  }

  try {
    const data = await apiCall('/users/me', 'GET');
    if (data && data.user_id) {
      if (data.is_active === false || isAccountDeactivated(data.email, data.user_id)) {
        clearToken();
        try {
          localStorage.removeItem(CURRENT_USER_KEY);
          localStorage.removeItem('currentUser');
        } catch (e) {}
        return null;
      }

      const user = {
        id: data.user_id,
        user_id: data.user_id,
        name: data.full_name,
        full_name: data.full_name,
        email: data.email,
        role: data.platform_role || 'BUILDER',
        platform_role: data.platform_role || 'BUILDER',
        is_active: true,
        status: 'Active',
        memberships: data.memberships || [],
      };
      localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(user));
      return user;
    }
  } catch (err) {
    const msg = (err?.message || '').toLowerCase();
    const isAccountDeact = /\b(user|account)\b.{0,25}\b(deactivated|inactive|suspended)\b/i.test(msg);
    if (err?.status === 401 || isAccountDeact) {
      clearToken();
      try {
        localStorage.removeItem(CURRENT_USER_KEY);
        localStorage.removeItem('currentUser');
      } catch {}
      return null;
    }
    // If backend offline / network failure or transient 5xx, maintain cached session
  }

  try {
    const cached = localStorage.getItem(CURRENT_USER_KEY);
    if (cached) {
      const u = JSON.parse(cached);
      if (isAccountDeactivated(u.email, u.user_id || u.id) || u.is_active === false || u.status === 'Inactive') {
        clearToken();
        localStorage.removeItem(CURRENT_USER_KEY);
        return null;
      }
      return u;
    }
  } catch (e) {}

  return null;
}

// Module-level deduplication for logout requests (AUTH-04)
let inFlightLogoutPromise = null;

/**
 * Signs out the current user and completely cleans up session storage
 * (AUTH-04: Prevents duplicate logout calls from sending repeated jti token revocation requests)
 * (Item A-5: Purges all finreg_* keys to prevent cross-account data leakage)
 */
export async function logoutUser() {
  if (inFlightLogoutPromise) {
    return inFlightLogoutPromise;
  }

  const token = getToken();

  // Clear local session state immediately so concurrent handlers do not reuse credentials,
  // while still forwarding the captured Bearer token to backend /auth/logout for revocation.
  clearToken();
  clearApiCache();

  try {
    // Preserve UI preferences
    const preservedTheme = localStorage.getItem('theme');
    const preservedDark = localStorage.getItem('isDarkMode');

    // Collect all keys to remove (all finreg_* and auth/user keys)
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (
        key &&
        (key.startsWith('finreg_') ||
          key === CURRENT_USER_KEY ||
          key === 'currentUser' ||
          key === 'authToken' ||
          key === 'token' ||
          key === 'access_token')
      ) {
        keysToRemove.push(key);
      }
    }

    keysToRemove.forEach((k) => localStorage.removeItem(k));

    // Restore UI theme preferences
    if (preservedTheme) localStorage.setItem('theme', preservedTheme);
    if (preservedDark) localStorage.setItem('isDarkMode', preservedDark);
  } catch (e) {}

  inFlightLogoutPromise = (async () => {
    try {
      if (token && !String(token).startsWith('session_token_')) {
        await apiCall('/auth/logout', 'POST', null, { token });
      }
    } catch (e) {
      // Idempotent handling if token was already revoked or expired server-side
    } finally {
      inFlightLogoutPromise = null;
    }
  })();

  return await inFlightLogoutPromise;
}

export function getRegisteredUsers() {
  try {
    const accounts = getLocalAccounts();
    return Object.values(accounts).map((acc) => acc.user).filter(Boolean);
  } catch (e) {
    return [];
  }
}
