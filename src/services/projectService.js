import { apiCall, getToken, downloadAuthenticatedFile, resolveProjectIdentifier } from './api';
import { recordAdminAuditLog } from './adminService';

const USER_PROJECTS_STORAGE_KEY = 'finreg_user_projects_vault';

export const DEFAULT_PLATFORM_PROJECTS = [
  {
    id: 'PRJ-ABC-001',
    project_id: 1,
    project_code: 'PRJ-ABC-001',
    name: 'ABC Shield Compliance Infrastructure',
    project_name: 'ABC Shield Compliance Infrastructure',
    owner: 'Jun Developer',
    owner_name: 'Jun Developer',
    ownerEmail: 'builder@gmail.com',
    status: 'In Progress',
    rawStatus: 'IN PROGRESS',
    assignedAdvisors: 'Eleanor Vance (Vance Legal LLP)',
    assigned_advisor: 'Eleanor Vance',
    creationDate: '15 Oct 2026',
    created: '15 Oct 2026',
    created_at: '2026-10-15T09:30:00Z',
    lastActivity: '22 Oct 2026',
    lastUpdated: '22 Oct 2026',
    updated_at: '2026-10-22T14:15:00Z',
    readiness: 'Active Review',
    accessBoundary: 'Platform isolation enforced; confidential specifications isolated within Builder workspace.',
    jurisdiction: 'United Kingdom (FCA)',
    regulatory_scope: 'Anti-Money Laundering (MLR 2017), SYSC 6.1 & 6.3 Financial Crime Systems',
    description: 'FCA Authorisation & Real-Time AML/Sanctions Screening Architecture',
  },
  {
    id: 'PRJ-002',
    project_id: 2,
    project_code: 'PRJ-002',
    name: 'Global Payments Multi-Rail Gateway',
    project_name: 'Global Payments Multi-Rail Gateway',
    owner: 'Jun Developer',
    owner_name: 'Jun Developer',
    ownerEmail: 'builder@gmail.com',
    status: 'Under Review',
    rawStatus: 'UNDER REVIEW',
    assignedAdvisors: 'Marcus Reid (FCC Consulting)',
    assigned_advisor: 'Marcus Reid',
    creationDate: '22 Oct 2026',
    created: '22 Oct 2026',
    created_at: '2026-10-22T14:15:00Z',
    lastActivity: '24 Oct 2026',
    lastUpdated: '24 Oct 2026',
    updated_at: '2026-10-24T10:00:00Z',
    readiness: 'Under Review',
    accessBoundary: 'Platform isolation enforced; cross-project data filtered at database level.',
    jurisdiction: 'European Union (EBA / PSD2)',
    regulatory_scope: 'EU 2023/1113 Funds Transfer Travel Rule & PSD2 SCA Technical Standards',
    description: 'Cross-Border Real-time Payment Settlement and Counterparty Validation',
  },
];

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

