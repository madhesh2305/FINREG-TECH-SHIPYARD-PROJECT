import { apiCall, classifyApiError, createApiError } from './api';

export function classifyRagError(err) {
  return classifyApiError(err, { context: 'RAG operation', domain: 'rag' });
}

function normalizeGapPayload(gapRaw, metaRaw = {}) {
  if (!gapRaw || typeof gapRaw !== 'object') {
    return null;
  }
  const hasRealContent = Boolean(
    gapRaw.gap_type ||
    gapRaw.message ||
    gapRaw.user_safe_message ||
    gapRaw.description
  );
  if (gapRaw.is_gap === false && !hasRealContent) {
    return null;
  }
  if (!hasRealContent && !metaRaw?.has_gap) {
    return null;
  }
  const gapType = gapRaw.gap_type || metaRaw?.gap_type || null;
  return {
    ...gapRaw,
    is_gap: gapRaw.is_gap !== undefined ? Boolean(gapRaw.is_gap) : true,
    gap_type: gapType,
    message: gapRaw.message || gapRaw.user_safe_message || gapRaw.description || '',
    user_safe_message: gapRaw.user_safe_message || gapRaw.message || gapRaw.description || '',
    coverage_nature: gapRaw.coverage_nature || null,
    recommended_next_action: gapRaw.recommended_next_action || null,
  };
}

function normalizeTriStateApproval(item = {}) {
  const rawFlag = item?.is_approved_for_rag;
  const approvedFlag =
    rawFlag === true ? true : rawFlag === false ? false : null;
  const explicitState =
    typeof item?.approval_state === 'string' && item.approval_state.trim()
      ? item.approval_state.trim()
      : approvedFlag === true
      ? 'EXPLICIT_APPROVED'
      : approvedFlag === false
      ? 'EXPLICIT_UNAPPROVED'
      : 'METADATA_OMITTED';
  return {
    is_approved_for_rag: approvedFlag,
    approval_state: explicitState,
  };
}

function deriveCorpusMetadata(item = {}) {
  const pid = item.project_id ?? null;
  const tid =
    item.tenant_id !== undefined && item.tenant_id !== null
      ? String(item.tenant_id)
      : pid !== null
        ? String(pid)
        : null;
  const corpusSource =
    item.corpus_source || (pid !== null ? 'TENANT_PRIVATE' : 'PUBLIC_SHARED');
  return {
    project_id: pid,
    tenant_id: tid,
    corpus_source: corpusSource,
  };
}

function normalizeEvidenceChunk(chunk) {
  if (!chunk || typeof chunk !== 'object') {
    throw createApiError({
      message: 'RAG service returned a malformed retrieved evidence record.',
      status: 502,
      code: 'INCOMPLETE_RAG_RESPONSE',
    });
  }
  const textValue = chunk.text ?? chunk.content;
  if (typeof textValue !== 'string') {
    throw createApiError({
      message: 'RAG evidence record is missing retrieved text content.',
      status: 502,
      code: 'INCOMPLETE_RAG_RESPONSE',
    });
  }
  return {
    ...chunk,
    chunk_id: chunk.chunk_id ?? '',
    text: textValue,
    content: chunk.content ?? textValue,
    regulation: chunk.regulation ?? chunk.title ?? 'Regulatory Source',
    section_article: chunk.section_article ?? chunk.section ?? '',
    title: chunk.title ?? chunk.regulation ?? '',
    regulator: chunk.regulator ?? null,
    jurisdiction: chunk.jurisdiction ?? null,
    official_source: chunk.official_source ?? chunk.officialSource ?? null,
    ...deriveCorpusMetadata(chunk),
    ...normalizeTriStateApproval(chunk),
    similarity_score: chunk.similarity_score !== undefined ? chunk.similarity_score : null,
  };
}

function normalizeCitationItem(cit) {
  if (!cit || typeof cit !== 'object') {
    throw createApiError({
      message: 'RAG service returned a malformed citation record.',
      status: 502,
      code: 'INCOMPLETE_RAG_RESPONSE',
    });
  }
  const formattedCitation =
    cit.formatted_citation ||
    [cit.chunk_id, cit.regulation || cit.title, cit.section_article || cit.section]
      .filter(Boolean)
      .join(' | ');
  return {
    ...cit,
    formatted_citation: formattedCitation || 'Verified Citation',
    regulator: cit.regulator ?? null,
    jurisdiction: cit.jurisdiction ?? null,
    official_source: cit.official_source ?? cit.officialSource ?? cit.url ?? null,
    ...deriveCorpusMetadata(cit),
    ...normalizeTriStateApproval(cit),
  };
}

