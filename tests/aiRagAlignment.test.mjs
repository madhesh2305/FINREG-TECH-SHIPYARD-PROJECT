import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import { createServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');

function installStorageMocks() {
  const store = new Map();
  const storage = {
    get length() { return store.size; },
    key: (i) => Array.from(store.keys())[i] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  globalThis.localStorage = storage;
  globalThis.sessionStorage = storage;
  globalThis.window = {
    location: { origin: 'http://127.0.0.1:5173' },
    navigator: { onLine: true },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };
  storage.setItem('finreg_auth_token', 'test-jwt-token');
}

function createJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

let vite;
let ragServiceMod;

test.before(async () => {
  installStorageMocks();
  vite = await createServer({
    root: FRONTEND_ROOT,
    server: { middlewareMode: true },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  ragServiceMod = await vite.ssrLoadModule('/src/services/ragService.js');
});

test.after(async () => {
  if (vite) {
    await vite.close();
  }
});

test('Alignment-1: submitRegulatoryQuery forwards context.scope=tenant_only cleanly and enriches corpus_source + tenant_id', async () => {
  installStorageMocks();
  const seenRequests = [];

  globalThis.fetch = async (url, init = {}) => {
    seenRequests.push({
      url: String(url),
      method: init.method || 'GET',
      body: init.body ? JSON.parse(init.body) : null,
    });
    return createJsonResponse(200, {
      request_id: 'REQ-ALIGN-1',
      status: 'GROUNDED',
      grounded: true,
      answer: 'Tenant SOP requires dual MLRO sign-off.',
      retrieved_evidence: [
        {
          chunk_id: 'PRIV-10-C01',
          record_id: '10',
          project_id: 'PRJ-FCFBA0',
          text: 'Dual MLRO sign-off applies.',
          is_approved_for_rag: true,
        },
        {
          chunk_id: 'UK-03-R001-C01',
          record_id: 'UK-03-R001',
          project_id: null,
          text: 'Bribery Act Section 7 defence.',
          is_approved_for_rag: true,
        },
      ],
      citations: [
        {
          chunk_id: 'PRIV-10-C01',
          record_id: '10',
          project_id: 'PRJ-FCFBA0',
          is_approved_for_rag: true,
        },
      ],
      provenance: [
        {
          chunk_id: 'UK-03-R001-C01',
          record_id: 'UK-03-R001',
          project_id: null,
          is_approved_for_rag: true,
        },
      ],
      conflicts: [],
      metadata: { requires_human_review: false },
    });
  };

  const res = await ragServiceMod.submitRegulatoryQuery({
    project_id: 'PRJ-FCFBA0',
    query: 'What does our MLRO SOP say?',
    scope: 'tenant_only',
  });

  assert.equal(seenRequests[0].method, 'POST');
  assert.ok(seenRequests[0].url.endsWith('/query'));
  assert.equal(seenRequests[0].body.context.scope, 'tenant_only');
  assert.equal(res.retrieved_evidence[0].corpus_source, 'TENANT_PRIVATE');
  assert.equal(res.retrieved_evidence[0].tenant_id, 'PRJ-FCFBA0');
  assert.equal(res.retrieved_evidence[1].corpus_source, 'PUBLIC_SHARED');
  assert.equal(res.retrieved_evidence[1].tenant_id, null);
  assert.equal(res.citations[0].corpus_source, 'TENANT_PRIVATE');
  assert.equal(res.provenance[0].corpus_source, 'PUBLIC_SHARED');
});

test('Alignment-2: getHumanReviews & resolveHumanReview support public HRQ proxy alongside project ConflictGap', async () => {
  installStorageMocks();
  const seenCalls = [];

  globalThis.fetch = async (url, init = {}) => {
    seenCalls.push({
      url: String(url),
      method: init.method || 'GET',
      body: init.body ? JSON.parse(init.body) : null,
    });
    if (String(url).includes('/human-reviews?public_only=true')) {
      return createJsonResponse(200, [
        { review_id: 'HRQ-PUB001', project_id: null, status: 'OPEN', occurrence_count: 2 },
      ]);
    }
    if (String(url).endsWith('/human-reviews/HRQ-PUB001')) {
      return createJsonResponse(200, {
        review_id: 'HRQ-PUB001',
        project_id: null,
        status: 'RESOLVED',
      });
    }
    return createJsonResponse(200, []);
  };

  const pubReviews = await ragServiceMod.getHumanReviews(null, { publicOnly: true });
  assert.equal(pubReviews.length, 1);
  assert.equal(pubReviews[0].review_id, 'HRQ-PUB001');
  assert.ok(seenCalls[0].url.endsWith('/human-reviews?public_only=true'));

  const resolvedPub = await ragServiceMod.resolveHumanReview(
    null,
    'HRQ-PUB001',
    'APPROVED',
    'Verified against canonical text',
  );
  assert.equal(resolvedPub.status, 'RESOLVED');
  assert.equal(seenCalls[1].method, 'PATCH');
  assert.ok(seenCalls[1].url.endsWith('/human-reviews/HRQ-PUB001'));

  await assert.rejects(
    () => ragServiceMod.resolveHumanReview(null, 77, 'APPROVED', 'Missing project'),
    /Project ID and Review ID are required/i,
  );
});

test('Alignment-3: AiRagFindingsView source passes scope on query submission and renders corpus badges', async () => {
  const jsxSrc = await fs.readFile(
    path.join(FRONTEND_ROOT, 'src', 'components', 'AiRagFindingsView.jsx'),
    'utf8',
  );
  assert.ok(jsxSrc.includes("scope: useTenantScope ? 'tenant_only' : 'public_only'"));
  assert.ok(jsxSrc.includes('TENANT_PRIVATE'));
  assert.ok(jsxSrc.includes('PUBLIC_SHARED'));
  assert.ok(jsxSrc.includes('getHumanReviews(null, { publicOnly: true, throwOnError: true })'));
  assert.ok(jsxSrc.includes('CONFLICTING_EVIDENCE'));
  assert.ok(jsxSrc.includes('renderHumanReviewList'));
  assert.equal(jsxSrc.match(/VIEW 3: DEDICATED HUMAN REVIEW QUEUE/g)?.length || 0, 1);
  assert.equal(jsxSrc.match(/Compliance Officer Determination:/g)?.length || 0, 1);
});

test('Alignment-4: Merged Harshini UI components load cleanly and preserve Stage 3 security boundaries', async () => {
  installStorageMocks();
  globalThis.fetch = async () => createJsonResponse(503, { detail: 'Service unavailable' });

  await assert.rejects(
    () => ragServiceMod.getHumanReviews(null, { publicOnly: true, throwOnError: true }),
    /Service unavailable/i,
  );

  const authSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src', 'services', 'authService.js'), 'utf8');
  assert.equal(authSrc.includes('session_token_${'), false);

  const loginSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src', 'components', 'LoginForm.jsx'), 'utf8');
  assert.equal(loginSrc.match(/value="Administrator"/g)?.length || 0, 1);
  const signupSection = loginSrc.slice(loginSrc.indexOf('Public Signup Role'));
  assert.equal(signupSection.includes('value="Administrator"'), false);

  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');

  const viewPaths = [
    '/src/components/AdviceDecisionsView.jsx',
    '/src/components/ToolsView.jsx',
    '/src/components/AdvisorsExpertsView.jsx',
    '/src/components/AdvisorAdviceView.jsx',
    '/src/components/AdvisorDashboardView.jsx',
    '/src/components/AiRagFindingsView.jsx',
  ];
  for (const modPath of viewPaths) {
    const mod = await vite.ssrLoadModule(modPath);
    const html = renderToStaticMarkup(
      React.createElement(mod.default, {
        isDarkMode: true,
        activeProject: null,
        currentUser: { name: 'Tester', email: 't@example.com', role: 'USER' },
      }),
    );
    assert.ok(html.length > 0, `Expected non-empty SSR render for ${modPath}`);
  }
});