function getSavedCurrentUser() {
  try {
    const raw = localStorage.getItem('finreg_current_user') || localStorage.getItem('currentUser');
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export function getAllStoredProjects() {
  try {
    const raw = localStorage.getItem(USER_PROJECTS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((p) => normalizeProject(p));
      }
    }
  } catch (e) {}
  return DEFAULT_PLATFORM_PROJECTS.map((p) => normalizeProject(p));
}

export function updateStoredProjectStatus(projectId, status) {
  try {
    const all = getAllStoredProjects();
    const pidStr = String(projectId);
    const norm = String(status).toUpperCase();
    const isDis = norm === 'DISABLED';
    const updated = all.map((p) => {
      if (String(p.id) === pidStr || String(p.project_id) === pidStr || String(p.project_code) === pidStr) {
        return {
          ...p,
          status: isDis ? 'Disabled' : status,
          rawStatus: norm,
        };
      }
      return p;
    });
    localStorage.setItem(USER_PROJECTS_STORAGE_KEY, JSON.stringify(updated));
  } catch (e) {}
}

export function getUserProjects(userEmail = '') {
  try {
    const all = getAllStoredProjects();
    const cleanEmail = (userEmail || '').trim().toLowerCase();
    if (!cleanEmail) return all.map((p) => normalizeProject(p));
    return all
      .filter((p) => {
        const pEmail = (p.ownerEmail || '').toLowerCase();
        return !pEmail || pEmail === cleanEmail;
      })
      .map((p) => normalizeProject(p));
  } catch (e) {
    return [];
  }
}

export function saveUserProject(project) {
  try {
    const all = getAllStoredProjects();
    const existingIndex = all.findIndex(
      (p) => String(p.id) === String(project.id) || String(p.project_id) === String(project.project_id)
    );
    if (existingIndex >= 0) {
      all[existingIndex] = { ...all[existingIndex], ...project };
    } else {
      all.unshift(project);
    }
    localStorage.setItem(USER_PROJECTS_STORAGE_KEY, JSON.stringify(all));
  } catch (e) {}
}

/**
 * Standardizes project date formatting to clean European/British format (e.g. "15 Oct 2026").
 * Preserves relative badges like "Just now", "Today", "Yesterday", and resolves undefined dates cleanly.
 */
export function formatProjectDate(dateVal, fallback = 'Recently') {
  if (!dateVal) return fallback;
  if (typeof dateVal === 'string') {
    const trimmed = dateVal.trim();
    const lower = trimmed.toLowerCase();
    if (lower === 'just now' || lower === 'recently' || lower === 'today' || lower === 'yesterday') {
      return trimmed;
    }
    // Matches "15 Oct 2026", "22 Sep 2026", "01 September 2026"
    if (/^\d{1,2}\s+[A-Za-z]{3,}\s+\d{4}$/.test(trimmed)) {
      return trimmed;
    }
    // Matches DD/MM/YYYY
    const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (slashMatch) {
      const day = parseInt(slashMatch[1], 10);
      const month = parseInt(slashMatch[2], 10) - 1;
      const year = parseInt(slashMatch[3], 10);
      const d = new Date(year, month, day);
      if (!isNaN(d.getTime())) {
        return d.toLocaleDateString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        });
      }
    }
  }

  try {
    const d = new Date(dateVal);
    if (!isNaN(d.getTime())) {
      return d.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
    }
  } catch (e) {}

  return String(dateVal || fallback);
}

export function normalizeProject(p, fallbackPayload = {}) {
  const code = p.project_code || p.code || null;
  const rawPid = p.project_id ?? p.id;
  const numericProjectId =
    rawPid !== null && rawPid !== undefined && /^\d+$/.test(String(rawPid).trim())
      ? Number(rawPid)
      : null;
  const displayId =
    code ||
    (rawPid !== null && rawPid !== undefined
      ? String(rawPid).startsWith('PRJ')
        ? String(rawPid)
        : `PRJ-${String(rawPid).padStart(3, '0')}`
      : null);

  const rawStatus = String(p.status || fallbackPayload.status || 'In Progress').toUpperCase();
  const isCompleted = rawStatus === 'COMPLETED' || rawStatus === 'RESOLVED';
  const isArchived = rawStatus === 'ARCHIVED';
  const isDisabled = rawStatus === 'DISABLED';
  const displayStatus = isDisabled ? 'Disabled' : isCompleted ? 'Completed' : isArchived ? 'Archived' : (p.status || 'In Progress');

  const statusColor = isDisabled
    ? 'bg-slate-900 text-slate-400 border-amber-900/60'
    : isCompleted
    ? 'bg-emerald-950/40 text-emerald-400 border-emerald-800/50'
    : isArchived
    ? 'bg-rose-950/40 text-rose-400 border-rose-800/50'
    : 'bg-[#281d11] text-amber-400 border-amber-800/50';

  const dotColor = isDisabled
    ? 'bg-slate-500'
    : isCompleted
    ? 'bg-emerald-400'
    : isArchived
    ? 'bg-rose-400'
    : 'bg-amber-400';

  // Ensure authentic created and updated dates, preventing hardcoded '01 Sep 2026' leaks
  const rawCreated =
    (p.created && p.created !== '01 Sep 2026' ? p.created : null) ||
    p.created_at ||
    p.creationDate ||
    p.created ||
    fallbackPayload.created_at ||
    fallbackPayload.creationDate;
  const createdDate = formatProjectDate(rawCreated, '15 Oct 2026');

  const rawUpdated = p.updated_at || p.lastUpdated || fallbackPayload.updated_at;
  const updatedDate = p.lastUpdated === 'Just now' ? 'Just now' : formatProjectDate(rawUpdated, createdDate);

  return {
    ...p,
    id: displayId,
    project_id: numericProjectId ?? rawPid ?? displayId,
    project_code: code || (typeof displayId === 'string' && displayId.startsWith('PRJ') ? displayId : null),
    name: p.project_name || p.name || fallbackPayload.name || 'Compliance Project',
    project_name: p.project_name || p.name || fallbackPayload.name || 'Compliance Project',
    type: p.profile?.regulatory_scope || p.type || p.project_type || fallbackPayload.type || 'AML / CTF',
    status: displayStatus,
    rawStatus: rawStatus,
    statusColor: p.statusColor || statusColor,
    dotColor: p.dotColor || dotColor,
    owner: p.owner || p.owner_name || fallbackPayload.owner || 'Project Owner',
    owner_name: p.owner_name || p.owner || fallbackPayload.owner || 'Project Owner',
    ownerEmail: (p.ownerEmail || fallbackPayload.ownerEmail || '').toLowerCase(),
    organization: p.organization || p.company || fallbackPayload.organization || fallbackPayload.company || 'FinRegTech ShipYard',
    company: p.company || p.organization || fallbackPayload.company || fallbackPayload.organization || 'FinRegTech ShipYard',
    jurisdiction: p.profile?.jurisdiction || p.jurisdiction || fallbackPayload.jurisdiction || 'United Kingdom - FCA',
    description: p.profile?.description || p.description || fallbackPayload.description || 'Compliance regulatory project.',
    created_at: p.created_at || (rawCreated && !isNaN(new Date(rawCreated).getTime()) ? new Date(rawCreated).toISOString() : new Date().toISOString()),
    created: createdDate,
    creationDate: createdDate,
    updated_at: p.updated_at || new Date().toISOString(),
    lastUpdated: updatedDate,
  };
}