function normalizeProvenanceRow(row) {
  if (!row || typeof row !== 'object') {
    throw createApiError({
      message: 'RAG service returned a malformed provenance record.',
      status: 502,
      code: 'INCOMPLETE_RAG_RESPONSE',
    });
  }
  return {
    ...row,
    record_id: row.record_id ?? row.recordId ?? '',
    chunk_id: row.chunk_id ?? row.chunkId ?? '',
    regulation: row.regulation ?? row.title ?? '',
    section_article: row.section_article ?? row.section ?? '',
    regulator: row.regulator ?? null,
    similarity_score: row.similarity_score !== undefined ? row.similarity_score : null,
    validation_status: row.validation_status ?? row.validationStatus ?? null,
    official_source: row.official_source ?? row.officialSource ?? null,
    ...deriveCorpusMetadata(row),
    ...normalizeTriStateApproval(row),
  };
}

function normalizeConflictItem(conf) {
  if (!conf || typeof conf !== 'object') {
    throw createApiError({
      message: 'RAG service returned a malformed conflict record.',
      status: 502,
      code: 'INCOMPLETE_RAG_RESPONSE',
    });
  }
  return {
    ...conf,
    conflict_id: conf.conflict_id ?? conf.conflictId ?? '',
    topic: conf.topic ?? 'Regulatory Relationship',
    conflict_type: conf.conflict_type ?? conf.contradictionType ?? 'OVERLAP',
    source_1: conf.source_1 ?? conf.advisorA?.name ?? '',
    source_2: conf.source_2 ?? conf.advisorB?.name ?? '',
    requirement_comparison:
      conf.requirement_comparison ??
      conf.summary ??
      conf.message ??
      '',
    ...normalizeTriStateApproval(conf),
  };
}

/**
 * Validates and normalizes backend RAG query responses across /api/v1/query and /api/v1/rag/analyze
 * without fabricating missing compliance conclusions or evidence.
 */
export function normalizeRagQueryResponse(res, fallbackQuery = '') {
  if (
    !res ||
    typeof res !== 'object' ||
    Array.isArray(res) ||
    typeof res.status !== 'string' ||
    !res.status.trim() ||
    typeof res.grounded !== 'boolean' ||
    !Array.isArray(res.retrieved_evidence) ||
    !Array.isArray(res.citations) ||
    !Array.isArray(res.provenance) ||
    !Array.isArray(res.conflicts)
  ) {
    throw createApiError({
      message: 'RAG service returned an empty or malformed regulatory query response.',
      status: 502,
      code: 'INCOMPLETE_RAG_RESPONSE',
    });
  }

  const rawStatus = res.status.trim();
  const normalizedStatus =
    rawStatus === 'SUCCESS' && res.grounded
      ? 'GROUNDED'
      : rawStatus === 'CONFLICT_DETECTED' && res.grounded
      ? 'GROUNDED'
      : rawStatus;

  const meta = res.metadata && typeof res.metadata === 'object' ? { ...res.metadata } : {};

  return {
    ...res,
    query: res.query ?? fallbackQuery,
    status: normalizedStatus,
    raw_status: rawStatus,
    grounded: res.grounded,
    answer: res.answer ?? null,
    gap: normalizeGapPayload(res.gap, meta),
    retrieved_evidence: res.retrieved_evidence.map(normalizeEvidenceChunk),
    citations: res.citations.map(normalizeCitationItem),
    provenance: res.provenance.map(normalizeProvenanceRow),
    conflicts: res.conflicts.map(normalizeConflictItem),
    metadata: meta,
  };
}

/**
 * Check RAG backend availability via Gateway: GET /rag/health
 */
