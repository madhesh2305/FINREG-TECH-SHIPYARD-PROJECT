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

function createStorageMock() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key(idx) {
      return Array.from(store.keys())[idx] ?? null;
    },
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
  };
}

function installBrowserMocks() {
  const localStorage = createStorageMock();
  const sessionStorage = createStorageMock();
  const dispatchedEvents = [];

  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  globalThis.window = {
    location: { origin: 'https://shipyard.cyveraid.com' },
    navigator: { onLine: true },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: (ev) => {
      dispatchedEvents.push(ev);
      return true;
    },
  };
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };

  return { localStorage, sessionStorage, dispatchedEvents };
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
let projectServiceMod;
let advisorServiceMod;
let adminServiceMod;
let authServiceMod;
let apiMod;
let regViewMod;
let advisorAdviceViewMod;
let advisorDashboardViewMod;
let loginViewMod;

test.before(async () => {
  installBrowserMocks();
  vite = await createServer({
    root: FRONTEND_ROOT,
    server: { middlewareMode: true },
    appType: 'custom',
    optimizeDeps: { disabled: true },
  });
  apiMod = await vite.ssrLoadModule('/src/services/api.js');
  projectServiceMod = await vite.ssrLoadModule('/src/services/projectService.js');
  advisorServiceMod = await vite.ssrLoadModule('/src/services/advisorService.js');
  adminServiceMod = await vite.ssrLoadModule('/src/services/adminService.js');
  authServiceMod = await vite.ssrLoadModule('/src/services/authService.js');
  regViewMod = await vite.ssrLoadModule('/src/components/RegulatorySupportView.jsx');
  advisorAdviceViewMod = await vite.ssrLoadModule('/src/components/AdvisorAdviceView.jsx');
  advisorDashboardViewMod = await vite.ssrLoadModule('/src/components/AdvisorDashboardView.jsx');
  loginViewMod = await vite.ssrLoadModule('/src/components/LoginForm.jsx');
});

test.after(async () => {
  if (vite) {
    await vite.close();
  }
});

test('Handoff-1: resolveProjectId preserves UAT project codes (PRJ-4F46B1) instead of extracting regex digits', () => {
  assert.equal(projectServiceMod.resolveProjectId('PRJ-4F46B1'), 'PRJ-4F46B1');
  assert.equal(projectServiceMod.resolveProjectId('PRJ-ABC-001'), 'PRJ-ABC-001');
  assert.equal(projectServiceMod.resolveProjectId('12'), 12);
  assert.equal(projectServiceMod.resolveProjectId(7), 7);
  assert.equal(
    projectServiceMod.resolveProjectId({ id: 'PRJ-4F46B1', project_code: 'PRJ-4F46B1' }),
    'PRJ-4F46B1'
  );
  assert.equal(
    projectServiceMod.resolveProjectId({ id: 'PRJ-4F46B1', numeric_project_id: 9, project_id: 9 }),
    9
  );
});

test('Handoff-2: submitProjectAdvice & getProjectAdvice reject failures/missing IDs without Date.now or localStorage simulation', async () => {
  const mocks = installBrowserMocks();
  mocks.localStorage.setItem('authToken', 'jwt.test.token');
  mocks.localStorage.setItem(
    'finreg_project_advice_PRJ-4F46B1',
    JSON.stringify([{ advice_id: 1796039046065, title: 'Ghost local record' }])
  );

  // 1. 403 Forbidden from backend -> rejects cleanly and writes NO fake record
  globalThis.fetch = async (url, cfg) => {
    assert.ok(url.endsWith('/projects/PRJ-4F46B1/advice'), `Unexpected project routing: ${url}`);
    if (cfg.method === 'POST') {
      return createJsonResponse(403, { detail: 'You are not an active member of this project' });
    }
    if (cfg.method === 'GET') {
      return createJsonResponse(503, { detail: 'Database unavailable' });
    }
    throw new Error('Unexpected method');
  };

  await assert.rejects(
    () =>
      advisorServiceMod.submitProjectAdvice('PRJ-4F46B1', {
        title: 'UAT Advice',
        advice_text: 'Detailed review text.',
        recommendation: 'Implement controls.',
      }),
    /not an active member/i
  );
  assert.equal(mocks.localStorage.getItem('finreg_advisor_reviews'), null);

  await assert.rejects(() => advisorServiceMod.getProjectAdvice('PRJ-4F46B1'), /Database unavailable/i);

  // 2. Backend returns object without valid advice_id -> rejects instead of inventing Date.now()
  globalThis.fetch = async () => createJsonResponse(200, { status: 'ok' });
  await assert.rejects(
    () =>
      advisorServiceMod.submitProjectAdvice('PRJ-4F46B1', {
        title: 'UAT Advice',
        advice_text: 'Detailed review text.',
        recommendation: 'Implement controls.',
      }),
    /persisted advice id/i
  );

  // 3. Valid backend advice_id succeeds cleanly
  globalThis.fetch = async () =>
    createJsonResponse(201, { advice_id: 42, project_id: 9, title: 'UAT Advice', advice_status: 'SUBMITTED' });
  const created = await advisorServiceMod.submitProjectAdvice('PRJ-4F46B1', {
    title: 'UAT Advice',
    advice_text: 'Detailed review text.',
    recommendation: 'Implement controls.',
  });
  assert.equal(created.advice_id, 42);
});