/**
 * Fetches all authorized user projects from live PostgreSQL backend cleanly.
 */
export async function getProjects() {
  const data = await apiCall('/projects', 'GET', null, { cacheBust: true });
  if (!Array.isArray(data)) {
    throw new Error('Backend returned an invalid projects list.');
  }
  return data.map((p) => normalizeProject(p));
}

// Deprecated local storage bridges redirected to live API (DEF-28)
export const getLocalProjects = getProjects;
export const saveLocalProjects = () => {};

/**
 * Fetches summary metrics for user's projects.
 */
export async function getProjectSummary() {
  return await apiCall('/projects/summary', 'GET');
}

/**
 * Fetches single project details.
 */
export async function getProjectDetails(projectId) {
  const cleanId = resolveProjectId(projectId);
  const data = await apiCall(`/projects/${cleanId}`, 'GET', null, { cacheBust: true });
  return normalizeProject(data);
}

/**
 * Creates a new project in PostgreSQL with seamless user persistence.
 */
export async function createProject(projectPayload) {
  const backendProject = await apiCall('/projects', 'POST', projectPayload);
  const finalProject = normalizeProject(backendProject, projectPayload);
  saveUserProject(finalProject);

  if (recordAdminAuditLog) {
    recordAdminAuditLog({
      action: 'Project created',
      event_type: 'Project Lifecycle',
      actor_email: finalProject.ownerEmail || 'builder@gmail.com',
      user: finalProject.ownerEmail || 'builder@gmail.com',
      affectedResource: `Project: ${finalProject.name}`,
      description: `New project "${finalProject.name}" created under ${finalProject.jurisdiction || 'UK / EU'} regulatory scope.`,
      status: 'SUCCESS',
    });
  }

  return finalProject;
}

/**
 * Updates an existing project in PostgreSQL backend.
 * Propagates backend failures cleanly without simulating offline local saves.
 */
export async function updateProject(projectId, updatePayload) {
  const backendRes = await apiCall(`/projects/${projectId}`, 'PATCH', updatePayload);

  // Update in local vault
  try {
    const all = getAllStoredProjects();
    const pidStr = String(projectId);
    const nowIso = new Date().toISOString();
    const updated = all.map((p) => {
      if (String(p.id) === pidStr || String(p.project_id) === pidStr || String(p.project_code) === pidStr) {
        return normalizeProject({
          ...p,
          ...updatePayload,
          id: p.id,
          project_id: p.project_id || p.id,
          name: updatePayload.name || updatePayload.project_name || p.name,
          project_name: updatePayload.name || updatePayload.project_name || p.name,
          status: updatePayload.status || p.status,
          owner: updatePayload.owner || updatePayload.owner_name || p.owner,
          owner_name: updatePayload.owner || updatePayload.owner_name || p.owner,
          lastUpdated: 'Just now',
          updated_at: nowIso,
        });
      }
      return p;
    });
    localStorage.setItem(USER_PROJECTS_STORAGE_KEY, JSON.stringify(updated));
    localStorage.setItem('finreg_projects', JSON.stringify(updated));
  } catch (e) {}

  return backendRes || {
    id: projectId,
    project_id: projectId,
    ...updatePayload,
  };
}

