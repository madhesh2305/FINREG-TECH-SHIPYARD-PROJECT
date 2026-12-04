import { apiCall } from './api';

/**
 * Fetches audit events for a project (GET /projects/{projectId}/audit-events)
 * or scoped global audit events (GET /audit) when no projectId is specified.
 */
export async function getAuditEvents(projectId = null) {
  if (projectId) {
    const data = await apiCall(`/projects/${projectId}/audit-events`, 'GET');
    return Array.isArray(data) ? data : [];
  }

  try {
    const data = await apiCall('/audit', 'GET');
    return Array.isArray(data) ? data : [];
  } catch (err) {
    const msg = (err?.message || '').toLowerCase();
    if (msg.includes('404')) {
      const aliasData = await apiCall('/audit-events', 'GET');
      return Array.isArray(aliasData) ? aliasData : [];
    }
    throw err;
  }
}
