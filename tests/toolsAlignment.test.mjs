import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');

let vite;
let apiMod;
let toolServiceMod;
let toolsViewMod;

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
      return body;
    },
  };
}

function installBrowserMocks() {
  const localStorage = createStorageMock();
  const sessionStorage = createStorageMock();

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
    dispatchEvent() {},
    addEventListener() {},
    removeEventListener() {},
  };

  return { localStorage, sessionStorage };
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
  toolServiceMod = await vite.ssrLoadModule('/src/services/toolService.js');
  toolsViewMod = await vite.ssrLoadModule('/src/components/ToolsView.jsx');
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

test('T-1: getTools calls single /api/v1/tools path and preserves backend results and disclaimer', async () => {
  installBrowserMocks();
  apiMod.setToken('valid-jwt');

  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, method: opts?.method || 'GET' });
    return createJsonResponse(200, [
      {
        id: 'tool-complyadvantage',
        tool_id: 'tool-complyadvantage',
        name: 'ComplyAdvantage',
        provider: 'ComplyAdvantage Ltd',
        category: 'KYC & Screening',
        short_description: 'Real-time AML screening.',
        full_description: 'Full description.',
        use_cases: ['Sanctions screening'],
        jurisdictions: ['UK FCA'],
        official_url: 'https://complyadvantage.com',
        source_reference: 'Vendor Docs',
        last_checked_date: '10 November 2026',
        review_status: 'Reviewed for listing',
        limitations_notes: 'Check entity tier.',
        connection_type: 'directory_only',
      },
    ]);
  };

  const result = await toolServiceMod.getTools({ search: 'AML', category: 'KYC & Screening' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.match(calls[0].url, /\/api\/v1\/tools\?/);
  assert.doesNotMatch(calls[0].url, /\/api\/v1\/api\/v1/);
  assert.equal(result.length, 1);
  assert.equal(result[0].tool_id, 'tool-complyadvantage');
  assert.match(result[0].disclaimer, /Directory listing only/i);
});

test('T-2: getProjectTools throws backend 404/403 error cleanly instead of returning hardcoded fallback tools', async () => {
  installBrowserMocks();
  apiMod.setToken('valid-jwt');

  globalThis.fetch = async (url) => {
    assert.match(url, /\/api\/v1\/projects\/PRJ-965E96\/tools$/);
    return createJsonResponse(404, { detail: 'Not Found' });
  };

  await assert.rejects(
    () => toolServiceMod.getProjectTools('PRJ-965E96'),
    (err) => err && err.status === 404 && /Not Found/i.test(err.message)
  );
});

test('T-3: add/update/remove project tools hit canonical endpoints without writing client-side localStorage audit logs', async () => {
  const { localStorage } = installBrowserMocks();
  apiMod.setToken('valid-jwt');

  const requests = [];
  globalThis.fetch = async (url, opts) => {
    const method = opts?.method || 'GET';
    const body = opts?.body ? JSON.parse(opts.body) : null;
    requests.push({ url, method, body });

    if (method === 'POST') {
      return createJsonResponse(201, {
        id: 'tool-complyadvantage',
        tool_id: 'tool-complyadvantage',
        project_id: 6,
        project_code: 'PRJ-965E96',
        name: 'ComplyAdvantage',
        usage_status: 'CONSIDERED',
        notes: 'Initial note',
      });
    }
    if (method === 'PATCH') {
      return createJsonResponse(200, {
        id: 'tool-complyadvantage',
        tool_id: 'tool-complyadvantage',
        project_id: 6,
        project_code: 'PRJ-965E96',
        name: 'ComplyAdvantage',
        usage_status: 'USED',
        notes: 'Updated note',
      });
    }
    if (method === 'DELETE') {
      return createJsonResponse(200, {
        success: true,
        project_id: 6,
        project_code: 'PRJ-965E96',
        tool_id: 'tool-complyadvantage',
        tool_name: 'ComplyAdvantage',
        message: 'Removed',
      });
    }
    return createJsonResponse(200, []);
  };

  const added = await toolServiceMod.addProjectTool(
    'PRJ-965E96',
    'tool-complyadvantage',
    'builder@test.local',
    'Initial note',
    'CONSIDERED'
  );
  assert.equal(added.usage_status, 'CONSIDERED');
  assert.equal(added.notes, 'Initial note');

  const updated = await toolServiceMod.updateProjectTool('PRJ-965E96', 'tool-complyadvantage', {
    notes: 'Updated note',
    usage_status: 'USED',
  });
  assert.equal(updated.usage_status, 'USED');
  assert.equal(updated.notes, 'Updated note');

  const removed = await toolServiceMod.removeProjectTool('PRJ-965E96', 'tool-complyadvantage');
  assert.equal(removed.success, true);

  assert.equal(requests.length, 3);
  assert.match(requests[0].url, /\/api\/v1\/projects\/PRJ-965E96\/tools$/);
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].body.usage_status, 'CONSIDERED');
  assert.match(requests[1].url, /\/api\/v1\/projects\/PRJ-965E96\/tools\/tool-complyadvantage$/);
  assert.equal(requests[1].method, 'PATCH');
  assert.equal(requests[1].body.notes, 'Updated note');
  assert.match(requests[2].url, /\/api\/v1\/projects\/PRJ-965E96\/tools\/tool-complyadvantage$/);
  assert.equal(requests[2].method, 'DELETE');

  // Verify no fake client-side admin audit entries were stored in localStorage
  assert.equal(localStorage.getItem('finreg_admin_audit_logs'), null);
});

test('T-4: addProjectTool rejects cleanly on 409 Conflict instead of masking failure', async () => {
  installBrowserMocks();
  apiMod.setToken('valid-jwt');

  globalThis.fetch = async () =>
    createJsonResponse(409, { detail: "Tool 'ComplyAdvantage' is already recorded for project 'PRJ-965E96'." });

  await assert.rejects(
    () => toolServiceMod.addProjectTool('PRJ-965E96', 'tool-complyadvantage'),
    (err) => err && err.status === 409 && /already recorded/i.test(err.message)
  );
});

test('T-5: ToolsView renders Trusted Tools header and directory disclaimer cleanly in SSR', () => {
  const ToolsView = toolsViewMod.default;
  const html = renderToStaticMarkup(
    React.createElement(ToolsView, {
      isDarkMode: true,
      activeProject: { id: 6, project_id: 6, project_code: 'PRJ-965E96', name: 'UK AML', status: 'ACTIVE' },
      projects: [{ id: 6, project_id: 6, project_code: 'PRJ-965E96', name: 'UK AML', status: 'ACTIVE' }],
      currentUser: { email: 'builder@test.local', full_name: 'Builder User' },
    })
  );
  assert.match(html, /Trusted Tools &amp; Software/);
  assert.match(html, /directory entries/i);
  assert.match(html, /without transmitting project data/i);
  assert.match(html, /My Used Tools/);
});