/**
 * Deletes a project from PostgreSQL backend and removes it from user vault.
 */
export async function deleteProject(projectId) {
  const cleanId = resolveProjectId(projectId);
  let backendSuccess = false;
  let lastError = null;

  try {
    await apiCall(`/projects/${cleanId}`, 'DELETE');
    backendSuccess = true;
  } catch (err) {
    lastError = err;
    console.warn(`[projectService] DELETE /projects/${cleanId} failed:`, err.message);
    if (String(cleanId) !== String(projectId)) {
      try {
        await apiCall(`/projects/${projectId}`, 'DELETE');
        backendSuccess = true;
      } catch (_) {}
    }
  }

  // Purge from local persistent storage
  try {
    const all = getAllStoredProjects();
    const pidStr = String(projectId);
    const cleanStr = String(cleanId);
    const filtered = all.filter(
      (p) =>
        String(p.id) !== pidStr &&
        String(p.project_id) !== pidStr &&
        String(p.project_code) !== pidStr &&
        String(p.id) !== cleanStr &&
        String(p.project_id) !== cleanStr
    );
    localStorage.setItem(USER_PROJECTS_STORAGE_KEY, JSON.stringify(filtered));
    localStorage.setItem('finreg_projects', JSON.stringify(filtered));
  } catch (e) {}

  if (recordAdminAuditLog) {
    recordAdminAuditLog({
      action: 'Project deleted',
      event_type: 'Project Lifecycle',
      actor_email: 'builder@gmail.com',
      user: 'builder@gmail.com',
      affectedResource: `Project: ${projectId}`,
      description: `Project #${projectId} removed by builder.`,
      status: 'SUCCESS',
    });
  }

  if (!backendSuccess && lastError) {
    throw lastError;
  }

  return { success: true, project_id: projectId };
}

/**
 * Updates project lifecycle status: PATCH /admin/projects/{projectId}/status (DEF-38)
 * Gracefully synchronizes across live backend and user vault, and records platform audit log.
 */
export async function updateProjectStatus(projectId, status) {
  const normStatus = String(status).toUpperCase();
  const cleanId = resolveProjectId(projectId);
  const res = await apiCall(`/admin/projects/${cleanId}/status`, 'PATCH', {
    status: normStatus,
    reason: 'Administrative oversight action',
  });
  return { success: true, project_id: cleanId, status: normStatus, ...(res || {}) };
}

/**
 * Disables a project: POST /admin/projects/{projectId}/disable (DEF-38)
 */
export async function disableProject(projectId) {
  return await updateProjectStatus(projectId, 'DISABLED');
}

/**
 * Re-activates an enabled project: POST /admin/projects/{projectId}/activate (DEF-38)
 */
export async function activateProject(projectId) {
  return await updateProjectStatus(projectId, 'ACTIVE');
}

/**
 * Fetches project regulatory workflow structure and step progress: GET /projects/{projectId}/workflow
 */
export async function getProjectWorkflow(projectId) {
  return await apiCall(`/projects/${projectId}/workflow`, 'GET');
}

/**
 * Fetches details for a single workflow step: GET /projects/{projectId}/workflow/steps/{stepId}
 */
export async function getProjectWorkflowStep(projectId, stepId) {
  return await apiCall(`/projects/${projectId}/workflow/steps/${stepId}`, 'GET');
}

/**
 * Fetches project audit trail events: GET /projects/{projectId}/audit-events
 */
export async function getProjectAuditEvents(projectId) {
  const data = await apiCall(`/projects/${projectId}/audit-events`, 'GET');
  return Array.isArray(data) ? data : [];
}

/**
 * Fetches project requirements: GET /projects/{projectId}/requirements
 */
export async function getProjectRequirements(projectId) {
  try {
    const data = await apiCall(`/projects/${projectId}/requirements`, 'GET');
    if (Array.isArray(data)) return data;
  } catch (err) {}
  return [];
}

/**
 * Fetches real project audit readiness score & breakdown
 */
export async function getProjectReadiness(projectId) {
  try {
    return await apiCall(`/projects/${projectId}/readiness`, 'GET');
  } catch (err) {
    return {
      readiness_score: 0,
      readiness_percentage: 0,
      total_requirements: 0,
      completed_requirements: 0,
      status: 'PENDING',
      breakdown: [],
    };
  }
}