export async function checkRAGHealth() {
  try {
    const data = await apiCall('/rag/health', 'GET');
    const isOnline = data.status === 'healthy' || data.status === 'ok';
    return {
      isOnline,
      gatewayOnline: true,
      status: data.status || (isOnline ? 'OK' : 'DEGRADED'),
      errorCategory: isOnline ? null : 'SERVICE_UNAVAILABLE',
      errorTitle: isOnline ? null : 'AI / RAG Microservice Unavailable (Port 8001 / HTTP 503)',
      error: isOnline ? null : (data?.rag_microservice?.error || 'AI / RAG microservice at port 8001 is unreachable.'),
      details: data.rag_microservice || data,
    };
  } catch (err) {
    const info = classifyRagError(err);
    return {
      isOnline: false,
      gatewayOnline: info.category !== 'NETWORK_ERROR' && info.category !== 'TIMEOUT_ERROR',
      status: info.category === 'AUTH_REQUIRED' ? 'UNAUTHORIZED' : 'OFFLINE',
      errorCategory: info.category,
      errorTitle: info.title,
      error: info.message,
    };
  }
}

/**
 * Submit Regulatory Query: POST /query
 * Live Gateway Request to ShipYard Backend returning lossless StructuredAIResponse
 * (citations, provenance, retrieved_evidence, conflicts, gaps, and approval metadata).
 */
export async function submitRegulatoryQuery({
  project_id,
  query,
  scope = null,
  include_public_corpus = undefined,
  context = null,
}) {
  const cleanQuery = (query || '').trim();
  if (!cleanQuery) {
    throw createApiError({
      message: 'Please enter a regulatory question.',
      status: 422,
      code: 'QUERY_REQUIRED',
    });
  }

  const pid = project_id && project_id !== 'null' && project_id !== 'undefined' ? project_id : null;
  const reqContext = {
    jurisdiction: 'UK',
    ...(context && typeof context === 'object' ? context : {}),
  };
  if (scope) {
    reqContext.scope = scope;
  }
  if (include_public_corpus !== undefined) {
    reqContext.include_public_corpus = Boolean(include_public_corpus);
  }

  const payload = {
    query: cleanQuery,
    project_id: pid,
    projectId: pid,
    context: reqContext,
  };

  const res = await apiCall('/query', 'POST', payload);
  return normalizeRagQueryResponse(res, cleanQuery);
}

/**
 * Compare Advisor Positions: POST /compare
 * Requires valid authorized project_id and two distinct selected advisor/advice IDs.
 * Never defaults to hardcoded fake advisor IDs or fabricates compliance conclusions.
 */
export async function compareAdvisorPositions({
  project_id = null,
  advisor_1_id = null,
  advisor_2_id = null,
  topic = 'Regulatory Compliance Position Comparison',
  valid_advice_ids = null,
} = {}) {
  const pid =
    project_id !== null &&
    project_id !== undefined &&
    String(project_id).trim() !== '' &&
    project_id !== 'null' &&
    project_id !== 'undefined'
      ? project_id
      : null;

  if (pid === null) {
    throw createApiError({
      message: 'An authorized active project is required before comparing advisor positions.',
      status: 422,
      code: 'PROJECT_REQUIRED',
    });
  }

  const adv1 = advisor_1_id !== null && advisor_1_id !== undefined ? String(advisor_1_id).trim() : '';
  const adv2 = advisor_2_id !== null && advisor_2_id !== undefined ? String(advisor_2_id).trim() : '';
  if (!adv1 || !adv2) {
    throw createApiError({
      message: 'Two project-authorized advisor advice records must be selected for comparison.',
      status: 422,
      code: 'ADVISOR_SELECTION_REQUIRED',
    });
  }

  if (adv1.toUpperCase() === adv2.toUpperCase()) {
    throw createApiError({
      message: 'Select two distinct advisor positions to compare.',
      status: 422,
      code: 'DISTINCT_ADVISORS_REQUIRED',
    });
  }

  if (Array.isArray(valid_advice_ids)) {
    const normalizeAdviceKey = (val) => String(val).trim().replace(/^ADV-/i, '');
    const allowedSet = new Set(valid_advice_ids.map(normalizeAdviceKey));
    if (!allowedSet.has(normalizeAdviceKey(adv1)) || !allowedSet.has(normalizeAdviceKey(adv2))) {
      throw createApiError({
        message: 'One or more selected advisor records are not authorized for the active project.',
        status: 403,
        code: 'INVALID_PROJECT_ADVISOR',
      });
    }
  }

  const cleanTopic = (topic || '').trim() || 'Regulatory Compliance Position Comparison';

  const gatewayPayload = {
    project_id: pid,
    advisor_1_id: adv1,
    advisor_2_id: adv2,
    topic: cleanTopic,
  };

  const res = await apiCall('/compare', 'POST', gatewayPayload);
  if (
    !res ||
    typeof res !== 'object' ||
    Array.isArray(res) ||
    (res.conflict_status === undefined &&
      res.status === undefined &&
      res.similarity_score === undefined &&
      res.rationale === undefined &&
      !Array.isArray(res.differences) &&
      !res.advisor_1 &&
      !res.advisor_2)
  ) {
    throw createApiError({
      message: 'RAG service returned an empty or malformed advisor comparison response.',
      status: 502,
      code: 'INCOMPLETE_RAG_RESPONSE',
    });
  }

  const normalizeAdvisorNode = (node) => {
    if (!node || typeof node !== 'object') return null;
    return {
      ...node,
      source_ref: node.source_ref ?? node.source_reference ?? null,
    };
  };

  return {
    ...res,
    comparison_id: res.comparison_id ?? null,
    project_id: res.project_id ?? pid,
    topic: res.topic ?? cleanTopic,
    conflict_status: res.conflict_status ?? res.status ?? null,
    similarity_score: res.similarity_score !== undefined ? res.similarity_score : null,
    advisor_1: normalizeAdvisorNode(res.advisor_1),
    advisor_2: normalizeAdvisorNode(res.advisor_2),
    rationale: res.rationale ?? null,
    statutory_precedence: res.statutory_precedence ?? null,
    reconciliation_recommendation: res.reconciliation_recommendation ?? null,
  };
}

