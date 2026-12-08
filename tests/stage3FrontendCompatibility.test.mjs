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
let regServiceMod;
let adminServiceMod;
let projectServiceMod;
let ragViewMod;
let regViewMod;
let dashViewMod;
let adminViewMod;
let authServiceMod;
let auditViewMod;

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

function createJsonResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        const match = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
        return match ? headers[match] : 'application/json';
      },
    },
    async json() {
      if (body instanceof Error) throw body;
      return body;
    },
    async blob() {
      return new Blob([JSON.stringify(body)], { type: 'application/json' });
    },
  };
}

function createBlobResponse(status, content, headers = {}) {
  const blobObj = new Blob([content], { type: headers['content-type'] || 'application/pdf' });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        const match = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
        return match ? headers[match] : null;
      },
    },
    async blob() {
      return blobObj;
    },
    async json() {
      throw new Error('Not JSON');
    },
  };
}

function installBrowserMocks() {
  const localStorage = createStorageMock();
  const sessionStorage = createStorageMock();
  const dispatchedEvents = [];
  const windowOpenCalls = [];
  const clickedDownloads = [];
  const revokedUrls = [];

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  class MockFormData {
    constructor() {
      this.entriesList = [];
    }
    append(k, v) {
      this.entriesList.push([k, v]);
    }
    get(k) {
      const hit = this.entriesList.find(([key]) => key === k);
      return hit ? hit[1] : null;
    }
  }

  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  globalThis.CustomEvent = MockCustomEvent;
  globalThis.FormData = MockFormData;
  globalThis.window = {
    dispatchEvent(evt) {
      dispatchedEvents.push(evt);
    },
    open(url, target, features) {
      windowOpenCalls.push({ url, target, features });
      return {};
    },
  };
  globalThis.document = {
    createElement(tag) {
      const el = {
        tag,
        href: '',
        download: '',
        click() {
          clickedDownloads.push({ href: el.href, download: el.download });
        },
      };
      return el;
    },
    body: {
      appendChild() {},
      removeChild() {},
    },
  };
  URL.createObjectURL = () => 'blob:mock-object-url';
  URL.revokeObjectURL = (u) => {
    revokedUrls.push(u);
  };

  return {
    localStorage,
    sessionStorage,
    dispatchedEvents,
    windowOpenCalls,
    clickedDownloads,
    revokedUrls,
  };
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
  regServiceMod = await vite.ssrLoadModule('/src/services/regulatoryService.js');
  adminServiceMod = await vite.ssrLoadModule('/src/services/adminService.js');
  projectServiceMod = await vite.ssrLoadModule('/src/services/projectService.js');
  ragViewMod = await vite.ssrLoadModule('/src/components/AiRagFindingsView.jsx');
  regViewMod = await vite.ssrLoadModule('/src/components/RegulatorySupportView.jsx');
  dashViewMod = await vite.ssrLoadModule('/src/components/DashboardView.jsx');
  adminViewMod = await vite.ssrLoadModule('/src/components/AdminDashboardView.jsx');
  authServiceMod = await vite.ssrLoadModule('/src/services/authService.js');
  auditViewMod = await vite.ssrLoadModule('/src/components/AuditTrailView.jsx');
});

test.after(async () => {
  if (vite) {
    await vite.close();
  }
});

test.beforeEach(() => {
  apiMod.clearApiCache();
});