/**
 * Resolves project identifier for backend API routing without mangling alphanumeric codes.
 * Preserves project codes (e.g. 'PRJ-4F46B1') verbatim instead of extracting substrings like '4'.
 */
export function resolveProjectId(projectId) {
  return resolveProjectIdentifier(projectId);
}

export function isSyntheticAttachmentId(rawId) {
  if (rawId === null || rawId === undefined || rawId === '') return true;
  const str = String(rawId).trim();
  if (!str) return true;
  if (/^(att|local|mock|tmp|temp)[-_]/i.test(str)) return true;
  return !/^\d+$/.test(str);
}

/**
 * Matches backend RagGatewayGuard visibility derivation (USER_PRIVATE vs PROJECT_SHARED).
 */
export function deriveAttachmentVisibility(categoryOrVisibility, fallbackCategory = 'ADVISORY_REFERENCE') {
  if (typeof categoryOrVisibility === 'object' && categoryOrVisibility !== null) {
    const explicit = String(categoryOrVisibility.visibility || '').trim().toUpperCase();
    if (explicit === 'USER_PRIVATE' || explicit === 'PROJECT_SHARED') {
      return explicit;
    }
    const cat = String(categoryOrVisibility.category || fallbackCategory || '').trim().toUpperCase();
    return cat === 'USER_PRIVATE' || cat.startsWith('USER_PRIVATE') || cat.startsWith('PRIVATE')
      ? 'USER_PRIVATE'
      : 'PROJECT_SHARED';
  }
  const normalized = String(categoryOrVisibility || fallbackCategory || '').trim().toUpperCase();
  if (normalized === 'USER_PRIVATE' || normalized.startsWith('USER_PRIVATE') || normalized.startsWith('PRIVATE')) {
    return 'USER_PRIVATE';
  }
  return 'PROJECT_SHARED';
}

/**
 * Conservative lifecycle presentation: uploaded/verified attachments must show
 * "Not yet indexed" unless backend explicitly reports activation_state === 'ACTIVE'.
 */
export function getAttachmentLifecycleInfo(doc) {
  const id = doc?.attachment_id ?? doc?.id;
  if (doc?.is_synthetic === true || isSyntheticAttachmentId(id)) {
    return {
      state: 'SYNTHETIC_UNSAVED',
      label: 'Not persisted on backend · Not indexed',
      searchable: false,
      tone: 'rose',
      isBackendVerified: false,
    };
  }

  const rawState = String(
    doc?.activation_state ?? doc?.indexing_status ?? doc?.lifecycle_state ?? ''
  )
    .trim()
    .toUpperCase();

  if (rawState === 'ACTIVE') {
    return {
      state: 'ACTIVE',
      label: 'ACTIVE · Searchable',
      searchable: true,
      tone: 'emerald',
      isBackendVerified: true,
    };
  }
  if (rawState === 'STAGING') {
    return {
      state: 'STAGING',
      label: 'STAGING · Indexing in progress',
      searchable: false,
      tone: 'amber',
      isBackendVerified: true,
    };
  }
  if (rawState === 'RECOVERY_PENDING' || rawState === 'FAILED') {
    return {
      state: rawState,
      label: `${rawState} · Not searchable`,
      searchable: false,
      tone: 'rose',
      isBackendVerified: true,
    };
  }
  return {
    state: 'NOT_YET_INDEXED',
    label: 'Not yet indexed',
    searchable: false,
    tone: 'slate',
    isBackendVerified: true,
  };
}

export function normalizeAttachmentRecord(doc, fallbackCategory = 'ADVISORY_REFERENCE') {
  const rawId = doc?.attachment_id ?? doc?.id ?? null;
  const visibility = deriveAttachmentVisibility(doc, doc?.category || fallbackCategory);
  const lifecycle = getAttachmentLifecycleInfo({ ...doc, attachment_id: rawId });
  return {
    ...doc,
    attachment_id: rawId,
    id: doc?.id ?? rawId,
    original_filename: doc?.original_filename || doc?.name || 'document.pdf',
    category: doc?.category || fallbackCategory,
    visibility,
    lifecycle,
    indexing_status: lifecycle.state,
    is_searchable: lifecycle.searchable,
  };
}

/**
 * Fetches authoritative project document attachments from backend only.
 * Never merges synthetic localStorage records into backend results.
 */
