import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');

let vite;
let apiMod;
let ragServiceMod;
let advisorServiceMod;
let authServiceMod;
let ragViewMod;
let loginViewMod;

function createStorageMock() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
}

function createJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    async json() {
      if (body instanceof Error) throw body;
      return body;
    },
  };
}

function createInvalidJsonResponse(status, rawText = '<html>Bad Gateway</html>') {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'text/html' },
    async json() {
      throw new SyntaxError(`Unexpected token '<' in ${rawText.slice(0, 12)}`);
    },
  };
}

function installBrowserMocks() {
  const localStorage = createStorageMock();
  const sessionStorage = createStorageMock();
  const dispatchedEvents = [];

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  globalThis.CustomEvent = MockCustomEvent;
  globalThis.window = {
    dispatchEvent(evt) {
      dispatchedEvents.push(evt);
    },
    addEventListener() {},
    removeEventListener() {},
  };

  return { localStorage, sessionStorage, dispatchedEvents };
}

test.before(async () => {
  installBrowserMocks();
  vite = await createServer({
    root: FRONTEND_ROOT,
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
    logLevel: 'silent',
  });
  apiMod = await vite.ssrLoadModule('/src/services/api.js');
  ragServiceMod = await vite.ssrLoadModule('/src/services/ragService.js');
  advisorServiceMod = await vite.ssrLoadModule('/src/services/advisorService.js');
  authServiceMod = await vite.ssrLoadModule('/src/services/authService.js');
  ragViewMod = await vite.ssrLoadModule('/src/components/AiRagFindingsView.jsx');
  loginViewMod = await vite.ssrLoadModule('/src/components/LoginForm.jsx');
});

test.after(async () => {
  if (vite) {
    await vite.close();
  }
});

test.beforeEach(() => {
  apiMod.clearApiCache();
  apiMod.resetAuthTerminationState();
});

test('C-1: submitRegulatoryQuery calls POST /query, preserves lossless StructuredAIResponse evidence/citations/conflicts/gap, and normalizes /rag/analyze shapes cleanly', async () => {
  installBrowserMocks();
  apiMod.setToken('valid-jwt');

  let calledUrl = null;
  let sentBody = null;
  globalThis.fetch = async (url, opts) => {
    calledUrl = url;
    sentBody = JSON.parse(opts.body);
    return createJsonResponse(200, {
      request_id: 'req_q_101',
      query: 'What are CDD timelines under MLR 2017?',
      status: 'GROUNDED',
      answer: 'Verification must occur before establishing a business relationship under Reg 28.',
      grounded: true,
      gap: null,
      retrieved_evidence: [
        {
          chunk_id: 'RR-UK-02-C01',
          record_id: 'RR-UK-02',
          source_id: 'UK-02',
          regulation: 'Money Laundering Regulations 2017',
          section_article: 'Regulation 28',
          title: 'Customer Due Diligence Measures',
          regulator: 'HM Treasury / FCA',
          jurisdiction: 'UK',
          text: 'A relevant person must apply customer due diligence measures before entering a business relationship.',
          similarity_score: 0.89,
          is_approved_for_rag: false,
          official_source: 'https://www.legislation.gov.uk/uksi/2017/692/regulation/28',
        },
      ],
      citations: [
        {
          citation_id: 'CIT-RR-UK-02-C01',
          chunk_id: 'RR-UK-02-C01',
          regulation: 'Money Laundering Regulations 2017',
          regulator: 'HM Treasury / FCA',
          jurisdiction: 'UK',
          section_article: 'Regulation 28',
          formatted_citation: '[RR-UK-02-C01 | RR-UK-02 | MLR 2017 | Regulation 28]',
          is_approved_for_rag: false,
          official_source: 'https://www.legislation.gov.uk/uksi/2017/692/regulation/28',
        },
      ],
      provenance: [
        {
          record_id: 'RR-UK-02',
          chunk_id: 'RR-UK-02-C01',
          regulation: 'Money Laundering Regulations 2017',
          section_article: 'Regulation 28',
          regulator: 'HM Treasury / FCA',
          similarity_score: 0.89,
          validation_status: 'Candidate - Awaiting Approval',
          is_approved_for_rag: false,
        },
      ],
      conflicts: [
        {
          conflict_id: 'CO-001',
          topic: 'CDD Timing Exceptions',
          conflict_type: 'OVERLAP',
          source_1: 'MLR 2017 Reg 28',
          source_2: 'MLR 2017 Reg 30',
          requirement_comparison: 'Reg 30 permits delayed verification strictly in low-risk cases.',
          is_approved_for_rag: false,
        },
      ],
      metadata: {
        retrieved_count: 1,
        approved_evidence_count: 0,
        citation_count: 1,
        conflict_count: 1,
        requires_human_review: true,
      },
    });
  };

  const res = await ragServiceMod.submitRegulatoryQuery({
    project_id: 5,
    query: 'What are CDD timelines under MLR 2017?',
  });

  assert.ok(calledUrl.endsWith('/query'));
  assert.equal(sentBody.project_id, 5);
  assert.equal(res.status, 'GROUNDED');
  assert.equal(res.grounded, true);
  assert.equal(res.gap, null);
  assert.equal(res.retrieved_evidence[0].regulation, 'Money Laundering Regulations 2017');
  assert.equal(res.retrieved_evidence[0].section_article, 'Regulation 28');
  assert.equal(res.retrieved_evidence[0].is_approved_for_rag, false);
  assert.equal(res.citations[0].regulator, 'HM Treasury / FCA');
  assert.equal(res.conflicts[0].conflict_type, 'OVERLAP');

  // Verify /rag/analyze formatter output also normalizes cleanly (SUCCESS + content + is_gap=false -> null)
  const analyzeFormatted = ragServiceMod.normalizeRagQueryResponse({
    status: 'SUCCESS',
    grounded: true,
    answer: 'Grounded summary.',
    gap: { is_gap: false, gap_type: null, message: '' },
    retrieved_evidence: [{ chunk_id: 'C1', content: 'Evidence text', similarity_score: 0.82 }],
    citations: [{ citation_id: 'CIT-1', regulation: 'SYSC 6.1', section_article: '6.1.1R' }],
    provenance: [{ record_id: 'R1', chunk_id: 'C1' }],
    conflicts: [],
    metadata: { has_gap: false },
  });
  assert.equal(analyzeFormatted.status, 'GROUNDED');
  assert.equal(analyzeFormatted.gap, null);
  assert.equal(analyzeFormatted.retrieved_evidence[0].text, 'Evidence text');
});