test('RAG Query & Compare: preserves authoritative success payloads without synthetic defaults', async () => {
  const mocks = installBrowserMocks();
  apiMod.setToken('valid-jwt-token');

  const calls = [];
  globalThis.fetch = async (url, config) => {
    calls.push({ url, config });
    if (url.endsWith('/query')) {
      return createJsonResponse(200, {
        request_id: 'req_1',
        query: 'What is CDD timing?',
        status: 'GROUNDED',
        grounded: true,
        answer: 'CDD must be completed before establishing a business relationship under MLR 2017 Reg 28.',
        gap: null,
        retrieved_evidence: [
          {
            chunk_id: 'c-1',
            regulation: 'MLR 2017',
            section_article: 'Reg 28',
            text: 'CDD before business relationship.',
            is_approved_for_rag: false,
            similarity_score: 0.91,
          },
        ],
        citations: [
          {
            citation_id: 'CIT-c-1',
            formatted_citation: '[c-1 | RR-1 | MLR 2017 | Reg 28]',
            is_approved_for_rag: false,
          },
        ],
        provenance: [
          {
            record_id: 'RR-1',
            chunk_id: 'c-1',
            regulation: 'MLR 2017',
            section_article: 'Reg 28',
            is_approved_for_rag: false,
          },
        ],
        conflicts: [],
        metadata: { retrieved_count: 1, approved_evidence_count: 0, citation_count: 1, conflict_count: 0 },
      });
    }
    if (url.endsWith('/compare')) {
      return createJsonResponse(200, {
        comparison_id: 'CMP-LIVE-42',
        project_id: 7,
        topic: 'CDD Timing',
        conflict_status: 'CONFLICT_DETECTED',
        similarity_score: 41.2,
        advisor_1: { advice_id: 'ADV-10', advisor_name: 'Alice Advisor', advice_text: 'Complete before onboarding.' },
        advisor_2: { advice_id: 'ADV-20', advisor_name: 'Bob Advisor', advice_text: 'Verify within 5 days.' },
        rationale: 'Direct conflict in verification timing window.',
        statutory_precedence: 'MLR 2017 Regulation 30',
        reconciliation_recommendation: 'Adopt stricter pre-onboarding rule.',
      });
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const queryRes = await ragServiceMod.submitRegulatoryQuery({ project_id: 7, query: 'What is CDD timing?' });
  assert.equal(queryRes.status, 'GROUNDED');
  assert.equal(queryRes.grounded, true);
  assert.equal(queryRes.retrieved_evidence.length, 1);
  assert.equal(queryRes.citations.length, 1);

  const cmpRes = await ragServiceMod.compareAdvisorPositions({
    project_id: 7,
    advisor_1_id: 'ADV-10',
    advisor_2_id: 'ADV-20',
    topic: 'CDD Timing',
  });
  assert.equal(cmpRes.comparison_id, 'CMP-LIVE-42');
  assert.equal(cmpRes.conflict_status, 'CONFLICT_DETECTED');
  assert.equal(cmpRes.similarity_score, 41.2);
  assert.equal(cmpRes.advisor_1.advisor_name, 'Alice Advisor');
  assert.equal(cmpRes.statutory_precedence, 'MLR 2017 Regulation 30');
  assert.equal(mocks.dispatchedEvents.length, 0);
  assert.equal(calls[1].config.headers.Authorization, 'Bearer valid-jwt-token');
});

test('RAG Query & Compare: rejects incomplete 200 payloads and never returns fabricated fallback compliance data on failure', async () => {
  installBrowserMocks();
  apiMod.setToken('valid-jwt-token');

  // 1. Incomplete 200 OK payload on /compare must throw rather than filling 'MATERIAL_ALIGNMENT' or 88.5
  globalThis.fetch = async () => createJsonResponse(200, {});
  await assert.rejects(
    () =>
      ragServiceMod.compareAdvisorPositions({
        project_id: 1,
        advisor_1_id: 'ADV-10',
        advisor_2_id: 'ADV-20',
        topic: 'UK Bribery Act',
      }),
    (err) => {
      assert.equal(err.code, 'INCOMPLETE_RAG_RESPONSE');
      assert.equal(err.status, 502);
      return true;
    }
  );

  // 2. Incomplete 200 OK payload on /query must throw cleanly
  await assert.rejects(
    () => ragServiceMod.submitRegulatoryQuery({ project_id: 1, query: 'MLR 2017?' }),
    (err) => {
      assert.equal(err.code, 'INCOMPLETE_RAG_RESPONSE');
      assert.equal(err.status, 502);
      return true;
    }
  );

  // 3. Hard 503 outage must throw, NEVER return synthetic Vance Legal / 88.5 / MATERIAL_ALIGNMENT
  globalThis.fetch = async () => createJsonResponse(503, { detail: 'AI microservice unavailable' });
  await assert.rejects(
    () =>
      ragServiceMod.compareAdvisorPositions({
        project_id: 1,
        advisor_1_id: 'ADV-10',
        advisor_2_id: 'ADV-20',
        topic: 'UK Bribery Act',
      }),
    (err) => {
      assert.equal(err.status, 503);
      assert.equal(ragServiceMod.classifyRagError(err).category, 'SERVICE_UNAVAILABLE');
      return true;
    }
  );

  // 4. Verify source file itself contains zero fabricated fallback strings
  const ragSource = await fs.readFile(path.join(FRONTEND_ROOT, 'src/services/ragService.js'), 'utf8');
  assert.equal(ragSource.includes('Vance Legal LLP'), false);
  assert.equal(ragSource.includes('MoJ Bribery Guidance'), false);
  assert.equal(ragSource.includes('88.5'), false);
  assert.equal(ragSource.includes('MATERIAL_ALIGNMENT'), false);
});

test('HTTP & Network Error Classification: 401, 403, 404, 409, 422, 503 and network errors map accurately', async () => {
  // 401 Unauthorized -> clears token & dispatches auth:unauthorized
  {
    const mocks = installBrowserMocks();
    apiMod.setToken('expired-jwt');
    globalThis.localStorage.setItem('currentUser', '{"email":"u@test.io"}');
    globalThis.fetch = async () => createJsonResponse(401, { detail: 'Token expired' });

    await assert.rejects(
      () => ragServiceMod.submitRegulatoryQuery({ project_id: null, query: 'SYSC 6.1' }),
      (err) => {
        assert.equal(err.status, 401);
        const info = ragServiceMod.classifyRagError(err);
        assert.equal(info.category, 'AUTH_REQUIRED');
        assert.equal(info.requiresAuth, true);
        return true;
      }
    );
    assert.equal(mocks.localStorage.getItem('authToken'), null);
    assert.equal(mocks.localStorage.getItem('currentUser'), null);
    assert.equal(mocks.dispatchedEvents.length, 1);
    assert.equal(mocks.dispatchedEvents[0].detail.status, 401);
  }

  // 403 Forbidden (permission denied, non-deactivated) -> keeps session, maps ACCESS_DENIED
  {
    const mocks = installBrowserMocks();
    apiMod.setToken('valid-jwt');
    globalThis.fetch = async () => createJsonResponse(403, { detail: 'Project membership required' });

    await assert.rejects(
      () => ragServiceMod.submitRegulatoryQuery({ project_id: 999, query: 'Tenant secret' }),
      (err) => {
        assert.equal(err.status, 403);
        const info = ragServiceMod.classifyRagError(err);
        assert.equal(info.category, 'ACCESS_DENIED');
        assert.equal(info.retryable, false);
        return true;
      }
    );
    assert.equal(mocks.dispatchedEvents.length, 0);
  }

  // 404 Not Found
  {
    const info404 = apiMod.classifyApiError({ status: 404, message: 'Not found' });
    assert.equal(info404.category, 'NOT_FOUND');
    assert.equal(info404.status, 404);
  }

  // 409 Conflict (AUTHORIZATION_STATE_CHANGED / AUTHZ_GRANT_CACHE_MISS)
  {
    installBrowserMocks();
    apiMod.setToken('valid-jwt');
    globalThis.fetch = async () => createJsonResponse(409, { detail: 'AUTHORIZATION_STATE_CHANGED: membership revoked' });

    await assert.rejects(
      () =>
        ragServiceMod.compareAdvisorPositions({
          project_id: 2,
          advisor_1_id: '10',
          advisor_2_id: '20',
          topic: 'AML',
        }),
      (err) => {
        assert.equal(err.status, 409);
        const info = ragServiceMod.classifyRagError(err);
        assert.equal(info.category, 'AUTHZ_CONFLICT');
        assert.equal(info.requiresRefresh, true);
        assert.equal(info.retryable, true);
        return true;
      }
    );
  }

  // 422 Authorized Doc Limit Exceeded & generic validation error
  {
    installBrowserMocks();
    apiMod.setToken('valid-jwt');
    globalThis.fetch = async () =>
      createJsonResponse(422, { detail: { code: 'AUTHORIZED_DOC_LIMIT_EXCEEDED', message: 'Max 200 docs exceeded' } });

    await assert.rejects(
      () => ragServiceMod.submitRegulatoryQuery({ project_id: 2, query: 'AML' }),
      (err) => {
        assert.equal(err.status, 422);
        const info = ragServiceMod.classifyRagError(err);
        assert.equal(info.category, 'DOC_LIMIT_EXCEEDED');
        return true;
      }
    );

    const generic422 = ragServiceMod.classifyRagError({ status: 422, message: 'Field validation error' });
    assert.equal(generic422.category, 'VALIDATION_ERROR');
  }

  // Network error (TypeError: Failed to fetch)
  {
    installBrowserMocks();
    apiMod.setToken('valid-jwt');
    globalThis.fetch = async () => {
      throw new TypeError('Failed to fetch');
    };

    await assert.rejects(
      () => ragServiceMod.submitRegulatoryQuery({ project_id: null, query: 'MLR 2017' }),
      (err) => {
        assert.equal(err.isNetworkError, true);
        const info = ragServiceMod.classifyRagError(err);
        assert.equal(info.category, 'NETWORK_ERROR');
        assert.equal(info.retryable, true);
        return true;
      }
    );
  }
});

test('Authenticated Regulatory & Attachment Downloads: sends Bearer token, blocks external credential leaks, and handles expired sessions', async () => {
  // 1. Successful Bearer download from relative protected path & Content-Disposition parsing
  {
    const mocks = installBrowserMocks();
    apiMod.setToken('bearer-reg-123');
    let seenUrl = null;
    let seenAuth = null;

    globalThis.fetch = async (url, opts) => {
      seenUrl = url;
      seenAuth = opts?.headers?.Authorization;
      return createBlobResponse(200, '%PDF-1.4\n...', {
        'content-type': 'application/pdf',
        'content-disposition': 'attachment; filename="fca-sysc-6.pdf"',
      });
    };

    const res = await regServiceMod.downloadRegulatorySourceDocument(
      { sourceId: 12, documentDownloadUrl: '/api/v1/regulatory/sources/12/document' },
      'fallback.pdf'
    );
    assert.equal(seenUrl, 'http://localhost:8000/api/v1/regulatory/sources/12/document');
    assert.equal(seenAuth, 'Bearer bearer-reg-123');
    assert.equal(res.filename, 'fca-sysc-6.pdf');
    assert.equal(mocks.clickedDownloads.length, 1);
    assert.equal(mocks.clickedDownloads[0].download, 'fca-sysc-6.pdf');
  }

  // 2. Admin wrapper shares protected resolution & supports openInNewTab
  {
    const mocks = installBrowserMocks();
    apiMod.setToken('admin-jwt');
    globalThis.fetch = async () =>
      createBlobResponse(200, '%PDF-1.4', { 'content-disposition': "inline; filename*=UTF-8''eu%20travel%20rule.pdf" });

    const res = await adminServiceMod.downloadAdminRegulatorySourceDocument('SRC-007', 'default.pdf', { openInNewTab: true });
    assert.equal(res.filename, 'eu travel rule.pdf');
    assert.equal(mocks.windowOpenCalls.length, 1);
    assert.equal(mocks.windowOpenCalls[0].target, '_blank');
  }

  // 3. Rejects external https:// or protocol-relative URLs BEFORE fetch so JWT never leaks externally
  {
    installBrowserMocks();
    apiMod.setToken('secret-jwt');
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      throw new Error('Should not have fetched external URL with Bearer token');
    };

    assert.throws(() => apiMod.resolveProtectedDownloadUrl('https://www.handbook.fca.org.uk/rule.pdf'), {
      code: 'UNSAFE_DOWNLOAD_URL',
    });
    assert.throws(() => apiMod.resolveProtectedDownloadUrl('//evil.example/payload.pdf'), {
      code: 'UNSAFE_DOWNLOAD_URL',
    });
    assert.equal(fetchCalled, false);
  }

  // 4. Expired session during download (401) -> clears token & dispatches auth:unauthorized
  {
    const mocks = installBrowserMocks();
    apiMod.setToken('expired-jwt');
    globalThis.fetch = async () => createJsonResponse(401, { detail: 'Session expired' });

    await assert.rejects(
      () => apiMod.downloadAuthenticatedFile('/regulatory/sources/5/document', 'doc.pdf'),
      (err) => {
        assert.equal(err.status, 401);
        return true;
      }
    );
    assert.equal(mocks.localStorage.getItem('authToken'), null);
    assert.equal(mocks.dispatchedEvents.length, 1);
  }

  // 5. Missing document (404 EXTERNAL_LINK_ONLY) propagates cleanly
  {
    installBrowserMocks();
    apiMod.setToken('valid-jwt');
    globalThis.fetch = async () => createJsonResponse(404, { detail: 'No stored PDF document for source 9' });

    await assert.rejects(
      () => regServiceMod.downloadRegulatorySourceDocument(9, 'source.pdf'),
      (err) => {
        assert.equal(err.status, 404);
        assert.equal(apiMod.classifyApiError(err).category, 'NOT_FOUND');
        return true;
      }
    );
  }

  assert.equal(
    apiMod.parseContentDispositionFilename('attachment; filename="../../etc/evil.pdf"', 'safe.pdf'),
    'evil.pdf'
  );
  assert.equal(regServiceMod.resolveRegulatoryDownloadPath('REQ-015'), '/regulatory/sources/15/document');
});

test('Project Attachments: no synthetic localStorage merge, explicit visibility/lifecycle semantics, and backward-compatible upload/delete', async () => {
  const mocks = installBrowserMocks();
  apiMod.setToken('builder-jwt');

  // Plant a synthetic localStorage attachment entry to prove getProjectAttachments ignores it completely
  mocks.localStorage.setItem(
    'finreg_project_attachments_1',
    JSON.stringify([{ attachment_id: 'att-999999', original_filename: 'fake-local.pdf', category: 'ADVISORY_REFERENCE' }])
  );

  let uploadedCategory = null;
  globalThis.fetch = async (url, config) => {
    if ((url.endsWith('/projects/1/attachments') || url.endsWith('/projects/PRJ-ABC-001/attachments')) && config.method === 'GET') {
      return createJsonResponse(200, [
        {
          attachment_id: 101,
          project_id: 1,
          original_filename: 'policy.pdf',
          category: 'ADVISORY_REFERENCE',
          status: 'VERIFIED',
          created_at: '2026-11-30T10:00:00Z',
        },
        {
          attachment_id: 102,
          project_id: 1,
          original_filename: 'private-notes.pdf',
          category: 'USER_PRIVATE',
          activation_state: 'STAGING',
        },
        {
          attachment_id: 103,
          project_id: 1,
          original_filename: 'indexed-rulebook.pdf',
          category: 'ADVISORY_REFERENCE',
          activation_state: 'ACTIVE',
        },
      ]);
    }
    if ((url.endsWith('/projects/1/attachments') || url.endsWith('/projects/PRJ-ABC-001/attachments')) && config.method === 'POST') {
      uploadedCategory = config.body.get('category');
      return createJsonResponse(201, {
        attachment_id: 104,
        project_id: 1,
        original_filename: 'new-upload.pdf',
        category: uploadedCategory,
        created_at: '2026-11-30T12:00:00Z',
      });
    }
    if ((url.endsWith('/projects/1/attachments/104') || url.endsWith('/projects/PRJ-ABC-001/attachments/104')) && config.method === 'DELETE') {
      return createJsonResponse(204, null);
    }
    throw new Error(`Unexpected call ${config?.method} ${url}`);
  };

  // List returns authoritative backend docs ONLY (never fake-local.pdf / att-999999)
  const list = await projectServiceMod.getProjectAttachments('PRJ-ABC-001');
  assert.equal(list.length, 3);
  assert.equal(list.some((d) => String(d.attachment_id).startsWith('att-')), false);

  // Uploaded file without activation_state shows 'Not yet indexed' (NOT searchable)
  assert.equal(list[0].visibility, 'PROJECT_SHARED');
  assert.equal(list[0].lifecycle.state, 'NOT_YET_INDEXED');
  assert.equal(list[0].lifecycle.label, 'Not yet indexed');
  assert.equal(list[0].lifecycle.searchable, false);

  // USER_PRIVATE + STAGING stays private and not searchable
  assert.equal(list[1].visibility, 'USER_PRIVATE');
  assert.equal(list[1].lifecycle.state, 'STAGING');
  assert.equal(list[1].lifecycle.searchable, false);

  // Explicit ACTIVE alone enables searchable badge
  assert.equal(list[2].visibility, 'PROJECT_SHARED');
  assert.equal(list[2].lifecycle.state, 'ACTIVE');
  assert.equal(list[2].lifecycle.label, 'ACTIVE · Searchable');
  assert.equal(list[2].lifecycle.searchable, true);

  // Default upload preserves ADVISORY_REFERENCE -> PROJECT_SHARED and stays "Not yet indexed" when backend omits state
  const fakeFile = { name: 'new-upload.pdf', size: 1024 };
  const uploaded = await projectServiceMod.uploadProjectAttachment('PRJ-ABC-001', fakeFile);
  assert.equal(uploadedCategory, 'ADVISORY_REFERENCE');
  assert.equal(uploaded.attachment_id, 104);
  assert.equal(uploaded.visibility, 'PROJECT_SHARED');
  assert.equal(uploaded.lifecycle.label, 'Not yet indexed');

  // Upload returning ACTIVE synchronously reports ACTIVE · Searchable in upload toast across lifecycle states
  {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (url, config) => {
      if ((url.endsWith('/projects/1/attachments') || url.endsWith('/projects/PRJ-ABC-001/attachments')) && config.method === 'POST') {
        return createJsonResponse(201, {
          attachment_id: 105,
          project_id: 1,
          original_filename: 'active-policy.pdf',
          category: 'ADVISORY_REFERENCE',
          activation_state: 'ACTIVE',
          indexing_status: 'ACTIVE',
          chunk_count: 2,
          visibility: 'PROJECT_SHARED',
        });
      }
      return prevFetch(url, config);
    };
    const activeUploaded = await projectServiceMod.uploadProjectAttachment('PRJ-ABC-001', { name: 'active-policy.pdf', size: 2048 });
    globalThis.fetch = prevFetch;
    assert.equal(activeUploaded.lifecycle.state, 'ACTIVE');
    assert.equal(activeUploaded.lifecycle.label, 'ACTIVE · Searchable');
    assert.equal(activeUploaded.is_searchable, true);
  }

  // Synthetic IDs are rejected for delete, download & open
  await assert.rejects(() => projectServiceMod.deleteProjectAttachment(1, 'att-999999'), { code: 'SYNTHETIC_ATTACHMENT_ID' });
  await assert.rejects(() => projectServiceMod.downloadProjectAttachment(1, 'att-999999', 'fake.pdf'), { code: 'SYNTHETIC_ATTACHMENT_ID' });
  await assert.rejects(() => projectServiceMod.openProjectAttachment(1, 'att-999999', 'fake.pdf'), { code: 'SYNTHETIC_ATTACHMENT_ID' });

  // Authenticated openProjectAttachment fetches Blob with Bearer header and opens in new tab
  {
    let seenAuth = null;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (url, config) => {
      if (url.endsWith('/projects/1/attachments/103') || url.endsWith('/projects/PRJ-ABC-001/attachments/103')) {
        seenAuth = config?.headers?.Authorization || null;
        return createBlobResponse(200, '%PDF-1.4\n%test', { 'content-type': 'application/pdf' });
      }
      return prevFetch(url, config);
    };
    const opened = await projectServiceMod.openProjectAttachment('PRJ-ABC-001', 103, 'indexed-rulebook.pdf');
    globalThis.fetch = prevFetch;
    assert.equal(seenAuth, 'Bearer builder-jwt');
    assert.ok(opened.size > 0);
    assert.equal(mocks.windowOpenCalls.at(-1)?.target, '_blank');
  }

  // Valid backend delete succeeds
  const delRes = await projectServiceMod.deleteProjectAttachment('PRJ-ABC-001', 104);
  assert.equal(delRes.success, true);

  // Synthetic record lifecycle safety helper
  assert.equal(projectServiceMod.isSyntheticAttachmentId('att-12345'), true);
  assert.equal(projectServiceMod.isSyntheticAttachmentId(42), false);
  const synNorm = projectServiceMod.normalizeAttachmentRecord({ attachment_id: 'att-12345', activation_state: 'ACTIVE' });
  assert.equal(synNorm.lifecycle.searchable, false);
  assert.equal(projectServiceMod.deriveAttachmentVisibility('PRIVATE_NOTES'), 'USER_PRIVATE');
  assert.equal(projectServiceMod.getAttachmentLifecycleInfo({ attachment_id: 5, activation_state: 'RECOVERY_PENDING' }).searchable, false);

  // Backend failure on getProjectAttachments must reject rather than returning localStorage phantom files
  apiMod.clearApiCache();
  globalThis.fetch = async () => createJsonResponse(503, { detail: 'Database temporarily unreachable' });
  await assert.rejects(() => projectServiceMod.getProjectAttachments(1), { status: 503 });
});

test('JSX Views SSR Integration: renders RagErrorAlert states, RegulatorySupportView external links, DashboardView, and AdminDashboardView without synthetic offline claims', async () => {
  installBrowserMocks();

  // 1. Render RagErrorAlert across 401, 403, 404, 409, 422, 503, network error
  for (const rawErr of [
    { status: 401, message: 'Unauthorized' },
    { status: 403, message: 'Forbidden' },
    { status: 404, message: 'Missing' },
    { status: 409, message: 'AUTHORIZATION_STATE_CHANGED' },
    { status: 422, code: 'AUTHORIZED_DOC_LIMIT_EXCEEDED', message: 'Limit hit' },
    { status: 503, message: 'RAG offline' },
    { isNetworkError: true, message: 'Failed to fetch' },
  ]) {
    const classified = ragServiceMod.classifyRagError(rawErr);
    const html = renderToStaticMarkup(
      React.createElement(ragViewMod.RagErrorAlert, {
        error: classified,
        onRetry: () => {},
        retryLabel: 'Retry Action',
      })
    );
    assert.ok(html.includes(classified.title));
    assert.ok(html.includes(classified.category));
    if (classified.retryable) {
      assert.ok(html.includes('Retry Action'));
    } else {
      assert.equal(html.includes('Retry Action'), false);
    }
  }

  // 2. Render full AiRagFindingsView and verify grounded-unapproved vs insufficient-evidence notice & DEF-27 guard
  const ragViewHtml = renderToStaticMarkup(
    React.createElement(ragViewMod.default, { isDarkMode: true, activeProject: { id: 1, name: 'Test Project' } })
  );
  assert.equal(ragViewHtml.includes('fall back to local cached evidence'), false);
  assert.ok(ragViewHtml.includes('Regulatory Query Workspace'));

  const groundedUnapprovedNotice = ragViewMod.getGovernanceReviewNotice({
    status: 'GROUNDED',
    grounded: true,
    answer: 'Extracted quote from project PDF.',
    retrieved_evidence: [{ chunk_id: '3:1:P001-C001', is_approved_for_rag: false }],
    metadata: { approved_evidence_count: 0, requires_human_review: true },
  });
  assert.equal(groundedUnapprovedNotice.variant, 'UNAPPROVED_GROUNDED');
  assert.ok(groundedUnapprovedNotice.title.includes('Evidence retrieved from unapproved / project documents'));
  assert.equal(groundedUnapprovedNotice.title.includes('Insufficient approved evidence'), false);

  const insufficientNotice = ragViewMod.getGovernanceReviewNotice({
    status: 'INSUFFICIENT_EVIDENCE',
    grounded: false,
    retrieved_evidence: [],
    metadata: { approved_evidence_count: 0, requires_human_review: true },
  });
  assert.equal(insufficientNotice.variant, 'INSUFFICIENT_EVIDENCE');
  assert.ok(insufficientNotice.title.includes('Insufficient approved evidence'));

  assert.equal(
    ragViewMod.getGovernanceReviewNotice({
      status: 'GROUNDED',
      grounded: true,
      retrieved_evidence: [{ chunk_id: 'C1', is_approved_for_rag: true }],
      metadata: { approved_evidence_count: 1, requires_human_review: false },
    }),
    null
  );

  // Verify DEF-27 keeps synthesized answer hidden when requires_human_review=true & preserves Pending SME badges
  const ragViewSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src/components/AiRagFindingsView.jsx'), 'utf8');
  assert.ok(ragViewSrc.includes("!queryResult.metadata?.requires_human_review && queryResult.answer"));
  assert.ok(ragViewSrc.includes('Pending SME validation'));
  assert.ok(ragViewSrc.includes('Pending SME Review'));

  // Verify upload toast formatting across ACTIVE, STAGING, RECOVERY_PENDING, NOT_YET_INDEXED
  for (const [state, expectedLabel] of [
    ['ACTIVE', 'ACTIVE · Searchable'],
    ['STAGING', 'STAGING · Indexing in progress'],
    ['RECOVERY_PENDING', 'RECOVERY_PENDING · Not searchable'],
    [null, 'Not yet indexed'],
  ]) {
    const norm = projectServiceMod.normalizeAttachmentRecord({
      attachment_id: 501,
      original_filename: 'sample.pdf',
      ...(state ? { activation_state: state } : {}),
    });
    const toast = dashViewMod.formatAttachmentUploadToast(norm, 'sample.pdf');
    assert.ok(toast.includes(expectedLabel), `Expected toast "${toast}" to contain "${expectedLabel}"`);
  }

  // 3. Render RegulatorySupportView (live-only initial state without hardcoded offline seed rows)
  const regHtml = renderToStaticMarkup(React.createElement(regViewMod.default, { isDarkMode: true }));
  assert.ok(regHtml.includes('Regulatory Support'));
  assert.ok(regHtml.includes('100% Provenance Verified'));

  const regSource = await fs.readFile(path.join(FRONTEND_ROOT, 'src/components/RegulatorySupportView.jsx'), 'utf8');
  assert.ok(regSource.includes('RegulatorySourceModal'));
  assert.ok(regSource.includes('downloadRegulatorySourceDocument'));
  assert.ok(regSource.includes('target="_blank"'));
  assert.ok(regSource.includes('rel="noopener noreferrer"'));
  assert.ok(regSource.includes('Download Protected PDF'));

  // 4. Render DashboardView & AdminDashboardView cleanly
  const dashHtml = renderToStaticMarkup(
    React.createElement(dashViewMod.default, { isDarkMode: true, currentUser: { name: 'Builder', email: 'b@t.io', role: 'USER' } })
  );
  assert.ok(dashHtml.includes('Dashboard') || dashHtml.includes('FinReg'));

  const adminHtml = renderToStaticMarkup(
    React.createElement(adminViewMod.default, { isDarkMode: true, currentUser: { name: 'Admin', email: 'a@t.io', role: 'ADMIN' } })
  );
  assert.ok(adminHtml.includes('Admin') || adminHtml.includes('Regulatory'));

  // 5. Render ProjectDocumentsSection across visibility, lifecycle states, error alert & synthetic disabling
  const docsHtml = renderToStaticMarkup(
    React.createElement(dashViewMod.ProjectDocumentsSection, {
      uploadDocCategory: 'ADVISORY_REFERENCE',
      onChangeUploadCategory: () => {},
      isUploadingDoc: false,
      fileInputRef: { current: null },
      onUploadFile: () => {},
      attachmentLoadError: apiMod.classifyApiError({ status: 403, message: 'Forbidden' }, 'attachment list'),
      projectAttachments: [
        projectServiceMod.normalizeAttachmentRecord({
          attachment_id: 201,
          original_filename: 'uploaded-unindexed.pdf',
          category: 'ADVISORY_REFERENCE',
        }),
        projectServiceMod.normalizeAttachmentRecord({
          attachment_id: 202,
          original_filename: 'staging-private.pdf',
          category: 'USER_PRIVATE',
          activation_state: 'STAGING',
        }),
        projectServiceMod.normalizeAttachmentRecord({
          attachment_id: 203,
          original_filename: 'active-shared.pdf',
          category: 'ADVISORY_REFERENCE',
          activation_state: 'ACTIVE',
        }),
        projectServiceMod.normalizeAttachmentRecord({
          attachment_id: 'att-777',
          original_filename: 'synthetic-phantom.pdf',
          category: 'ADVISORY_REFERENCE',
          activation_state: 'ACTIVE',
        }),
      ],
      downloadingDocId: null,
      deletingDocId: null,
      onDownloadAttachment: () => {},
      onRemoveAttachment: () => {},
    })
  );
  assert.ok(docsHtml.includes('Access Denied'));
  assert.ok(docsHtml.includes('Open PDF'));
  assert.ok(docsHtml.includes('PROJECT_SHARED'));
  assert.ok(docsHtml.includes('USER_PRIVATE'));
  assert.ok(docsHtml.includes('Not yet indexed'));
  assert.ok(docsHtml.includes('STAGING · Indexing in progress'));
  assert.ok(docsHtml.includes('ACTIVE · Searchable'));
  assert.ok(docsHtml.includes('Not persisted on backend · Not indexed'));
  assert.ok(docsHtml.includes('value="ADVISORY_REFERENCE"'));
  assert.ok(docsHtml.includes('value="USER_PRIVATE"'));

  // 6. Render RegulatorySourceModal for protected PDF + external URL vs external-only vs error
  const modalBothHtml = renderToStaticMarkup(
    React.createElement(regViewMod.RegulatorySourceModal, {
      isOpen: true,
      requirement: {
        id: 'REQ-010',
        source: 'FCA Handbook',
        reference: 'SYSC 6.1.1R',
        authority: 'FCA',
        documentName: 'fca-sysc6.pdf',
        hasStoredDocument: true,
        documentDownloadUrl: '/api/v1/regulatory/sources/10/document',
        officialSource: 'https://www.handbook.fca.org.uk/handbook/SYSC/6/1.html',
      },
      onClose: () => {},
      isDownloading: false,
      downloadError: apiMod.classifyApiError({ status: 404, message: 'Missing' }, 'download'),
      onDownloadProtected: () => {},
    })
  );
  assert.ok(modalBothHtml.includes('Download Protected PDF'));
  assert.ok(modalBothHtml.includes('Open Official Source'));
  assert.ok(modalBothHtml.includes('https://www.handbook.fca.org.uk/handbook/SYSC/6/1.html'));
  assert.ok(modalBothHtml.includes('Resource Not Found'));

  const modalExternalOnlyHtml = renderToStaticMarkup(
    React.createElement(regViewMod.RegulatorySourceModal, {
      isOpen: true,
      requirement: {
        id: 'REQ-011',
        source: 'EBA',
        reference: 'Art 4',
        authority: 'EBA',
        hasStoredDocument: false,
        officialSource: 'https://eur-lex.europa.eu/eli/reg/2023/1113/oj',
      },
      onClose: () => {},
    })
  );
  assert.equal(modalExternalOnlyHtml.includes('Download Protected PDF'), false);
  assert.ok(modalExternalOnlyHtml.includes('Open Official Source'));

  // 7. Verify Harshini d737407 AdviceDecisionsView & ReadinessView render cleanly without project=1 fallback
  const decisionsViewMod = await vite.ssrLoadModule('/src/components/AdviceDecisionsView.jsx');
  const readinessViewMod = await vite.ssrLoadModule('/src/components/ReadinessView.jsx');
  const decHtml = renderToStaticMarkup(React.createElement(decisionsViewMod.default, { isDarkMode: true, activeProject: null }));
  const rdyHtml = renderToStaticMarkup(React.createElement(readinessViewMod.default, { isDarkMode: true, activeProject: null }));
  assert.ok(decHtml.length > 0 && rdyHtml.length > 0);
  const [decSrc, rdySrc] = await Promise.all([
    fs.readFile(path.join(FRONTEND_ROOT, 'src/components/AdviceDecisionsView.jsx'), 'utf8'),
    fs.readFile(path.join(FRONTEND_ROOT, 'src/components/ReadinessView.jsx'), 'utf8'),
  ]);
  assert.equal(/activeProject\?\.project_id\s*\|\|\s*1\b/.test(decSrc), false);
  assert.equal(/activeProject\?\.project_id\s*\|\|\s*1\b/.test(rdySrc), false);
});

test('Human Review ConflictGap contract and tri-state omitted approval metadata preservation', async () => {
  const mocks = installBrowserMocks();
  apiMod.setToken('valid-jwt');
  const patchCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    patchCalls.push({ url, method: init.method, body: JSON.parse(init.body || '{}') });
    return createJsonResponse(200, { conflict_gap_id: 77, review_status: patchCalls.at(-1).body.review_status });
  };

  // 1. Resolve ConflictGap object using backend conflict_gap_id + APPROVED/REJECTED -> RESOLVED/DISMISSED
  await ragServiceMod.resolveHumanReview(
    12,
    { conflict_gap_id: 77, review_status: 'OPEN', title: 'Evidence Gap: MLR' },
    'APPROVED',
    'Verified by SME'
  );
  assert.equal(patchCalls[0].method, 'PATCH');
  assert.ok(patchCalls[0].url.endsWith('/projects/12/human-reviews/77'));
  assert.equal(patchCalls[0].body.review_status, 'RESOLVED');

  await ragServiceMod.resolveHumanReview(12, { conflict_gap_id: 78 }, 'REJECTED', 'Insufficient');
  assert.ok(patchCalls[1].url.endsWith('/projects/12/human-reviews/78'));
  assert.equal(patchCalls[1].body.review_status, 'DISMISSED');

  // 2. Omitted is_approved_for_rag stays null with approval_state='METADATA_OMITTED', never coerced to false
  const omittedNorm = ragServiceMod.normalizeRagQueryResponse({
    status: 'GROUNDED',
    grounded: true,
    retrieved_evidence: [{ chunk_id: 'C-OMIT', text: 'Excerpt without approval flag.' }],
    citations: [{ citation_id: 'CIT-OMIT', chunk_id: 'C-OMIT', regulation: 'MLR 2017' }],
    provenance: [{ record_id: 'R-OMIT', chunk_id: 'C-OMIT' }],
    conflicts: [],
    metadata: { approval_state: 'METADATA_OMITTED', requires_human_review: true },
  });
  assert.equal(omittedNorm.retrieved_evidence[0].is_approved_for_rag, null);
  assert.equal(omittedNorm.retrieved_evidence[0].approval_state, 'METADATA_OMITTED');
  assert.equal(omittedNorm.citations[0].is_approved_for_rag, null);
  assert.equal(omittedNorm.provenance[0].approval_state, 'METADATA_OMITTED');

  // 3. Provenance UI must not default missing validation_status to VALIDATED
  const ragViewSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src/components/AiRagFindingsView.jsx'), 'utf8');
  assert.equal(ragViewSrc.includes("p.validation_status || 'VALIDATED'"), false);
  assert.ok(ragViewSrc.includes('Pending verification (approval metadata omitted)'));
});

