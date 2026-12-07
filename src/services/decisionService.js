import { apiCall, resolveProjectIdentifier } from './api';

/**
 * Records an authoritative compliance decision for a project
 */
export async function recordDecision(projectId, payload) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid) {
    throw new Error('A valid project identifier is required to record a decision.');
  }
  return await apiCall(`/projects/${pid}/decisions`, 'POST', payload);
}

/**
 * Retrieves all compliance decisions for a project
 */
export async function getProjectDecisions(projectId) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid) return [];
  const data = await apiCall(`/projects/${pid}/decisions`, 'GET');
  return Array.isArray(data) ? data : [];
}

/**
 * Retrieves a specific compliance decision by ID
 */
export async function getDecisionDetails(projectId, decisionId) {
  const pid = resolveProjectIdentifier(projectId);
  if (!pid || !decisionId) return null;
  return await apiCall(`/projects/${pid}/decisions/${decisionId}`, 'GET');
}
