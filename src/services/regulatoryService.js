import { apiCall, getToken } from './api';

const BASE_API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000/api/v1';

/**
 * Fetches curated regulatory library records via GET /regulatory-requirements
 * Propagates backend errors so views can display explicit error banners instead of silent mock fallbacks.
 */
export async function getRegulatoryRequirements(filters = {}) {
  const params = new URLSearchParams();
  if (filters.approved_only !== undefined) params.set('approved_only', String(filters.approved_only));
  if (filters.project_id) params.set('project_id', String(filters.project_id));
  if (filters.jurisdiction) params.set('jurisdiction', String(filters.jurisdiction));
  if (filters.scope) params.set('scope', String(filters.scope));
  const qs = params.toString();
  const data = await apiCall(`/regulatory-requirements${qs ? `?${qs}` : ''}`, 'GET');
  return Array.isArray(data) ? data : [];
}

/**
 * Fetches project-scoped requirements for an accepted Advisor assignment:
 * GET /advisors/me/requirements?project_id=...
 */
export async function getAdvisorProjectRequirements(projectId, filters = {}) {
  if (!projectId) return [];
  const params = new URLSearchParams();
  params.set('project_id', String(projectId));
  if (filters.status) params.set('status', String(filters.status));
  if (filters.applicability) params.set('applicability', String(filters.applicability));
  if (filters.jurisdiction) params.set('jurisdiction', String(filters.jurisdiction));
  const data = await apiCall(`/advisors/me/requirements?${params.toString()}`, 'GET');
  return Array.isArray(data) ? data : [];
}

/**
 * Fetches specific regulatory requirement details & provenance via GET /regulatory-requirements/{reqId}
 */
export async function getRequirementDetails(reqId) {
  return await apiCall(`/regulatory-requirements/${encodeURIComponent(reqId)}`, 'GET');
}

/**
 * Fetches persisted regulatory sources from GET /regulatory/sources
 */
export async function getRegulatorySources(filters = {}) {
  const params = new URLSearchParams();
  if (filters.jurisdiction) params.set('jurisdiction', filters.jurisdiction);
  if (filters.topic) params.set('topic', filters.topic);
  if (filters.search) params.set('search', filters.search);
  if (filters.validation_state) params.set('validation_state', filters.validation_state);
  params.set('page', String(filters.page || 1));
  params.set('page_size', String(filters.page_size || 100));
  const data = await apiCall(`/regulatory/sources?${params.toString()}`, 'GET');
  return Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
}

/**
 * Submits a new regulatory source via POST /regulatory/sources
 */
export async function createRegulatorySource(payload) {
  return await apiCall('/regulatory/sources', 'POST', payload);
}

/**
 * Approves a regulatory source via POST /regulatory/sources/{sourceId}/approve
 */
export async function approveRegulatorySource(sourceId, reason = '') {
  return await apiCall(`/regulatory/sources/${sourceId}/approve`, 'POST', {
    decision: 'APPROVED',
    reason: reason || 'Approved by platform administrator',
  });
}

/**
 * Rejects a regulatory source via POST /regulatory/sources/{sourceId}/reject
 */
export async function rejectRegulatorySource(sourceId, reason = '') {
  return await apiCall(`/regulatory/sources/${sourceId}/reject`, 'POST', {
    decision: 'REJECTED',
    reason: reason || 'Rejected by platform administrator',
  });
}

/**
 * Requests changes on a regulatory source via POST /regulatory/sources/{sourceId}/request-changes
 */
export async function requestRegulatorySourceChanges(sourceId, reason = '') {
  return await apiCall(`/regulatory/sources/${sourceId}/request-changes`, 'POST', {
    decision: 'CHANGES_REQUESTED',
    reason: reason || 'Changes requested by platform administrator',
  });
}

/**
 * Uploads a PDF document for a regulatory source via POST /regulatory/sources/{sourceId}/document
 */
export async function uploadRegulatorySourceDocument(sourceId, file) {
  const formData = new FormData();
  formData.append('file', file);
  return await apiCall(`/regulatory/sources/${sourceId}/document`, 'POST', formData);
}

/**
 * Opens or downloads a stored regulatory source PDF via authenticated GET /regulatory/sources/{sourceId}/document
 */
export async function openRegulatorySourceDocument(sourceId, download = false, fallbackFilename = 'regulatory-source.pdf') {
  const token = getToken();
  const res = await fetch(
    `${BASE_API_URL}/regulatory/sources/${sourceId}/document?download=${download ? 'true' : 'false'}`,
    {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }
  );
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const errJson = await res.json();
      msg = errJson.detail || errJson.message || msg;
    } catch (_) {}
    throw new Error(msg);
  }
  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  if (download) {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = fallbackFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } else {
    window.open(blobUrl, '_blank', 'noopener,noreferrer');
  }
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
}
