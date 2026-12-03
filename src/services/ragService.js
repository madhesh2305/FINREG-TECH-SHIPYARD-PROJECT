import { apiCall } from './api';

/**
 * Check RAG backend availability via Gateway: GET /rag/health
 */
export async function checkRAGHealth() {
  try {
    const data = await apiCall('/rag/health', 'GET');
    return {
      isOnline: data.status === 'healthy' || data.status === 'ok',
      status: data.status || 'OK',
      details: data.rag_microservice || data,
    };
  } catch (err) {
    return { isOnline: false, status: 'OFFLINE', error: err.message };
  }
}

/**
 * Submit Regulatory Query: POST /rag/analyze
 * Live Gateway Request to ShipYard Backend (Port 8000)
 * DEF-FE-02: Does not hardcode projectId to 1, allowing null for global searches
 */
export async function submitRegulatoryQuery({ project_id, query, scope = null }) {
  const cleanQuery = (query || '').trim();
  if (!cleanQuery) {
    throw new Error('Please enter a regulatory question.');
  }

  const pid = project_id && project_id !== 'null' && project_id !== 'undefined' ? project_id : null;
  const normalizedScope = scope || (pid ? 'tenant_only' : 'public');

  // Live Gateway Request to ShipYard Backend
  const payload = {
    query: cleanQuery,
    projectId: pid,
    context: {
      jurisdiction: 'UK',
      scope: normalizedScope,
    },
  };

  return await apiCall('/rag/analyze', 'POST', payload);
}

/**
 * Compare Advisor Positions: POST /compare
 * Item A-1: Route through Main Backend Gateway on port 8000 using apiCall('/compare', 'POST', ...)
 * Resolves bare advisor IDs against PostgreSQL and calls the AI microservice with full texts.
 */
export async function compareAdvisorPositions({
  project_id = null,
  advisor_1_id = 'ADV-001',
  advisor_2_id = 'ADV-002',
  topic = 'UK Bribery Act & Adequate Procedures',
  advisor_1_name = 'Eleanor Vance (Vance Legal LLP)',
  advice_1_text = 'UK Bribery Act 2010 Section 1 offences and Section 7 failure of commercial organisations to prevent bribery.',
  advisor_2_name = 'Marcus Reid (FCC Consulting Europe)',
  advice_2_text = 'Ministry of Justice Guidance Six Principles prevention procedures and proportionate risk thresholds.',
} = {}) {
  const pid = project_id && project_id !== 'null' && project_id !== 'undefined' ? project_id : null;
  const cleanTopic = (topic || '').trim() || 'Regulatory Compliance Position Comparison';

  // Item A-1 Gateway payload: resolves bare advisor IDs against PostgreSQL
  const gatewayPayload = {
    project_id: pid,
    advisor_1_id: advisor_1_id || 'ADV-001',
    advisor_2_id: advisor_2_id || 'ADV-002',
    topic: cleanTopic,
  };

  const res = await apiCall('/compare', 'POST', gatewayPayload);
  return {
    comparison_id: res?.comparison_id || `CMP-${Date.now().toString().slice(-6)}`,
    project_id: pid,
    topic: cleanTopic,
    conflict_status: res?.conflict_status || res?.status || 'MATERIAL_ALIGNMENT',
    similarity_score: res?.similarity_score,
    advisor_1: res?.advisor_1 || {
      advice_id: advisor_1_id,
      advisor_name: advisor_1_name,
      advice_text: res?.advice_1_text || advice_1_text,
    },
    advisor_2: res?.advisor_2 || {
      advice_id: advisor_2_id,
      advisor_name: advisor_2_name,
      advice_text: res?.advice_2_text || advice_2_text,
    },
    rationale: res?.rationale || '',
    statutory_precedence: res?.statutory_precedence || '',
    reconciliation_recommendation: res?.reconciliation_recommendation || '',
    ...res,
  };
}

const HRQ_STATUS_MAP = {
  APPROVED: 'RESOLVED',
  RESOLVED: 'RESOLVED',
  REJECTED: 'DISMISSED',
  DISMISSED: 'DISMISSED',
  OPEN: 'OPEN',
  UNDER_REVIEW: 'UNDER_REVIEW',
};

/**
 * Item A-2: Human Review Endpoints matching Backend routes:
 * GET /api/v1/projects/{projectId}/human-reviews
 * PATCH /api/v1/projects/{projectId}/human-reviews/{reviewId}
 */
export async function getHumanReviews(projectId = null) {
  const pid = typeof projectId === 'object' ? (projectId?.id || projectId?.project_id) : projectId;
  if (!pid || pid === 'null' || pid === 'undefined') return [];
  const data = await apiCall(`/projects/${pid}/human-reviews`, 'GET');
  return Array.isArray(data) ? data : (data?.reviews || []);
}

/**
 * Item A-2: Resolves a human review task via PATCH /projects/{projectId}/human-reviews/{reviewId}
 */
export async function resolveHumanReview(arg1, arg2, arg3, arg4) {
  let projectId, reviewId, decision, notes;
  if (arg4 !== undefined) {
    // Standard signature: resolveHumanReview(projectId, reviewId, decision, notes)
    projectId = arg1;
    reviewId = arg2;
    decision = arg3;
    notes = arg4;
  } else {
    reviewId = arg1;
    decision = arg2;
    notes = arg3;
    projectId = typeof reviewId === 'object' ? reviewId.project_id : null;
  }

  const pid = typeof projectId === 'object' ? (projectId?.id || projectId?.project_id) : projectId;
  const rid =
    typeof reviewId === 'object'
      ? (reviewId?.conflict_gap_id || reviewId?.review_id || reviewId?.id)
      : reviewId;
  const rawDecision = String(decision || 'RESOLVED').trim().toUpperCase();
  const statusVal = HRQ_STATUS_MAP[rawDecision] || 'RESOLVED';

  // Payload matching backend expectation: review_status & resolution_notes
  const payload = {
    review_status: statusVal,
    resolution_notes: notes || '',
  };

  if (!pid || !rid) {
    throw new Error('Project ID and Review ID are required to resolve a human review task.');
  }

  return await apiCall(`/projects/${pid}/human-reviews/${rid}`, 'PATCH', payload);
}

export const submitRagQuery = submitRegulatoryQuery;