test('Error Handling Regression: Gateway vs Port 8001 distinction, non-401 Admin banner, AuditTrail loop fix, and fake token purge', async () => {
  // 1. AiRagFindingsView distinguishes Gateway Port 8000 unreachable vs AI Microservice 8001 / 503 vs 401
  const gwDownBanner = ragViewMod.getRagHealthBannerMeta({
    isOnline: false,
    gatewayOnline: false,
    errorCategory: 'NETWORK_ERROR',
    error: 'Backend API server (port 8000) is offline or unreachable.',
  });
  assert.ok(gwDownBanner.title.includes('Port 8000'));
  assert.equal(gwDownBanner.title.includes('Port 8001'), false);

  const ragDownBanner = ragViewMod.getRagHealthBannerMeta({
    isOnline: false,
    gatewayOnline: true,
    errorCategory: 'SERVICE_UNAVAILABLE',
    statusCode: 503,
  });
  assert.ok(ragDownBanner.title.includes('Port 8001'));

  const authDownBanner = ragViewMod.getRagHealthBannerMeta({
    isOnline: false,
    gatewayOnline: true,
    errorCategory: 'AUTH_REQUIRED',
    errorTitle: 'Authentication Required',
    error: 'Session expired',
  });
  assert.equal(authDownBanner.pillText, 'Authentication Required (401)');

  // 2. AdminDashboardView uses classified adminApiError (not hardcoded HTTP 401 notice for Failed to fetch)
  const adminSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src/components/AdminDashboardView.jsx'), 'utf8');
  assert.equal(adminSrc.includes('Admin API Authentication Notice (HTTP 401 Unauthorized)'), false);
  assert.equal(adminSrc.includes('Showing local prototype data until live backend authentication succeeds'), false);
  assert.ok(adminSrc.includes("adminApiError.title || 'Admin Service Error'"));

  const netErr = apiMod.classifyApiError(new TypeError('Failed to fetch'), 'admin user directory');
  assert.equal(netErr.status, null);
  assert.equal(netErr.title.includes('401'), false);

  // 3. AuditTrailView avoids inline default [] prop inside useEffect and renders cleanly in SSR
  const auditHtml = renderToStaticMarkup(React.createElement(auditViewMod.default, { isDarkMode: true }));
  assert.ok(auditHtml.includes('Audit Trail'));
  const auditSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src/components/AuditTrailView.jsx'), 'utf8');
  assert.ok(auditSrc.includes('const EMPTY_EVENTS = []'));
  assert.ok(auditSrc.includes('events = EMPTY_EVENTS'));

  // 4. authService.getCurrentUser purges leftover synthetic session_token_* tokens
  const mocks = installBrowserMocks();
  apiMod.setToken('session_token_legacy_offline_admin');
  mocks.localStorage.setItem('finreg_current_user', JSON.stringify({ email: 'plmo@local', role: 'ADMIN' }));
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return createJsonResponse(200, {});
  };
  const restored = await authServiceMod.getCurrentUser();
  assert.equal(restored, null);
  assert.equal(fetchCalled, false);
  assert.equal(apiMod.getToken(), null);
  assert.equal(mocks.localStorage.getItem('finreg_current_user'), null);
});

