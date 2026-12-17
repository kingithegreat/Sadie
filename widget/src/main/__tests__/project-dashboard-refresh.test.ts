/** @jest-environment node */
/**
 * Mocked integration test for the Project Dashboard Refresh: real credential
 * store (in-memory secret backend), real parsers and orchestrator, fake HTTP
 * for GitHub / Google / live URLs, fake git. All secrets are dummy values
 * starting with "dummy-". Also covers the IPC handlers and the cache guard.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-dash-'));
const mockHandlers = new Map<string, (...a: any[]) => any>();
jest.mock('electron', () => ({
  app: { getPath: () => mockDir, isPackaged: false, getVersion: () => '0.0.0-test' },
  ipcMain: { handle: (ch: string, fn: any) => mockHandlers.set(ch, fn), on: jest.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
}));

import { createCredentialStore, setCredentialStoreForTests, type CredentialStore } from '../automation-credentials';
import { refreshDashboard } from '../project-dashboard/refresh';
import { DashboardFiles, assertNoSecrets, defaultSettings, sanitiseSettings } from '../project-dashboard/settings';
import { registerProjectDashboardHandlers, setDashboardFilesForTests, DASHBOARD_CHANNELS } from '../project-dashboard/ipc';
import type { HttpGet, HttpResponse } from '../project-dashboard/http';
import type { DashboardSettings } from '../project-dashboard/types';

const GH_TOKEN = 'dummy-gh-token-1234567890';
const G_REFRESH = 'dummy-google-refresh-abcdef';
const G_SECRET = 'dummy-google-client-secret-xyz';
const G_ACCESS = 'dummy-google-access-qwerty123';
const ALL_SECRETS = [GH_TOKEN, G_REFRESH, G_SECRET, G_ACCESS];

const fx = (n: string) => fs.readFileSync(path.join(__dirname, 'fixtures', 'project-dashboard', n), 'utf8');
const b64 = (s: string) => Buffer.from(s).toString('base64');
const json = (status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse => ({ status, headers: { 'x-ratelimit-remaining': '4999', ...headers }, body: JSON.stringify(body) });

interface Call { url: string; method: string; auth?: string }

function makeStore(dir: string, opts: { github?: boolean; google?: boolean } = {}): CredentialStore {
  const mem = new Map<string, string>();
  const store = createCredentialStore({ filePath: path.join(dir, `creds-${Math.random()}.json`), secrets: { load: id => mem.get(id), save: (id, v) => { if (v === undefined) mem.delete(id); else mem.set(id, v); } } });
  if (opts.github) store.save({ name: 'GitHub', kind: 'generic', n8nType: 'githubApi', genericFields: [{ key: 'accessToken', secret: true }], secrets: { accessToken: GH_TOKEN } });
  if (opts.google) store.save({ name: 'Google Drive', kind: 'generic', n8nType: 'googleDriveOAuth2Api', genericFields: [{ key: 'clientId', secret: false }, { key: 'clientSecret', secret: true }, { key: 'refreshToken', secret: true }], fields: { clientId: 'dummy-client-id.apps.googleusercontent.com' }, secrets: { clientSecret: G_SECRET, refreshToken: G_REFRESH } });
  return store;
}

type Hub = 'ok' | 'missing' | 'invalid';
function makeHttp(o: { hub: Hub; ghStatus?: number } = { hub: 'ok' }) {
  const calls: Call[] = [];
  const http: HttpGet = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', auth: init.headers?.Authorization });
    const u = new URL(url);
    if (u.host === 'api.github.com') {
      if (o.ghStatus) return json(o.ghStatus, { message: 'Bad credentials' });
      const p = u.pathname;
      if (p === '/repos/example/aden-hub/contents/projects.yaml') {
        if (o.hub === 'missing') return json(404, { message: 'Not Found' });
        return json(200, { type: 'file', size: 100, content: b64(o.hub === 'invalid' ? 'projects:\n  - id: a\n\tname: tab' : fx('projects.yaml')) });
      }
      if (p === '/repos/example/aden-hub/contents/WAITING_ON_ADEN.md') return json(200, { type: 'file', size: 100, content: b64(fx('WAITING_ON_ADEN.md')) });
      if (p === '/user/repos' || p === '/users/example/repos') {
        return json(200, [
          { full_name: 'example/widget-factory', html_url: 'https://github.com/example/widget-factory', default_branch: 'main', open_issues_count: 3, pushed_at: '2026-12-14T00:00:00Z' },
          { full_name: 'example/gizmo-radio', html_url: 'https://github.com/example/gizmo-radio', default_branch: 'main', open_issues_count: 0, pushed_at: '2026-12-12T00:00:00Z' },
          { full_name: 'example/side-quest', html_url: 'https://github.com/example/side-quest', default_branch: 'main', open_issues_count: 1, pushed_at: '2026-12-13T00:00:00Z', private: true },
          { full_name: 'example/old-thing', html_url: 'https://github.com/example/old-thing', default_branch: 'main', open_issues_count: 0, pushed_at: '2025-01-01T00:00:00Z' },
        ]);
      }
      let m = /^\/repos\/example\/([^/]+)\/commits\/main$/.exec(p);
      if (m) return json(200, { sha: `${m[1]}-head-sha`, html_url: 'u', commit: { message: `latest on ${m[1]}`, committer: { date: m[1] === 'gizmo-radio' ? '2026-11-01T00:00:00Z' : '2026-12-14T00:00:00Z' } } });
      m = /^\/repos\/example\/([^/]+)\/pulls$/.exec(p);
      if (m) return json(200, m[1] === 'widget-factory'
        ? [{ number: 12, title: 'Settings page', html_url: 'https://github.com/example/widget-factory/pull/12', draft: true, head: { sha: 'pr12' }, user: { login: 'commit-cat' } },
           { number: 13, title: 'Ready one', html_url: 'https://github.com/example/widget-factory/pull/13', draft: false, head: { sha: 'pr13' } }]
        : []);
      m = /^\/repos\/example\/([^/]+)\/commits\/([^/]+)\/check-runs$/.exec(p);
      if (m) return json(200, { check_runs: [{ status: 'completed', conclusion: m[2] === 'side-quest-head-sha' ? 'failure' : 'success' }] });
      m = /^\/repos\/example\/([^/]+)\/commits\/([^/]+)\/status$/.exec(p);
      if (m) return json(200, { statuses: [] });
      return json(404, { message: 'Not Found' });
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      expect(init.method).toBe('POST');
      return { status: 200, headers: {}, body: JSON.stringify({ access_token: G_ACCESS }) };
    }
    if (u.host === 'www.googleapis.com') {
      if (u.pathname === '/drive/v3/files') return { status: 200, headers: {}, body: JSON.stringify({ files: [{ id: 'docid0123456789012345678', name: 'Synthetic Plan', modifiedTime: '2026-12-10T00:00:00Z' }] }) };
      if (u.pathname.endsWith('/export')) return { status: 200, headers: {}, body: fx('plan-doc.txt') };
    }
    if (url === 'https://widget.example.com') return { status: 200, headers: {}, body: 'ok' };
    if (url === 'https://down.example.com') return { status: 503, headers: {}, body: '' };
    throw new Error(`unexpected request ${url}`);
  };
  return { http, calls };
}

const settings = (over: Partial<DashboardSettings> = {}): DashboardSettings => ({
  ...defaultSettings(),
  projects: [
    { id: 'widget-factory', name: 'Widget Factory (in-app)', repo: 'example/widget-factory', local_folder: '/in-app/folder', plan_keywords: ['Widget'] },
    { id: 'sprocket', name: 'Sprocket Shop', repo: 'example/sprocket-shop', live_url: 'https://down.example.com' },
  ],
  github: { owner: 'example', credentialName: 'GitHub' },
  hub: { repo: 'example/aden-hub', enabled: true },
  ...over,
});
const git = async (args: string[]) => (args[0] === 'status' ? '# branch.head main\n# branch.ab +1 -0\n1 .M N... a b c d e f x.ts\n' : '2026-12-14T09:00:00+13:00\n');
const now = () => new Date('2026-12-15T00:00:00Z');

describe('Project Dashboard refresh (mocked sources, dummy tokens)', () => {
  it('uses aden-hub as the project list, merges local settings and fills every section', async () => {
    const { http, calls } = makeHttp({ hub: 'ok' });
    const store = makeStore(mockDir, { github: true, google: true });
    const { snapshot, secretsUsed } = await refreshDashboard({ settings: settings(), store, http, git, now });

    // Read-only: only GETs, except the Google token exchange.
    expect(calls.filter(c => c.method !== 'GET').map(c => c.url)).toEqual(['https://oauth2.googleapis.com/token']);
    // GitHub calls carry the stored token; Drive calls carry the exchanged access token.
    expect(calls.filter(c => c.url.startsWith('https://api.github.com')).every(c => c.auth === `Bearer ${GH_TOKEN}`)).toBe(true);
    expect(calls.filter(c => c.url.startsWith('https://www.googleapis.com')).every(c => c.auth === `Bearer ${G_ACCESS}`)).toBe(true);
    expect(secretsUsed.sort()).toEqual([...ALL_SECRETS].sort());

    expect(snapshot.projectSource).toBe('aden-hub');
    expect(snapshot.projectSourceDetail).toMatch(/example\/aden-hub\/projects.yaml \(3 projects, 3 with errors\)/);
    expect(snapshot.registryErrors).toHaveLength(3);
    expect(snapshot.cards.map(c => c.id)).toEqual(['widget-factory', 'gizmo-radio', 'sprocket']);

    const wf = snapshot.cards[0];
    expect(wf.name).toBe('Widget Factory'); // registry wins over in-app name
    expect(wf.local).toMatchObject({ folder: 'C:\\code\\widget-factory', ahead: 1, changed: 1 }); // registry folder wins
    expect(wf.repo).toMatchObject({ headSha: 'widget-factory-head-sha', openIssues: 1, ci: { state: 'success' } });
    expect(wf.repo!.openPulls.map(p => [p.number, p.draft, p.ci?.state])).toEqual([[12, true, 'success'], [13, false, 'success']]);
    expect(wf.live).toMatchObject({ up: true, status: 200 });
    expect(wf.status).toBe('blocked'); // synthetic plan has a BLOCKED Widget Factory row
    expect(wf.links).toMatchObject({ repo: 'https://github.com/example/widget-factory', site: 'https://widget.example.com', doc: 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit' });
    expect(wf.nextStep).toBe('Ship the settings page');

    const gr = snapshot.cards[1];
    expect(gr.status).toBe('waiting_on_aden');
    expect(gr.statusReasons.join()).toMatch(/registry status is waiting_on_aden/);
    expect(gr.statusReasons.join()).toMatch(/1 item in WAITING_ON_ADEN.md/);

    const sp = snapshot.cards[2];
    expect(sp.configErrors!.length).toBeGreaterThan(0);
    expect(sp.blocker).toBe('Stripe account verification');
    expect(sp.status).toBe('blocked');

    const kinds = new Set(snapshot.waiting.map(w => w.kind));
    expect([...kinds].sort()).toEqual(['draft_pr', 'hub_file', 'plan_blocked', 'plan_owner', 'registry']);
    expect(snapshot.waiting.find(w => w.kind === 'draft_pr')).toMatchObject({ text: expect.stringMatching(/^example\/widget-factory#12 Settings page/), url: 'https://github.com/example/widget-factory/pull/12' });
    expect(snapshot.waiting.filter(w => w.kind === 'hub_file').map(w => w.text)).toEqual([
      'Approve the station name', 'Sign in to Google in HomeBot so the Current Plan can be read', 'Create the aden-hub repo',
    ]);

    expect(snapshot.otherRepos.map(r => [r.fullName, r.shallow])).toEqual([['example/side-quest', false], ['example/old-thing', true]]);
    expect(snapshot.otherRepos[0].ci?.state).toBe('failure');
    // Sprocket's registry repo was invalid, so the in-app repo is used — and it doesn't exist.
    expect(snapshot.sources.find(s => s.id === 'github')).toMatchObject({ ok: false, mode: 'authenticated', badge: 'GitHub: 1 repo unreadable' });
    expect(snapshot.sources.find(s => s.id === 'github')!.detail).toMatch(/example\/sprocket-shop: not found/);
    expect(snapshot.sources.find(s => s.id === 'drive')).toMatchObject({ ok: true });
    expect(snapshot.planDoc).toMatchObject({ name: 'Synthetic Plan' });

    // Cache guard: no secret in the snapshot, and the file written has none either.
    const ser = JSON.stringify(snapshot);
    for (const s of ALL_SECRETS) expect(ser).not.toContain(s);
    const files = new DashboardFiles(fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-dash-cache-')));
    files.saveCache(snapshot, secretsUsed);
    const onDisk = fs.readFileSync(files.cachePath, 'utf8');
    for (const s of ALL_SECRETS) expect(onDisk).not.toContain(s);
    expect(files.loadCache()!.refreshedAt).toBe('2026-12-15T00:00:00.000Z');
  });

  it('falls back to in-app settings when aden-hub is missing (404) and says so', async () => {
    const { http } = makeHttp({ hub: 'missing' });
    const { snapshot } = await refreshDashboard({ settings: settings(), store: makeStore(mockDir, { github: true }), http, git, now });
    expect(snapshot.projectSource).toBe('in-app');
    expect(snapshot.projectSourceDetail).toBe('In-app settings (aden-hub not found)');
    expect(snapshot.sources.find(s => s.id === 'hub')).toMatchObject({ ok: false, badge: 'aden-hub not found' });
    expect(snapshot.cards.map(c => c.name)).toEqual(['Widget Factory (in-app)', 'Sprocket Shop']);
    expect(snapshot.cards[0].local!.folder).toBe('/in-app/folder');
    expect(snapshot.waiting.some(w => w.kind === 'hub_file')).toBe(false);
    // Missing repo → a down site blocks Sprocket; its repo error is reported, not thrown.
    expect(snapshot.cards[1].status).toBe('blocked');
    expect(snapshot.cards[1].repo?.error).toMatch(/not found/);
    expect(snapshot.sources.find(s => s.id === 'live')).toMatchObject({ ok: false, badge: '1 site down' });
  });

  it('falls back when projects.yaml is invalid YAML, with an error badge', async () => {
    const { http } = makeHttp({ hub: 'invalid' });
    const { snapshot } = await refreshDashboard({ settings: settings(), store: makeStore(mockDir, { github: true }), http, git, now });
    expect(snapshot.projectSource).toBe('in-app');
    expect(snapshot.sources.find(s => s.id === 'hub')).toMatchObject({ ok: false, badge: 'aden-hub projects.yaml invalid' });
    expect(snapshot.sources.find(s => s.id === 'hub')!.detail).toMatch(/tabs/);
  });

  it('without credentials: unauthenticated GitHub, missing Google sign-in, no auth headers', async () => {
    const { http, calls } = makeHttp({ hub: 'missing' });
    const { snapshot, secretsUsed } = await refreshDashboard({ settings: settings(), store: makeStore(mockDir), http, git, now });
    expect(secretsUsed).toEqual([]);
    expect(calls.every(c => !c.auth)).toBe(true);
    expect(calls.some(c => c.url.includes('/user/repos'))).toBe(false);
    expect(snapshot.sources.find(s => s.id === 'github')).toMatchObject({ mode: 'unauthenticated', badge: 'GitHub token missing' });
    expect(snapshot.sources.find(s => s.id === 'github')!.detail).toMatch(/60 requests\/hour/);
    expect(snapshot.sources.find(s => s.id === 'drive')).toMatchObject({ ok: false, badge: 'Google sign-in missing' });
    expect(snapshot.sources.find(s => s.id === 'hub')!.detail).toMatch(/not found or private — add a GitHub token/);
    expect(snapshot.cards).toHaveLength(2);
  });

  it('falls back to the public owner listing when /user/repos is refused (403)', async () => {
    const { http: base, calls } = makeHttp({ hub: 'missing' });
    const http: HttpGet = async (url, init) => (url.includes('/user/repos') ? json(403, { message: 'Resource not accessible by integration' }) : base(url, init));
    const { snapshot } = await refreshDashboard({ settings: settings(), store: makeStore(mockDir, { github: true }), http, git, now });
    expect(calls.some(c => c.url.includes('/users/example/repos'))).toBe(true);
    expect(snapshot.cards[0].repo?.headSha).toBe('widget-factory-head-sha');
  });

  it('a rejected GitHub token becomes a badge, never a crash or a leaked token', async () => {
    const { http } = makeHttp({ hub: 'ok', ghStatus: 401 });
    const { snapshot } = await refreshDashboard({ settings: settings(), store: makeStore(mockDir, { github: true }), http, git, now });
    expect(snapshot.sources.find(s => s.id === 'github')).toMatchObject({ ok: false, badge: 'GitHub token rejected' });
    expect(snapshot.projectSource).toBe('in-app');
    expect(JSON.stringify(snapshot)).not.toContain(GH_TOKEN);
  });
});

describe('cache and settings guards', () => {
  it('assertNoSecrets refuses known values, secret-looking keys and token shapes', () => {
    expect(() => assertNoSecrets(JSON.stringify({ a: `x ${GH_TOKEN} y` }), [GH_TOKEN])).toThrow(/plain text/);
    expect(() => assertNoSecrets(JSON.stringify({ nested: { accessToken: 'v' } }), [])).toThrow(/secret-looking field "accessToken"/);
    expect(() => assertNoSecrets(JSON.stringify({ t: 'ghp_' + 'a'.repeat(36) }), [])).toThrow(/looks like an access token/);
    expect(() => assertNoSecrets(JSON.stringify({ fine: 'ok', token: '' }), [])).not.toThrow();
  });

  it('saveCache fails closed and leaves no file when a secret slips in', () => {
    const files = new DashboardFiles(fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-dash-guard-')));
    const snap = { refreshedAt: 'x', projectSource: 'in-app', sources: [{ id: 'github', ok: false, detail: `oops ${GH_TOKEN}` }], waiting: [], cards: [], otherRepos: [], registryErrors: [] } as any;
    expect(() => files.saveCache(snap, [GH_TOKEN])).toThrow();
    expect(fs.existsSync(files.cachePath)).toBe(false);
  });

  it('sanitiseSettings drops unknown keys (so a token pasted into settings is never stored)', () => {
    const s = sanitiseSettings({ projects: [{ name: 'X', repo: 'https://github.com/a/b', accessToken: 'dummy-zzz', live_url: 'javascript:alert(1)' }], github: { owner: 'o', credentialName: 'GitHub', token: 'dummy-zzz' }, staleDays: 9999 });
    expect(JSON.stringify(s)).not.toContain('dummy-zzz');
    expect(s.projects[0]).toEqual({ id: 'x', name: 'X', repo: 'a/b' });
    expect(s.staleDays).toBe(14);
  });
});

describe('Project Dashboard IPC', () => {
  beforeAll(() => {
    setDashboardFilesForTests(new DashboardFiles(mockDir));
    registerProjectDashboardHandlers();
  });
  afterAll(() => { setDashboardFilesForTests(null); setCredentialStoreForTests(null); });

  it('get returns defaults and no snapshot before the first refresh', async () => {
    const res = await mockHandlers.get(DASHBOARD_CHANNELS.get)!({});
    expect(res.success).toBe(true);
    expect(res.snapshot).toBeNull();
    expect(res.settings.projects.length).toBeGreaterThan(0);
  });

  it('save-settings persists only sanitised settings', async () => {
    const res = await mockHandlers.get(DASHBOARD_CHANNELS.saveSettings)!({}, { ...settings(), extra: 'dummy-should-not-persist' });
    expect(res.success).toBe(true);
    const disk = fs.readFileSync(path.join(mockDir, 'project-dashboard.json'), 'utf8');
    expect(disk).not.toContain('dummy-should-not-persist');
    expect(JSON.parse(disk).hub.repo).toBe('example/aden-hub');
  });

  it('refresh reads the store, writes a secret-free cache, and get then serves it', async () => {
    setCredentialStoreForTests(makeStore(mockDir, { github: true }));
    const { http } = makeHttp({ hub: 'missing' });
    const realFetch = global.fetch;
    // The IPC path uses the default transport; route it through the fake.
    global.fetch = (async (url: string, init: any) => {
      const r = await http(url, { headers: init?.headers, method: init?.method, body: init?.body });
      return { status: r.status, headers: new Map(Object.entries(r.headers)), text: async () => r.body } as any;
    }) as any;
    try {
      const res = await mockHandlers.get(DASHBOARD_CHANNELS.refresh)!({});
      expect(res.success).toBe(true);
      expect(res.cacheError).toBeUndefined();
      const cache = fs.readFileSync(path.join(mockDir, 'project-dashboard-cache.json'), 'utf8');
      expect(cache).not.toContain(GH_TOKEN);
      const got = await mockHandlers.get(DASHBOARD_CHANNELS.get)!({});
      expect(got.snapshot.refreshedAt).toBe(res.snapshot.refreshedAt);
      expect(JSON.stringify(got)).not.toContain(GH_TOKEN);
    } finally {
      global.fetch = realFetch;
    }
  });
});