/**
 * Item A-2: Human Review Endpoints matching Backend routes:
 * GET /api/v1/projects/{projectId}/human-reviews
 * PATCH /api/v1/projects/{projectId}/human-reviews/{reviewId}
 */
const HRQ_STATUS_MAP = {
  APPROVED: 'RESOLVED',
  RESOLVED: 'RESOLVED',
  REJECTED: 'DISMISSED',
  DISMISSED: 'DISMISSED',
  OPEN: 'OPEN',
  UNDER_REVIEW: 'UNDER_REVIEW',
};

export async function getHumanReviews(projectId = null, options = {}) {
  const pid = typeof projectId === 'object' ? (projectId?.id || projectId?.project_id) : projectId;
  const cleanPid = pid && pid !== 'null' && pid !== 'undefined' ? pid : null;
  if (!cleanPid) {
    if (options?.publicOnly === false) return [];
    try {
      const data = await apiCall('/human-reviews?public_only=true', 'GET');
      return Array.isArray(data) ? data : (data?.reviews || []);
    } catch (err) {
      console.warn('[ragService] GET /human-reviews?public_only=true failed:', err.message);
      if (options?.throwOnError) throw err;
      return [];
    }
  }
  try {
    const data = await apiCall(`/projects/${cleanPid}/human-reviews`, 'GET');
    return Array.isArray(data) ? data : (data?.reviews || []);
  } catch (err) {
    console.warn(`[ragService] GET /projects/${cleanPid}/human-reviews failed:`, err.message);
    if (options?.throwOnError) throw err;
    return [];
  }
}

/**
 * Item A-2: Resolves a human review task via PATCH /projects/{projectId}/human-reviews/{reviewId}
 * or PATCH /human-reviews/{reviewId} for public-corpus HRQ tasks.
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
  const cleanPid = pid && pid !== 'null' && pid !== 'undefined' ? pid : null;
  const rid =
    typeof reviewId === 'object'
      ? (reviewId?.conflict_gap_id ?? reviewId?.review_id ?? reviewId?.id)
      : reviewId;
  const rawDecision = (decision || 'RESOLVED').toString().trim().toUpperCase();
  const statusVal = HRQ_STATUS_MAP[rawDecision] || rawDecision;

  // Payload matching backend expectation: review_status & resolution_notes
  const payload = {
    review_status: statusVal,
    resolution_notes: notes || '',
  };

  if (!rid) {
    throw new Error('Review ID is required to resolve a human review task.');
  }
  if (!cleanPid) {
    if (String(rid).toUpperCase().startsWith('HRQ-')) {
      return await apiCall(`/human-reviews/${encodeURIComponent(String(rid))}`, 'PATCH', payload);
    }
    throw new Error('Project ID and Review ID are required to resolve a project human review task.');
  }

  return await apiCall(`/projects/${cleanPid}/human-reviews/${rid}`, 'PATCH', payload);
}

export const submitRagQuery = submitRegulatoryQuery;