test('Handoff-3: acceptAdvisorInvitation & getProjectAdvisorInvitations propagate backend errors honestly', async () => {
  const mocks = installBrowserMocks();
  mocks.localStorage.setItem('authToken', 'jwt.advisor');

  globalThis.fetch = async (url, cfg) => {
    if (cfg.method === 'POST' && url.includes('/accept')) {
      return createJsonResponse(404, { detail: 'Invitation not found' });
    }
    if (cfg.method === 'GET' && url.includes('/advisor-invitations')) {
      return createJsonResponse(403, { detail: 'Action requires project service role: OWNER' });
    }
    throw new Error(`Unexpected ${cfg.method} ${url}`);
  };

  await assert.rejects(
    () => advisorServiceMod.acceptAdvisorInvitation('PRJ-4F46B1', 99),
    /Invitation not found/i
  );

  await assert.rejects(
    () => advisorServiceMod.getProjectAdvisorInvitations('PRJ-4F46B1'),
    /OWNER/i
  );
});

test('Handoff-4: loginUser rejects invalid/offline requests cleanly and logoutUser sends Bearer token once', async () => {
  const mocks = installBrowserMocks();

  // 1. Invalid password -> rejects cleanly with NO fake session_token
  globalThis.fetch = async () => createJsonResponse(401, { detail: 'Invalid email or password' });
  await assert.rejects(
    () => authServiceMod.loginUser('builder@gmail.com', 'wrongpass', 'BUILDER'),
    /Invalid email or password/i
  );
  assert.equal(mocks.localStorage.getItem('authToken'), null);

  // 2. Offline login attempt -> rejects cleanly with NO fake session_token
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(
    () => authServiceMod.loginUser('doomsday@gmail.com', 'password123', 'ADVISOR'),
    /Failed to fetch/i
  );
  assert.equal(mocks.localStorage.getItem('authToken'), null);

  // 3. Concurrent duplicate logout calls send only ONE POST /auth/logout WITH captured Bearer token
  mocks.localStorage.setItem('authToken', 'eyJ.valid.jwt');
  mocks.localStorage.setItem('token', 'eyJ.valid.jwt');
  const logoutCalls = [];
  globalThis.fetch = async (url, cfg) => {
    logoutCalls.push({ url, method: cfg.method, auth: cfg.headers?.Authorization });
    await new Promise((r) => setTimeout(r, 15));
    return createJsonResponse(200, { status: 'success' });
  };

  await Promise.all([authServiceMod.logoutUser(), authServiceMod.logoutUser()]);
  assert.equal(logoutCalls.length, 1);
  assert.ok(logoutCalls[0].url.endsWith('/auth/logout'));
  assert.equal(logoutCalls[0].auth, 'Bearer eyJ.valid.jwt');
  assert.equal(mocks.localStorage.getItem('authToken'), null);
});

test('Handoff-5: Admin services call /admin/roles and propagate errors without synthetic/seeded defaults', async () => {
  const mocks = installBrowserMocks();
  mocks.localStorage.setItem('authToken', 'jwt.admin');

  let calledUrls = [];
  globalThis.fetch = async (url) => {
    calledUrls.push(url);
    return createJsonResponse(401, { detail: 'Admin authentication required' });
  };

  await assert.rejects(() => adminServiceMod.getRolesPermissions(), /Admin authentication required/i);
  assert.ok(calledUrls.some((u) => u.endsWith('/admin/roles')));
  assert.equal(calledUrls.some((u) => u.includes('roles-permissions')), false);

  await assert.rejects(() => adminServiceMod.getAdminStats(), /Admin authentication required/i);
  await assert.rejects(() => adminServiceMod.getAdminUsers(), /Admin authentication required/i);
  await assert.rejects(() => adminServiceMod.getAdminAuditEvents(), /Admin authentication required/i);
});

test('Handoff-6: European Union filter matches both EU and European Union jurisdiction strings', () => {
  assert.equal(regViewMod.matchesJurisdictionFilter('European Union', 'EU'), true);
  assert.equal(regViewMod.matchesJurisdictionFilter('European Union', 'European Union'), true);
  assert.equal(regViewMod.matchesJurisdictionFilter('European Union', 'UK / EU'), true);
  assert.equal(regViewMod.matchesJurisdictionFilter('European Union', 'UK'), false);
  assert.equal(regViewMod.matchesJurisdictionFilter('United Kingdom', 'UK'), true);
  assert.equal(regViewMod.matchesJurisdictionFilter('Global / International', 'International'), true);
});

test('Handoff-7: UI sources and SSR remove hardcoded UAT project fallbacks, dummy dates/names, and credential autofills', async () => {
  const adviceViewSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src/components/AdvisorAdviceView.jsx'), 'utf8');
  const advDashSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src/components/AdvisorDashboardView.jsx'), 'utf8');
  const loginSrc = await fs.readFile(path.join(FRONTEND_ROOT, 'src/components/LoginForm.jsx'), 'utf8');

  assert.equal(adviceViewSrc.includes('PRJ-4F46B1'), false);
  assert.equal(advDashSrc.includes('Robert Downey'), false);
  assert.equal(advDashSrc.includes('doomsday@gmail.com'), false);
  assert.equal(advDashSrc.includes('22 Sep 2026'), false);
  assert.equal(advDashSrc.includes('Northbank Financial'), false);
  assert.equal(loginSrc.includes('Password123!'), false);
  assert.equal(loginSrc.includes('KEY-ADMIN-01'), false);

  const html = renderToStaticMarkup(
    React.createElement(advisorAdviceViewMod.default, { isDarkMode: true, activeProject: null })
  );
  assert.ok(html.includes('Advisor Advice'));
  assert.ok(apiMod.BASE_URL.includes('/api/v1'));
});