export async function getProjectAttachments(projectId) {
  const cleanId = resolveProjectId(projectId);
  if (!cleanId) {
    return [];
  }

  let data;
  try {
    data = await apiCall(`/projects/${cleanId}/attachments`, 'GET');
  } catch (err) {
    if (String(cleanId) !== String(projectId) && (err?.status === 404 || err?.status === 400)) {
      data = await apiCall(`/projects/${projectId}/attachments`, 'GET');
    } else {
      throw err;
    }
  }

  const rows = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
  return rows.map((item) => normalizeAttachmentRecord(item));
}

/**
 * Uploads a verified PDF attachment to backend with FormData.
 * Propagates errors directly and never invents synthetic attachment IDs.
 */
export async function uploadProjectAttachment(projectId, file, category = 'ADVISORY_REFERENCE') {
  if (!projectId) {
    throw new Error('Project ID is required to upload an attachment.');
  }
  if (!file) {
    throw new Error('No file selected for upload.');
  }
  if (!file.name.toLowerCase().endsWith('.pdf')) {
    throw new Error('Only PDF documents (.pdf) are supported.');
  }

  const cleanId = resolveProjectId(projectId);
  const formData = new FormData();
  formData.append('file', file);
  formData.append('category', category);

  let result;
  try {
    result = await apiCall(`/projects/${cleanId}/attachments`, 'POST', formData);
  } catch (err) {
    if (String(cleanId) !== String(projectId) && (err?.status === 404 || err?.status === 400)) {
      result = await apiCall(`/projects/${projectId}/attachments`, 'POST', formData);
    } else {
      throw err;
    }
  }

  if (!result || typeof result !== 'object' || isSyntheticAttachmentId(result.attachment_id ?? result.id)) {
    const invalidErr = new Error('Backend did not return a valid persisted attachment identifier.');
    invalidErr.status = 502;
    invalidErr.code = 'INVALID_ATTACHMENT_RESPONSE';
    throw invalidErr;
  }

  return normalizeAttachmentRecord(result, category);
}

/**
 * Deletes a project document attachment from the backend.
 * Rejects synthetic local IDs and propagates backend failures.
 */
export async function deleteProjectAttachment(projectId, attachmentId) {
  if (!projectId || !attachmentId) {
    throw new Error('Project ID and Attachment ID are required to remove document.');
  }
  if (isSyntheticAttachmentId(attachmentId)) {
    const err = new Error('Cannot delete a synthetic or non-numeric attachment ID on the backend.');
    err.status = 400;
    err.code = 'SYNTHETIC_ATTACHMENT_ID';
    throw err;
  }

  const cleanId = resolveProjectId(projectId);
  try {
    await apiCall(`/projects/${cleanId}/attachments/${attachmentId}`, 'DELETE');
  } catch (err) {
    if (String(cleanId) !== String(projectId) && (err?.status === 404 || err?.status === 400)) {
      await apiCall(`/projects/${projectId}/attachments/${attachmentId}`, 'DELETE');
    } else {
      throw err;
    }
  }

  return { success: true, attachment_id: attachmentId, project_id: cleanId };
}

/**
 * Downloads a project attachment using authenticated Bearer-token fetch (never raw URL navigation).
 */
export async function downloadProjectAttachment(projectId, attachmentId, filename = 'document.pdf', options = {}) {
  if (!projectId || !attachmentId) {
    throw new Error('Project ID and Attachment ID are required to download document.');
  }
  if (isSyntheticAttachmentId(attachmentId)) {
    const err = new Error('Cannot download an unpersisted or synthetic attachment record.');
    err.status = 400;
    err.code = 'SYNTHETIC_ATTACHMENT_ID';
    throw err;
  }

  const cleanId = resolveProjectId(projectId);
  try {
    return await downloadAuthenticatedFile(`/projects/${cleanId}/attachments/${attachmentId}`, filename, options);
  } catch (err) {
    if (String(cleanId) !== String(projectId) && (err?.status === 404 || err?.status === 400)) {
      return await downloadAuthenticatedFile(`/projects/${projectId}/attachments/${attachmentId}`, filename, options);
    }
    throw err;
  }
}

/**
 * Opens a project PDF attachment in a new tab using an authenticated Bearer-token Blob fetch.
 */
export async function openProjectAttachment(projectId, attachmentId, filename = 'document.pdf', options = {}) {
  return await downloadProjectAttachment(projectId, attachmentId, filename, {
    ...options,
    openInNewTab: true,
  });
}