test('C-1: rejects missing or malformed RAG query payloads cleanly without inventing data', () => {
  for (const badPayload of [
    null,
    [],
    {},
    { status: '', grounded: true, retrieved_evidence: [], citations: [], provenance: [], conflicts: [] },
    { status: 'GROUNDED', grounded: 'yes', retrieved_evidence: [], citations: [], provenance: [], conflicts: [] },
    { status: 'GROUNDED', grounded: true, retrieved_evidence: null, citations: [], provenance: [], conflicts: [] },
    { status: 'GROUNDED', grounded: true, retrieved_evidence: [{}], citations: [], provenance: [], conflicts: [] },
  ]) {
    assert.throws(() => ragServiceMod.normalizeRagQueryResponse(badPayload), {
      code: 'INCOMPLETE_RAG_RESPONSE',
      status: 502,
    });
  }
});

test('C-2: removes hardcoded fake advisor/project IDs, enforces project-authorized advisor validation, and rejects invalid/cross-project selections', async () => {
  const mocks = installBrowserMocks();
  apiMod.setToken('valid-jwt');

  // 1. Source inspection: zero hardcoded ADV-001 / ADV-002 / PRJ-ABC-001 fallbacks in ragService.js or AiRagFindingsView.jsx
  const ragSvcSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src/services/ragService.js'), 'utf8');
  const ragViewSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src/components/AiRagFindingsView.jsx'), 'utf8');
  assert.equal(ragSvcSrc.includes('ADV-001'), false);
  assert.equal(ragSvcSrc.includes('ADV-002'), false);
  assert.equal(ragViewSrc.includes('ADV-001'), false);
  assert.equal(ragViewSrc.includes('ADV-002'), false);
  assert.equal(ragViewSrc.includes('PRJ-ABC-001'), false);

  // 2. Plant localStorage fake advice records to confirm authoritative fetcher ignores them
  mocks.localStorage.setItem(
    'finreg_project_advice_12',
    JSON.stringify([{ advice_id: 'ADV-001', advisor_name: 'Fake Local Advisor', project_id: 12 }])
  );

  globalThis.fetch = async (url) => {
    if (url.endsWith('/projects/12/advice')) {
      return createJsonResponse(200, [
        { advice_id: 41, project_id: 12, advisor_name: 'Alice Vance', title: 'CDD Reg 28 Position' },
        { advice_id: 42, project_id: 12, advisor_name: 'Marcus Reid', title: 'CDD Reg 30 Position' },
        { advice_id: 99, project_id: 999, advisor_name: 'Cross Project', title: 'Leaked Advice' },
        { advice_id: 43, project_id: 12, advisor_name: 'Revoked Advisor', title: 'Old Advice' },
      ]);
    }
    if (url.endsWith('/projects/12/members')) {
      return createJsonResponse(200, [
        { user_id: 10, full_name: 'Alice Vance', member_status: 'ACTIVE' },
        { user_id: 11, full_name: 'Marcus Reid', member_status: 'ACTIVE' },
        { user_id: 12, full_name: 'Revoked Advisor', member_status: 'REVOKED' },
      ]);
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const rawAdvices = await advisorServiceMod.getAuthoritativeProjectAdvices(12);
  const members = await advisorServiceMod.getAuthoritativeProjectMembers(12);
  const authorized = advisorServiceMod.filterAuthorizedProjectAdvices(
    rawAdvices,
    { project_id: 12 },
    members
  );

  assert.deepEqual(
    authorized.map((a) => a.advice_id),
    [41, 42]
  );

  // 3. Reject missing project_id, missing advisor IDs, duplicate advisor IDs, and unauthorized/invalid advisor IDs
  await assert.rejects(
    () => ragServiceMod.compareAdvisorPositions({ project_id: null, advisor_1_id: '41', advisor_2_id: '42' }),
    { code: 'PROJECT_REQUIRED', status: 422 }
  );
  await assert.rejects(
    () => ragServiceMod.compareAdvisorPositions({ project_id: 12, advisor_1_id: '', advisor_2_id: '42' }),
    { code: 'ADVISOR_SELECTION_REQUIRED', status: 422 }
  );
  await assert.rejects(
    () => ragServiceMod.compareAdvisorPositions({ project_id: 12, advisor_1_id: '41', advisor_2_id: '41' }),
    { code: 'DISTINCT_ADVISORS_REQUIRED', status: 422 }
  );
  await assert.rejects(
    () =>
      ragServiceMod.compareAdvisorPositions({
        project_id: 12,
        advisor_1_id: '41',
        advisor_2_id: '99',
        valid_advice_ids: authorized.map((a) => a.advice_id),
      }),
    { code: 'INVALID_PROJECT_ADVISOR', status: 403 }
  );

  // 4. Valid comparison sends authoritative IDs and maps source_reference -> source_ref cleanly
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    assert.equal(body.advisor_1_id, '41');
    assert.equal(body.advisor_2_id, '42');
    return createJsonResponse(200, {
      comparison_id: 'CMP-REAL-1',
      advisor_1: { advice_id: 'ADV-41', advisor_name: 'Alice Vance', advice_text: 'Text 1', source_reference: 'MLR Reg 28' },
      advisor_2: { advice_id: 'ADV-42', advisor_name: 'Marcus Reid', advice_text: 'Text 2', source_reference: 'MLR Reg 30' },
      differences: [],
      decision: null,
    });
  };
  const cmp = await ragServiceMod.compareAdvisorPositions({
    project_id: 12,
    advisor_1_id: '41',
    advisor_2_id: '42',
    valid_advice_ids: authorized.map((a) => a.advice_id),
  });
  assert.equal(cmp.advisor_1.source_ref, 'MLR Reg 28');
  assert.equal(cmp.advisor_2.source_ref, 'MLR Reg 30');
});

test('S-1 & S-2: separates genuine session expiration / account deactivation from project-level 403 revocation and prevents redirect loops', async () => {
  // 1. Project authorization revocation 403s must NOT destroy login session or fire auth:unauthorized
  const projectRevocationMessages = [
    'Project authorization revoked or invalid during retrieval.',
    "You are not an active member of project 'PRJ-002'",
    'Project membership is inactive',
    "Project 'PRJ-002' is disabled and cannot execute AI/RAG queries.",
  ];

  for (const msg of projectRevocationMessages) {
    const mocks = installBrowserMocks();
    apiMod.resetAuthTerminationState();
    apiMod.setToken('active-user-jwt');
    mocks.localStorage.setItem('finreg_current_user', JSON.stringify({ email: 'builder@test.io' }));
    globalThis.fetch = async () => createJsonResponse(403, { detail: msg });

    await assert.rejects(
      () => apiMod.apiCall('/projects/2/attachments', 'GET'),
      (err) => {
        assert.equal(err.status, 403);
        const info = apiMod.classifyApiError(err, 'attachment list');
        assert.equal(info.category, 'PROJECT_ACCESS_REVOKED');
        assert.equal(info.requiresAuth, false);
        return true;
      }
    );

    // Login session MUST remain intact
    assert.equal(apiMod.getToken(), 'active-user-jwt');
    assert.ok(mocks.localStorage.getItem('finreg_current_user'));
    assert.equal(mocks.dispatchedEvents.length, 0);
  }

  // 2. Genuine account deactivation 403 terminates session cleanly
  {
    const mocks = installBrowserMocks();
    apiMod.resetAuthTerminationState();
    apiMod.setToken('deact-user-jwt');
    globalThis.fetch = async () => createJsonResponse(403, { detail: 'User account has been deactivated' });

    await assert.rejects(() => apiMod.apiCall('/projects', 'GET'), { status: 403 });
    assert.equal(apiMod.getToken(), null);
    assert.equal(mocks.dispatchedEvents.length, 1);
    assert.equal(mocks.dispatchedEvents[0].detail.reason, 'ACCOUNT_DEACTIVATED');
  }

  // 3. Genuine 401 session expiration fires auth:unauthorized ONCE across concurrent calls and preserves unrelated UI preferences
  {
    const mocks = installBrowserMocks();
    apiMod.resetAuthTerminationState();
    apiMod.setToken('expired-jwt');
    mocks.localStorage.setItem('theme', 'dark');
    mocks.localStorage.setItem('isDarkMode', 'true');
    mocks.localStorage.setItem('finreg_current_user', JSON.stringify({ email: 'u@test.io' }));
    globalThis.fetch = async () => createJsonResponse(401, { detail: 'Invalid or expired authentication token' });

    await Promise.allSettled([
      apiMod.apiCall('/users/me', 'GET'),
      apiMod.apiCall('/projects/1/members', 'GET'),
    ]);

    assert.equal(apiMod.getToken(), null);
    assert.equal(mocks.localStorage.getItem('finreg_current_user'), null);
    assert.equal(mocks.localStorage.getItem('theme'), 'dark');
    assert.equal(mocks.localStorage.getItem('isDarkMode'), 'true');
    assert.equal(mocks.dispatchedEvents.length, 1);
    assert.equal(mocks.dispatchedEvents[0].detail.reason, 'SESSION_EXPIRED');
    assert.ok(mocks.sessionStorage.getItem('auth_session_notice'));
  }

  // 4. Failed /auth/login 401 MUST NOT fire auth:unauthorized or cause a redirect loop
  {
    const mocks = installBrowserMocks();
    apiMod.resetAuthTerminationState();
    globalThis.fetch = async () => createJsonResponse(401, { detail: 'Incorrect password' });
    await assert.rejects(
      () => apiMod.apiCall('/auth/login', 'POST', { email: 'a@b.com', password: 'wrong' }),
      { status: 401 }
    );
    assert.equal(mocks.dispatchedEvents.length, 0);
  }

  // 5. authService.getCurrentUser clears session when /users/me fails with HTTP 401 (no '401' in error text)
  {
    const mocks = installBrowserMocks();
    apiMod.setToken('expired-jwt');
    mocks.localStorage.setItem('finreg_current_user', JSON.stringify({ email: 'u@test.io' }));
    globalThis.fetch = async () => createJsonResponse(401, { detail: 'Invalid or expired authentication token' });
    const me = await authServiceMod.getCurrentUser();
    assert.equal(me, null);
    assert.equal(apiMod.getToken(), null);
  }

  // 6. LoginForm includes controlled auth:unauthorized return-to-login handler
  const loginSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src/components/LoginForm.jsx'), 'utf8');
  assert.ok(loginSrc.includes("addEventListener('auth:unauthorized'"));
  assert.ok(loginSrc.includes("prevStep === 'dashboard' || prevStep === 'advisor-expertise' || prevStep === 'verifying'"));
  const loginHtml = renderToStaticMarkup(React.createElement(loginViewMod.default, { isDarkMode: true }));
  assert.ok(loginHtml.length > 0);
});

test('S-3 & S-4: avoids AI/RAG messages on non-RAG failures and distinguishes HTTP server/gateway errors from real transport network failures', async () => {
  installBrowserMocks();
  apiMod.setToken('valid-jwt');

  // 1. Non-RAG 503 must NOT say "AI/RAG" or "No compliance results were generated"
  const general503 = apiMod.classifyApiError({ status: 503, message: 'Service Unavailable' }, 'attachment list');
  assert.equal(general503.category, 'SERVICE_UNAVAILABLE');
  assert.equal(/ai\/rag|compliance results/i.test(general503.message), false);

  // RAG-domain 503 preserves AI/RAG outage messaging
  const rag503 = ragServiceMod.classifyRagError({ status: 503, message: 'AI offline' });
  assert.equal(rag503.category, 'SERVICE_UNAVAILABLE');
  assert.ok(/AI\/RAG/i.test(rag503.message));

  // 2. HTTP 500 internal error -> SERVER_ERROR (never NETWORK_ERROR, never leaks traceback)
  globalThis.fetch = async () => createJsonResponse(500, { detail: 'Traceback: psycopg OperationalError internal path C:/secret' });
  await assert.rejects(
    () => apiMod.apiCall('/projects', 'GET'),
    (err) => {
      assert.equal(err.status, 500);
      const info = apiMod.classifyApiError(err, 'project list');
      assert.equal(info.category, 'SERVER_ERROR');
      assert.equal(info.message.includes('Traceback'), false);
      assert.equal(info.message.includes('C:/secret'), false);
      return true;
    }
  );

  // 3. HTTP 200 invalid HTML proxy page -> 502 INVALID_JSON_RESPONSE -> GATEWAY_ERROR (not NETWORK_ERROR)
  globalThis.fetch = async () => createInvalidJsonResponse(200);
  await assert.rejects(
    () => apiMod.apiCall('/projects', 'GET'),
    (err) => {
      assert.equal(err.status, 502);
      assert.equal(err.code, 'INVALID_JSON_RESPONSE');
      const info = apiMod.classifyApiError(err, 'project list');
      assert.equal(info.category, 'GATEWAY_ERROR');
      return true;
    }
  );

  // 4. Genuine transport TypeError from fetch -> NETWORK_ERROR with status null
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(
    () => apiMod.apiCall('/projects', 'GET'),
    (err) => {
      assert.equal(err.isNetworkError, true);
      const info = apiMod.classifyApiError(err, 'project list');
      assert.equal(info.category, 'NETWORK_ERROR');
      assert.equal(info.status, null);
      return true;
    }
  );
});

test('S-5: switching active project resets prior query, comparison, errors, reviews, and advisor state without hardcoded project fallback', () => {
  installBrowserMocks();

  // 1. No hardcoded 'PRJ-ABC-001' fallback when activeProject is missing
  assert.equal(ragViewMod.resolveActiveProjectId(null), null);
  assert.equal(ragViewMod.resolveActiveProjectId(undefined), null);
  assert.equal(ragViewMod.resolveActiveProjectId({ project_id: 22, id: 'PRJ-022' }), 22);
  assert.equal(ragViewMod.resolveActiveProjectId({ id: 'PRJ-022' }), 'PRJ-022');

  // 2. Project switch reset state wipes all stale artifacts
  const reset = ragViewMod.createProjectSwitchResetState();
  assert.equal(reset.queryResult, null);
  assert.equal(reset.queryError, null);
  assert.equal(reset.compareResult, null);
  assert.equal(reset.compareError, null);
  assert.deepEqual(reset.humanReviews, []);
  assert.deepEqual(reset.projectAdvices, []);
  assert.equal(reset.projectAdvicesError, null);
  assert.equal(reset.selectedAdvisor1Id, '');
  assert.equal(reset.selectedAdvisor2Id, '');
  assert.equal(reset.selectedReviewForModal, null);
  assert.equal(reset.evidenceActiveSubTab, 'evidence');

  // 3. SSR render with null activeProject renders cleanly without defaulting to PRJ-ABC-001 or ADV-001
  const emptyHtml = renderToStaticMarkup(
    React.createElement(ragViewMod.default, { isDarkMode: true, activeProject: null })
  );
  assert.equal(emptyHtml.includes('PRJ-ABC-001'), false);
  assert.equal(emptyHtml.includes('ADV-001'), false);
  assert.ok(emptyHtml.includes('Public Corpus'));

  // 4. SSR render of Compare workspace renders dynamic project advisor dropdowns without fake hardcoded IDs
  const compareHtml = renderToStaticMarkup(
    React.createElement(ragViewMod.default, {
      isDarkMode: true,
      activeProject: { project_id: 22, name: 'EU Travel Rule Project' },
      initialTabMode: 'compare',
    })
  );
  assert.ok(compareHtml.includes('compare-advisor-1'));
  assert.ok(compareHtml.includes('compare-advisor-2'));
  assert.ok(compareHtml.includes('EU Travel Rule Project'));
  assert.equal(compareHtml.includes('ADV-001'), false);
  assert.equal(compareHtml.includes('ADV-002'), false);
});
