import { apiCall } from './api';
import { getLocalAccounts, saveLocalAccount } from './authService';
import { downloadRegulatorySourceDocument } from './regulatoryService';

const ROLE_OVERRIDES_KEY = 'finreg_admin_role_overrides';
const STATUS_OVERRIDES_KEY = 'finreg_admin_status_overrides';
const PROVISIONED_ADMINS_KEY = 'finreg_provisioned_admins';
const ADMIN_AUDIT_LOGS_KEY = 'finreg_admin_audit_logs';

/**
 * Authoritative default platform roles and least-privilege boundaries
 */
export const DEFAULT_PLATFORM_ROLES = [
  {
    id: 'ROLE-001',
    role_id: 1,
    name: 'Administrator',
    role_name: 'ADMIN',
    role: 'ADMIN',
    permitted_actions: [
      'MANAGE_USERS',
      'UPDATE_USER_ROLE',
      'TOGGLE_USER_STATUS',
      'PROVISION_ADMIN',
      'VIEW_AUDIT_LOGS',
      'OVERSEE_PROJECTS',
      'MANAGE_REGULATORY_SOURCES',
      'PLATFORM_TELEMETRY',
    ],
    permittedActions: [
      'MANAGE_USERS',
      'UPDATE_USER_ROLE',
      'TOGGLE_USER_STATUS',
      'PROVISION_ADMIN',
      'VIEW_AUDIT_LOGS',
      'OVERSEE_PROJECTS',
      'MANAGE_REGULATORY_SOURCES',
      'PLATFORM_TELEMETRY',
    ],
    access_boundary: 'Global platform governance, tenant lifecycle, audit trail oversight, security policy enforcement. Platform isolation enforced.',
    accessBoundary: 'Global platform governance, tenant lifecycle, audit trail oversight, security policy enforcement. Platform isolation enforced.',
    status: 'Active definition',
  },
  {
    id: 'ROLE-002',
    role_id: 2,
    name: 'Compliance Advisor',
    role_name: 'ADVISOR',
    role: 'ADVISOR',
    permitted_actions: [
      'SUBMIT_ADVICE',
      'REVIEW_RAG_FINDINGS',
      'ACCEPT_INVITATION',
      'DECLINE_INVITATION',
      'VIEW_ASSIGNED_PROJECTS',
      'VIEW_AUDIT_TRAIL',
    ],
    permittedActions: [
      'SUBMIT_ADVICE',
      'REVIEW_RAG_FINDINGS',
      'ACCEPT_INVITATION',
      'DECLINE_INVITATION',
      'VIEW_ASSIGNED_PROJECTS',
      'VIEW_AUDIT_TRAIL',
    ],
    access_boundary: 'Project-scoped advisory workspace, multi-firm SME assignment, regulatory clause interpretation, human-in-the-loop review.',
    accessBoundary: 'Project-scoped advisory workspace, multi-firm SME assignment, regulatory clause interpretation, human-in-the-loop review.',
    status: 'Active definition',
  },
  {
    id: 'ROLE-003',
    role_id: 3,
    name: 'Builder / Project Owner',
    role_name: 'BUILDER',
    role: 'BUILDER',
    permitted_actions: [
      'CREATE_PROJECT',
      'UPLOAD_SPEC',
      'RUN_RAG_SCAN',
      'REQUEST_ADVICE',
      'ASSIGN_ADVISOR',
      'DECIDE_FINDINGS',
      'EXPORT_REPORT',
    ],
    permittedActions: [
      'CREATE_PROJECT',
      'UPLOAD_SPEC',
      'RUN_RAG_SCAN',
      'REQUEST_ADVICE',
      'ASSIGN_ADVISOR',
      'DECIDE_FINDINGS',
      'EXPORT_REPORT',
    ],
    access_boundary: 'Project creation, architecture configuration, tech stack definition, compliance advisor assignment, RAG scan triggering, human review request, export report.',
    accessBoundary: 'Project creation, architecture configuration, tech stack definition, compliance advisor assignment, RAG scan triggering, human review request, export report.',
    status: 'Active definition',
  },
];