test('DEF-39 Regression: Nested RegulatoryRequirementResponse.source object never renders raw React object child', async () => {
  const nestedApiRequirement = {
    requirement_id: 42,
    requirement_code: 'AMLD-EU-01',
    requirement_title: 'Customer Due Diligence Thresholds',
    applicability_status: 'APPLICABLE',
    requirement_status: 'OPEN',
    applicability_notes: 'Mandatory for European Union AML/CTF flows.',
    jurisdiction: null,
    source_id: 9,
    source_title: null,
    source: {
      id: 9,
      source_code: 'EU-AMLD6',
      source_title: 'EU 6th Anti-Money Laundering Directive',
      issuing_authority: 'European Parliament',
      jurisdiction: 'European Union',
      validation_status: 'APPROVED',
    },
  };

  const normalized = dashViewMod.normalizeMappedRequirement(nestedApiRequirement, 0, 'European Union');
  assert.equal(normalized.reqCode, 'AMLD-EU-01');
  assert.equal(normalized.reqTitle, 'Customer Due Diligence Thresholds');
  assert.equal(normalized.reqSource, 'EU 6th Anti-Money Laundering Directive');
  assert.equal(normalized.reqJurisdiction, 'European Union');
  assert.equal(normalized.reqAppStatus, 'APPLICABLE');
  assert.equal(normalized.reqStatus, 'OPEN');
  assert.equal(normalized.reqNotes, 'Mandatory for European Union AML/CTF flows.');
  for (const field of ['reqCode', 'reqTitle', 'reqSource', 'reqJurisdiction', 'reqAppStatus', 'reqStatus', 'reqNotes']) {
    assert.equal(typeof normalized[field], 'string');
  }

  // Fallback when source only provides issuing_authority without source_title
  const fallbackAuthority = dashViewMod.normalizeMappedRequirement(
    {
      code: 'EBA-02',
      title: 'Outsourcing Guidelines',
      source: { issuing_authority: 'EBA' },
    },
    1,
    'United Kingdom'
  );
  assert.equal(fallbackAuthority.reqSource, 'EBA');
  assert.equal(fallbackAuthority.reqJurisdiction, 'United Kingdom');

  // Verify DashboardView gates background /attachments calls to Project Details -> Documents
  const dashSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src/components/DashboardView.jsx'), 'utf8');
  assert.ok(dashSrc.includes("activeTab !== 'Project Details' || projectSubTab !== 'Documents'"));
  assert.ok(dashSrc.includes('normalizeMappedRequirement(req, idx, selectedProject?.jurisdiction)'));
});