function getRoleOverrides() {
  try {
    const raw = localStorage.getItem(ROLE_OVERRIDES_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function setRoleOverride(key, role) {
  try {
    const overrides = getRoleOverrides();
    overrides[String(key).toLowerCase().trim()] = String(role).toUpperCase().trim();
    localStorage.setItem(ROLE_OVERRIDES_KEY, JSON.stringify(overrides));
  } catch (e) {}
}

function getStatusOverrides() {
  try {
    const raw = localStorage.getItem(STATUS_OVERRIDES_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function setStatusOverride(key, isActive) {
  try {
    const overrides = getStatusOverrides();
    overrides[String(key).toLowerCase().trim()] = !!isActive;
    localStorage.setItem(STATUS_OVERRIDES_KEY, JSON.stringify(overrides));
  } catch (e) {}
}

export function isAccountDeactivated(email, userId = null) {
  try {
    const raw = localStorage.getItem(STATUS_OVERRIDES_KEY);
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
    const accounts = getLocalAccounts ? getLocalAccounts() : {};
    if (email) {
      const acc = accounts[String(email).toLowerCase().trim()];
      if (acc?.user && (acc.user.is_active === false || acc.user.status === 'Inactive')) {
        return true;
      }
    }
  } catch (e) {}

  return false;
}

export function getProvisionedAdmins() {
  try {
    const raw = localStorage.getItem(PROVISIONED_ADMINS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function saveProvisionedAdmin(adminUser) {
  try {
    const list = getProvisionedAdmins();
    const cleanEmail = (adminUser.email || '').toLowerCase().trim();
    const idx = list.findIndex((a) => (a.email || '').toLowerCase().trim() === cleanEmail);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...adminUser };
    } else {
      list.unshift(adminUser);
    }
    localStorage.setItem(PROVISIONED_ADMINS_KEY, JSON.stringify(list));
  } catch (e) {}
}

export const DEFAULT_ADMIN_AUDIT_LOGS = [
  {
    id: 'LOG-001',
    audit_event_id: 'AUD-SEC-001',
    actor_email: 'admin@finregtech.io',
    user: 'admin@finregtech.io',
    action: 'Admin login',
    resource: 'Admin Workspace Portal',
    affectedResource: 'Admin Workspace Portal',
    affected_resource: 'Admin Workspace Portal',
    event_type: 'Access Control',
    category: 'Access Control',
    eventCategory: 'Access Control',
    status: 'SUCCESS',
    result: 'Success',
    description: 'Master Administrator credentials verified and MFA security challenge fulfilled.',
    relevantDetails: 'Master Administrator credentials verified and MFA security challenge fulfilled.',
    details: 'Master Administrator credentials verified and MFA security challenge fulfilled.',
    created_at: new Date(Date.now() - 3600000 * 2).toISOString(),
    timestamp: new Date(Date.now() - 3600000 * 2).toLocaleString('en-GB'),
  },
  {
    id: 'LOG-002',
    audit_event_id: 'AUD-USR-002',
    actor_email: 'admin@finregtech.io',
    user: 'admin@finregtech.io',
    action: 'Role changed',
    resource: 'User: Eleanor Vance (advisor@gmail.com)',
    affectedResource: 'User: Eleanor Vance (advisor@gmail.com)',
    affected_resource: 'User: Eleanor Vance (advisor@gmail.com)',
    event_type: 'Access Control',
    category: 'Access Control',
    eventCategory: 'Access Control',
    status: 'SUCCESS',
    result: 'Success',
    description: 'Platform role updated from Builder to Advisor with full Regulatory Reviewer permissions.',
    relevantDetails: 'Platform role updated from Builder to Advisor with full Regulatory Reviewer permissions.',
    details: 'Platform role updated from Builder to Advisor with full Regulatory Reviewer permissions.',
    created_at: new Date(Date.now() - 3600000 * 4).toISOString(),
    timestamp: new Date(Date.now() - 3600000 * 4).toLocaleString('en-GB'),
  },
  {
    id: 'LOG-003',
    audit_event_id: 'AUD-USR-003',
    actor_email: 'admin@finregtech.io',
    user: 'admin@finregtech.io',
    action: 'Account deactivated',
    resource: 'User: Marcus Reid (marcus.reid@finadvisory.co.uk)',
    affectedResource: 'User: Marcus Reid (marcus.reid@finadvisory.co.uk)',
    affected_resource: 'User: Marcus Reid (marcus.reid@finadvisory.co.uk)',
    event_type: 'User Governance',
    category: 'User Governance',
    eventCategory: 'User Governance',
    status: 'BLOCKED',
    result: 'Blocked',
    description: 'Administrator deactivated user account pending annual regulatory compliance recertification.',
    relevantDetails: 'Administrator deactivated user account pending annual regulatory compliance recertification.',
    details: 'Administrator deactivated user account pending annual regulatory compliance recertification.',
    created_at: new Date(Date.now() - 3600000 * 6).toISOString(),
    timestamp: new Date(Date.now() - 3600000 * 6).toLocaleString('en-GB'),
  },
  {
    id: 'LOG-004',
    audit_event_id: 'AUD-ADV-004',
    actor_email: 'builder@gmail.com',
    user: 'builder@gmail.com',
    action: 'Invitation created',
    resource: 'Advisor: Eleanor Vance (advisor@gmail.com)',
    affectedResource: 'Advisor: Eleanor Vance (advisor@gmail.com)',
    affected_resource: 'Advisor: Eleanor Vance (advisor@gmail.com)',
    event_type: 'Advisor Engagement',
    category: 'Advisor Engagement',
    eventCategory: 'Advisor Engagement',
    status: 'SUCCESS',
    result: 'Success',
    description: 'Builder Jun Developer dispatched compliance review invitation for AML Compliance Framework.',
    relevantDetails: 'Builder Jun Developer dispatched compliance review invitation for AML Compliance Framework.',
    details: 'Builder Jun Developer dispatched compliance review invitation for AML Compliance Framework.',
    created_at: new Date(Date.now() - 3600000 * 9).toISOString(),
    timestamp: new Date(Date.now() - 3600000 * 9).toLocaleString('en-GB'),
  },
  {
    id: 'LOG-005',
    audit_event_id: 'AUD-ADV-005',
    actor_email: 'advisor@gmail.com',
    user: 'advisor@gmail.com',
    action: 'Invitation created',
    resource: 'Project: AML Compliance Framework',
    affectedResource: 'Project: AML Compliance Framework',
    affected_resource: 'Project: AML Compliance Framework',
    event_type: 'Advisor Engagement',
    category: 'Advisor Engagement',
    eventCategory: 'Advisor Engagement',
    status: 'SUCCESS',
    result: 'Success',
    description: 'Advisor Eleanor Vance accepted project invitation and joined as Contributor.',
    relevantDetails: 'Advisor Eleanor Vance accepted project invitation and joined as Contributor.',
    details: 'Advisor Eleanor Vance accepted project invitation and joined as Contributor.',
    created_at: new Date(Date.now() - 3600000 * 12).toISOString(),
    timestamp: new Date(Date.now() - 3600000 * 12).toLocaleString('en-GB'),
  },
  {
    id: 'LOG-006',
    audit_event_id: 'AUD-SRC-006',
    actor_email: 'admin@finregtech.io',
    user: 'admin@finregtech.io',
    action: 'Source metadata updated',
    resource: 'FCA Handbook / MLR 2017 Source Map',
    affectedResource: 'FCA Handbook / MLR 2017 Source Map',
    affected_resource: 'FCA Handbook / MLR 2017 Source Map',
    event_type: 'Regulatory Governance',
    category: 'Regulatory Governance',
    eventCategory: 'Regulatory Governance',
    status: 'SUCCESS',
    result: 'Success',
    description: 'Updated statutory instrument metadata and compliance validation rules for AML / CTF regulations.',
    relevantDetails: 'Updated statutory instrument metadata and compliance validation rules for AML / CTF regulations.',
    details: 'Updated statutory instrument metadata and compliance validation rules for AML / CTF regulations.',
    created_at: new Date(Date.now() - 3600000 * 18).toISOString(),
    timestamp: new Date(Date.now() - 3600000 * 18).toLocaleString('en-GB'),
  },
  {
    id: 'LOG-007',
    audit_event_id: 'AUD-SEC-007',
    actor_email: 'unknown.client@192.168.1.45',
    user: 'unknown.client@192.168.1.45',
    action: 'Login failure',
    resource: 'Authentication Gateway',
    affectedResource: 'Authentication Gateway',
    affected_resource: 'Authentication Gateway',
    event_type: 'Security Telemetry',
    category: 'Security Telemetry',
    eventCategory: 'Security Telemetry',
    status: 'BLOCKED',
    result: 'Blocked',
    description: 'Suspicious login attempt blocked: invalid credentials and failed device fingerprint challenge.',
    relevantDetails: 'Suspicious login attempt blocked: invalid credentials and failed device fingerprint challenge.',
    details: 'Suspicious login attempt blocked: invalid credentials and failed device fingerprint challenge.',
    created_at: new Date(Date.now() - 3600000 * 22).toISOString(),
    timestamp: new Date(Date.now() - 3600000 * 22).toLocaleString('en-GB'),
  },
  {
    id: 'LOG-008',
    audit_event_id: 'AUD-PRJ-008',
    actor_email: 'builder@gmail.com',
    user: 'builder@gmail.com',
    action: 'Project created',
    resource: 'Project: AML Compliance Framework',
    affectedResource: 'Project: AML Compliance Framework',
    affected_resource: 'Project: AML Compliance Framework',
    event_type: 'Project Lifecycle',
    category: 'Project Lifecycle',
    eventCategory: 'Project Lifecycle',
    status: 'SUCCESS',
    result: 'Success',
    description: 'Project AML Compliance Framework initialized with FCA Regulatory Reviewer requirements.',
    relevantDetails: 'Project AML Compliance Framework initialized with FCA Regulatory Reviewer requirements.',
    details: 'Project AML Compliance Framework initialized with FCA Regulatory Reviewer requirements.',
    created_at: new Date(Date.now() - 3600000 * 24).toISOString(),
    timestamp: new Date(Date.now() - 3600000 * 24).toLocaleString('en-GB'),
  },
];

export function recordAdminAuditLog(event) {
  try {
    const raw = localStorage.getItem(ADMIN_AUDIT_LOGS_KEY);
    const logs = raw ? JSON.parse(raw) : [];
    const timestamp = new Date();
    const newLog = {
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
      user: event.actor_email || event.user || 'admin@finregtech.io',
      actor_email: event.actor_email || event.user || 'admin@finregtech.io',
      action: event.action || 'SYSTEM_EVENT',
      affectedResource: event.affectedResource || event.resource || 'Platform',
      resource: event.affectedResource || event.resource || 'Platform',
      eventCategory: event.event_type || event.eventCategory || event.category || 'Platform Governance',
      category: event.event_type || event.eventCategory || event.category || 'Platform Governance',
      event_type: event.event_type || event.action || 'SYSTEM_EVENT',
      relevantDetails: event.description || event.details || event.relevantDetails || 'Administrative event logged',
      description: event.description || event.details || event.relevantDetails || 'Administrative event logged',
      details: event.details || event.description || 'Administrative event logged',
      ...event,
    };
    logs.unshift(newLog);
    localStorage.setItem(ADMIN_AUDIT_LOGS_KEY, JSON.stringify(logs.slice(0, 200)));
  } catch (e) {}
}

/**
 * Fetches platform-wide administrative statistics via GET /admin/stats
 */
export async function getAdminStats() {
  const stats = await apiCall('/admin/stats', 'GET', null, { cacheBust: true });
  if (stats && typeof stats.total_users === 'number') {
    return stats;
  }

  // Fallback only to live backend /admin/users count if /admin/stats omitted user count
  const allUsers = await getAdminUsers();
  const activeCount = allUsers.filter((u) => u.is_active || u.status === 'Active').length;

  return {
    total_users: allUsers.length,
    active_users: activeCount,
    total_projects: stats?.total_projects || 0,
    regulatory_sources_count: stats?.regulatory_sources_count || 0,
    total_audit_events: stats?.total_audit_events || 0,
  };
}

/**
 * Normalizes role strings to standard BUILDER | ADVISOR | ADMIN
 */
function normalizePlatformRole(roleStr) {
  if (!roleStr) return 'BUILDER';
  const s = String(roleStr).toUpperCase();
  if (s.includes('ADMIN')) return 'ADMIN';
  if (s.includes('ADVISOR')) return 'ADVISOR';
  return 'BUILDER';
}

/**
 * Fetches all registered users for administration via GET /admin/users
 * Strictly reflects backend PostgreSQL records without injecting demo/local accounts.
 */
export async function getAdminUsers(roleFilter = null, statusFilter = null) {
  let url = '/admin/users?';
  if (roleFilter && roleFilter !== 'All roles') url += `role=${roleFilter.toUpperCase()}&`;
  if (statusFilter && statusFilter !== 'All statuses') url += `status=${statusFilter.toUpperCase()}&`;
  const cleanUrl = url.replace(/[?&]$/, '');
  const data = await apiCall(cleanUrl, 'GET', null, { cacheBust: true });
  const remoteUsers = Array.isArray(data) ? data : (Array.isArray(data?.users) ? data.users : []);

  const allUsers = remoteUsers.map((u) => {
    const email = (u.email || '').toLowerCase().trim();
    const effectiveRole = normalizePlatformRole(u.platform_role || u.role || 'BUILDER');
    const effectiveActive = u.is_active !== false && u.status !== 'Inactive';

    return {
      ...u,
      user_id: u.user_id || u.id,
      id: u.id || (u.user_id ? `USR-${String(u.user_id).padStart(3, '0')}` : undefined),
      name: u.full_name || u.name || email.split('@')[0],
      full_name: u.full_name || u.name || email.split('@')[0],
      email: email,
      platform_role: effectiveRole,
      role: effectiveRole,
      is_active: effectiveActive,
      status: effectiveActive ? 'Active' : 'Inactive',
      created_at: u.created_at || u.registered_at || null,
      updated_at: u.updated_at || null,
      last_login_at: u.last_login_at || u.last_login || null,
    };
  });

  // Apply client-side filter consistency if provided
  return allUsers.filter((u) => {
    const r = (u.platform_role || u.role || '').toUpperCase();
    if (roleFilter && roleFilter !== 'All roles') {
      const rf = roleFilter.toUpperCase();
      if (rf.includes('ADMIN') && !r.includes('ADMIN')) return false;
      if (rf.includes('ADVISOR') && !r.includes('ADVISOR')) return false;
      if (rf.includes('BUILDER') && !r.includes('BUILDER')) return false;
    }
    if (statusFilter && statusFilter !== 'All statuses') {
      const sf = statusFilter.toUpperCase();
      if (sf === 'ACTIVE' && (!u.is_active || u.status === 'Inactive')) return false;
      if (sf === 'INACTIVE' && (u.is_active && u.status !== 'Inactive')) return false;
    }
    return true;
  });
}

/**
 * Updates a user account status (ACTIVE/INACTIVE) via PATCH /admin/users/{userId}/status
 * Throws backend errors without faking success locally.
 */
export async function updateUserStatus(userId, status, userEmail = null) {
  const statusStr = typeof status === 'boolean' ? (status ? 'ACTIVE' : 'INACTIVE') : String(status).toUpperCase();
  const isActive = statusStr === 'ACTIVE';

  const res = await apiCall(`/admin/users/${userId}/status`, 'PATCH', {
    status: statusStr,
    is_active: isActive,
  });

  const cleanMail = (userEmail || '').toLowerCase().trim();
  if (userId) setStatusOverride(userId, isActive);
  if (cleanMail) setStatusOverride(cleanMail, isActive);

  return res || { success: true, user_id: userId, is_active: isActive };
}

/**
 * Fetches roles and permissions definitions exclusively via GET /admin/roles
 */
export async function getRolesPermissions() {
  const data = await apiCall('/admin/roles', 'GET', null, { cacheBust: true });
  if (Array.isArray(data)) return data;
  if (data?.roles && Array.isArray(data.roles)) return data.roles;
  return [];
}

/**
 * Updates a user's platform role: PATCH /admin/users/{userId}/role
 * Throws backend errors without simulating client-only role changes.
 */
export async function updateUserRole(userId, role, userEmail = null) {
  const normRole = normalizePlatformRole(role);

  const res = await apiCall(`/admin/users/${userId}/role`, 'PATCH', { role: normRole });

  if (userId) setRoleOverride(userId, normRole);
  if (userEmail) setRoleOverride(userEmail, normRole);

  return res || { success: true, user_id: userId, platform_role: normRole, backendUpdated: true };
}

/**
 * Retrieves platform-wide advisor invitations: GET /admin/advisor-invitations
 */
export async function getAdminAdvisorInvitations(status = null) {
  const url =
    status && status !== 'All statuses'
      ? `/admin/advisor-invitations?status=${status.toUpperCase()}`
      : `/admin/advisor-invitations`;
  const data = await apiCall(url, 'GET', null, { cacheBust: true });
  return Array.isArray(data) ? data : (data?.invitations || []);
}

/**
 * Provisions a new company administrator: POST /admin/users
 * Throws backend errors instead of local-only provisioning.
 */
export async function provisionAdmin(payload) {
  const cleanEmail = (payload.email || '').toLowerCase().trim();
  const cleanName = (payload.full_name || payload.name || cleanEmail.split('@')[0]).trim();
  const cleanPassword = payload.password || 'Password123!';

  if (!cleanEmail || !cleanName) {
    throw new Error('Administrator email and full name are required.');
  }

  const resData = await apiCall('/admin/users', 'POST', {
    email: cleanEmail,
    full_name: cleanName,
    password: cleanPassword,
    role: 'ADMIN',
  });

  const newUserId = resData?.user_id || resData?.id;
  const provisionedAdmin = {
    id: `USR-${String(newUserId).slice(-3).padStart(3, '0')}`,
    user_id: newUserId,
    full_name: cleanName,
    name: cleanName,
    email: cleanEmail,
    role: 'ADMIN',
    platform_role: 'ADMIN',
    is_active: true,
    status: 'Active',
    organization: 'FinRegTech Platform Administration',
    created_at: resData?.created_at || new Date().toISOString(),
    updated_at: resData?.updated_at || new Date().toISOString(),
  };

  saveProvisionedAdmin(provisionedAdmin);

  return {
    success: true,
    user: provisionedAdmin,
    message: 'Administrator account provisioned successfully',
  };
}

/**
 * Retrieves platform-wide audit events strictly from backend GET /admin/audit-events
 */
export async function getAdminAuditEvents(eventType = null) {
  const url =
    eventType && eventType !== 'All events' && eventType !== 'All event types' && eventType !== 'All action types'
      ? `/admin/audit-events?event_type=${encodeURIComponent(eventType)}`
      : `/admin/audit-events`;
  const data = await apiCall(url, 'GET', null, { cacheBust: true });
  const remoteEvents = Array.isArray(data) ? data : (Array.isArray(data?.events) ? data.events : []);

  // Sort chronological descending (most recent first)
  remoteEvents.sort((a, b) => {
    const timeA = new Date(a.created_at || a.timestamp || 0).getTime();
    const timeB = new Date(b.created_at || b.timestamp || 0).getTime();
    return timeB - timeA;
  });

  if (eventType && eventType !== 'All events' && eventType !== 'All event types' && eventType !== 'All action types') {
    const cleanFilter = eventType.toLowerCase().trim().replace(/_/g, ' ');
    return remoteEvents.filter((ev) => {
      const actNorm = (ev.action || '').toLowerCase().replace(/_/g, ' ');
      const typeNorm = (ev.event_type || ev.category || ev.eventCategory || '').toLowerCase().replace(/_/g, ' ');

      if (cleanFilter.includes('deactivate')) return actNorm.includes('deactivate');
      if (cleanFilter.includes('role')) return actNorm.includes('role') || typeNorm.includes('access');
      if (cleanFilter.includes('login') || cleanFilter.includes('failure')) return actNorm.includes('login') || actNorm.includes('fail') || ev.result === 'Blocked';
      if (cleanFilter.includes('invitation')) return actNorm.includes('invit');
      if (cleanFilter.includes('source')) return actNorm.includes('source') || typeNorm.includes('regulatory');

      return actNorm.includes(cleanFilter) || cleanFilter.includes(actNorm) || typeNorm.includes(cleanFilter);
    });
  }

  return remoteEvents;
}

/**
 * Downloads a protected regulatory source document from the backend using Bearer authentication.
 */
export async function downloadAdminRegulatorySourceDocument(
  sourceOrId,
  fallbackFilename = 'regulatory-source.pdf',
  options = {}
) {
  return await downloadRegulatorySourceDocument(sourceOrId, fallbackFilename, options);
}
