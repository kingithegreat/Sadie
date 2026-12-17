/** @jest-environment node */
/**
 * Credential sync logic (n8n REST layer mocked). The real-n8n version of these
 * flows is automation-credentials.n8n-live.test.ts. Dummy values only.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('electron', () => ({ app: { getPath: () => require('os').tmpdir() }, safeStorage: {} }));

import { createCredentialStore, CredentialStore, SecretBackend } from '../automation-credentials';
import {
  buildN8nCredentialData,
  syncCredential,
  testCredential,
  deleteRemoteCredential,
  wireWorkflowCredentials,
  SyncDeps,
} from '../automation-credential-sync';
import { N8nApiError } from '../n8n-api';

function memorySecrets(): SecretBackend {
  const data = new Map<string, string>();
  return { load: (id) => data.get(id), save: (id, v) => { if (v === undefined) data.delete(id); else data.set(id, v); } };
}

function apiErr(status: number, message: string) {
  return new N8nApiError('POST', '/x', { response: { status, data: { message } } });
}

describe('credential sync', () => {
  let dir: string;
  let store: CredentialStore;
  let api: jest.Mock;
  let http: jest.Mock;
  let deps: SyncDeps;
  const logs: string[] = [];
  let spies: jest.SpyInstance[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-sync-'));
    store = createCredentialStore({ filePath: path.join(dir, 'c.json'), secrets: memorySecrets() });
    api = jest.fn();
    http = jest.fn();
    deps = { store, api: api as any, hasApiKey: () => true, http: { request: http } };
    logs.length = 0;
    spies = (['log', 'warn', 'error', 'info'] as const).map((m) =>
      jest.spyOn(console, m).mockImplementation((...a: any[]) => { logs.push(a.map(String).join(' ')); }));
  });
  afterEach(() => {
    spies.forEach((s) => s.mockRestore());
    fs.rmSync(dir, { recursive: true, force: true });
    // Guard for every test: no dummy secret is ever logged.
    expect(logs.join('\n')).not.toMatch(/dummy-/);
  });

  const header = () => store.save({ name: 'Svc Key', kind: 'apiKeyHeader', fields: { headerName: 'X-Key' }, secrets: { headerValue: 'dummy-hv' } });

  test('maps each kind to the n8n data shape (HomeBot-only fields left out)', () => {
    const h = store.save({ name: 'H', kind: 'apiKeyHeader', fields: { headerName: 'X-Key', testUrl: 'https://t' }, secrets: { headerValue: 'dummy-hv' } });
    expect(buildN8nCredentialData(h, store.getSecrets(h.id))).toEqual({ name: 'X-Key', value: 'dummy-hv' });
    const b = store.save({ name: 'B', kind: 'basicAuth', fields: { user: 'u' }, secrets: { password: 'dummy-p' } });
    expect(buildN8nCredentialData(b, store.getSecrets(b.id))).toEqual({ user: 'u', password: 'dummy-p' });
    const o = store.save({ name: 'O', kind: 'oauth2', fields: { accessTokenUrl: 'https://a/t', clientId: 'cid', scope: 'r' }, secrets: { clientSecret: 'dummy-cs' } });
    expect(buildN8nCredentialData(o, store.getSecrets(o.id))).toEqual({ accessTokenUrl: 'https://a/t', clientId: 'cid', clientSecret: 'dummy-cs', scope: 'r', authentication: 'header', grantType: 'clientCredentials' });
    const s = store.save({ name: 'S', kind: 'smtp', fields: { host: 'h', port: 465, secure: true, user: 'me' }, secrets: { password: 'dummy-sp' } });
    expect(buildN8nCredentialData(s, store.getSecrets(s.id))).toEqual({ host: 'h', port: 465, secure: true, user: 'me', password: 'dummy-sp' });
    const g = store.save({ name: 'G', kind: 'generic', n8nType: 'githubApi', genericFields: [{ key: 'server', secret: false }, { key: 'accessToken', secret: true }], fields: { server: 'https://api.github.com' }, secrets: { accessToken: 'dummy-t' } });
    expect(buildN8nCredentialData(g, store.getSecrets(g.id))).toEqual({ server: 'https://api.github.com', accessToken: 'dummy-t' });
  });

  test('first sync POSTs /credentials and records the id', async () => {
    const c = header();
    api.mockResolvedValueOnce({ id: 'n8n-1' });
    const r = await syncCredential(c.id, deps);
    expect(api).toHaveBeenCalledWith('POST', '/credentials', { name: 'Svc Key', type: 'httpHeaderAuth', data: { name: 'X-Key', value: 'dummy-hv' } });
    expect(r).toMatchObject({ n8nCredentialId: 'n8n-1', dirty: false, status: 'connected' });
  });

  test('later syncs PATCH in place; a 404 re-creates; a 405 (older n8n) replaces and removes the old one', async () => {
    const c = header();
    store.update(c.id, { n8nCredentialId: 'n8n-1' });
    api.mockResolvedValueOnce({ id: 'n8n-1' });
    await syncCredential(c.id, deps);
    expect(api).toHaveBeenLastCalledWith('PATCH', '/credentials/n8n-1', expect.objectContaining({ type: 'httpHeaderAuth' }));

    api.mockReset();
    api.mockRejectedValueOnce(apiErr(404, 'not found')).mockResolvedValueOnce({ id: 'n8n-2' });
    expect((await syncCredential(c.id, deps)).n8nCredentialId).toBe('n8n-2');

    api.mockReset();
    api.mockRejectedValueOnce(apiErr(405, 'method not allowed')).mockResolvedValueOnce({ id: 'n8n-3' }).mockResolvedValueOnce({});
    expect((await syncCredential(c.id, deps)).n8nCredentialId).toBe('n8n-3');
    expect(api).toHaveBeenLastCalledWith('DELETE', '/credentials/n8n-2');
  });

  test('a failed sync marks the credential failed with the reason, and never logs the request', async () => {
    const c = header();
    api.mockRejectedValueOnce(apiErr(400, 'request.body.data is not valid'));
    await expect(syncCredential(c.id, deps)).rejects.toThrow(/not valid/);
    expect(store.get(c.id)).toMatchObject({ status: 'failed', lastError: expect.stringContaining('not valid') });
  });

  test('no API key → failed with a pointer to where to add it, and no n8n call', async () => {
    const c = header();
    const r = await testCredential(c.id, { ...deps, hasApiKey: () => false });
    expect(r.status).toBe('failed');
    expect(r.lastError).toMatch(/n8n API key/);
    expect(api).not.toHaveBeenCalled();
  });

  test('test: syncs first, then uses n8n\'s test result', async () => {
    const s = store.save({ name: 'Mail', kind: 'smtp', fields: { host: 'h', port: 25 }, secrets: { password: 'dummy-sp' } });
    api.mockResolvedValueOnce({ id: 'n8n-9' }).mockResolvedValueOnce({ status: 'Error', message: 'connect ECONNREFUSED 127.0.0.1:25' });
    const r = await testCredential(s.id, deps);
    expect(api.mock.calls.map((c) => `${c[0]} ${c[1]}`)).toEqual(['POST /credentials', 'POST /credentials/n8n-9/test']);
    expect(r.status).toBe('failed');
    expect(r.lastError).toMatch(/ECONNREFUSED/);

    api.mockReset();
    api.mockResolvedValueOnce({ status: 'OK', message: 'Connection successful!' });
    const ok = await testCredential(s.id, deps);
    expect(ok.status).toBe('connected');
    expect(ok.statusNote).toMatch(/Connection successful/);
  });

  test('no n8n tester → local check with the test URL (accepted / rejected)', async () => {
    const c = store.save({ name: 'K', kind: 'apiKeyHeader', fields: { headerName: 'X-Key', testUrl: 'https://svc.example/me' }, secrets: { headerValue: 'dummy-hv' } });
    store.update(c.id, { n8nCredentialId: 'n1', dirty: false });
    api.mockResolvedValue({ status: 'Error', message: 'No testing function found for this credential.' });
    http.mockResolvedValueOnce({ status: 200, data: {} });
    expect((await testCredential(c.id, deps)).status).toBe('connected');
    expect(http).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://svc.example/me', headers: { 'X-Key': 'dummy-hv' } }));
    http.mockResolvedValueOnce({ status: 401, data: {} });
    const bad = await testCredential(c.id, deps);
    expect(bad.status).toBe('failed');
    expect(bad.lastError).toMatch(/rejected it \(HTTP 401\)/);
  });

  test('no n8n tester and no test URL → connected with a note saying what was and was not checked', async () => {
    const c = header();
    store.update(c.id, { n8nCredentialId: 'n1', dirty: false });
    api.mockResolvedValue({ status: 'Error', message: 'No testing function found for this credential.' });
    const r = await testCredential(c.id, deps);
    expect(r.status).toBe('connected');
    expect(r.statusNote).toMatch(/no built-in test.*Test URL/);
  });

  test('OAuth2 local check asks the token URL for a client-credentials token', async () => {
    const o = store.save({ name: 'O', kind: 'oauth2', fields: { accessTokenUrl: 'https://a/t', clientId: 'cid' }, secrets: { clientSecret: 'dummy-cs' } });
    store.update(o.id, { n8nCredentialId: 'n1', dirty: false });
    api.mockResolvedValue({ status: 'Error', message: 'No testing function found for this credential.' });
    http.mockResolvedValueOnce({ status: 200, data: { access_token: 'dummy-at' } });
    expect((await testCredential(o.id, deps)).status).toBe('connected');
    expect(http.mock.calls[0][0]).toMatchObject({ method: 'POST', url: 'https://a/t', auth: { username: 'cid', password: 'dummy-cs' }, data: 'grant_type=client_credentials' });
    http.mockResolvedValueOnce({ status: 401, data: { error: 'invalid_client' } });
    const bad = await testCredential(o.id, deps);
    expect(bad.lastError).toMatch(/invalid_client/);
  });

  test('the n8n copy deleted behind HomeBot\'s back is re-created on Test', async () => {
    const c = header();
    store.update(c.id, { n8nCredentialId: 'gone', dirty: false });
    api
      .mockRejectedValueOnce(apiErr(404, 'Credential with ID "gone" was not found.'))
      .mockResolvedValueOnce({ id: 'fresh' })
      .mockResolvedValueOnce({ status: 'OK', message: 'ok' });
    const r = await testCredential(c.id, deps);
    expect(r).toMatchObject({ n8nCredentialId: 'fresh', status: 'connected' });
  });

  test('deleteRemoteCredential: 404 counts as removed, other errors surface', async () => {
    const c = header();
    store.update(c.id, { n8nCredentialId: 'n1' });
    api.mockRejectedValueOnce(apiErr(404, 'gone'));
    await expect(deleteRemoteCredential(store.get(c.id)!, deps)).resolves.toBeUndefined();
    api.mockRejectedValueOnce(apiErr(500, 'boom'));
    await expect(deleteRemoteCredential(store.get(c.id)!, deps)).rejects.toThrow(/boom/);
  });

  describe('wiring into workflow nodes on deploy', () => {
    const wf = (creds: any, creds2?: any) => ({
      name: 'W',
      nodes: [
        { name: 'Webhook', type: 'n8n-nodes-base.webhook', parameters: {} },
        { name: 'A', type: 'n8n-nodes-base.httpRequest', credentials: creds },
        ...(creds2 ? [{ name: 'B', type: 'n8n-nodes-base.httpRequest', credentials: creds2 }] : []),
      ],
      connections: {},
    });

    test('a workflow with no credential references is returned untouched without touching the store', async () => {
      const w = { name: 'W', nodes: [{ name: 'Webhook', type: 'n8n-nodes-base.webhook' }], connections: {} };
      const throwingDeps: any = { get store() { throw new Error('store must not load'); }, api, hasApiKey: () => true, http: { request: http } };
      await expect(wireWorkflowCredentials(w, throwingDeps)).resolves.toBe(w);
    });

    test('matches by name (case-insensitive) and type, syncs once, and writes the n8n id', async () => {
      const c = header();
      api.mockResolvedValueOnce({ id: 'n8n-7' });
      const out: any = await wireWorkflowCredentials(wf({ httpHeaderAuth: { name: 'svc key' } }, { httpHeaderAuth: 'Svc Key' }), deps);
      expect(out.nodes[1].credentials.httpHeaderAuth).toEqual({ id: 'n8n-7', name: 'Svc Key' });
      expect(out.nodes[2].credentials.httpHeaderAuth).toEqual({ id: 'n8n-7', name: 'Svc Key' });
      expect(api).toHaveBeenCalledTimes(1);
      expect(store.get(c.id)!.n8nCredentialId).toBe('n8n-7');
    });

    test('an already-synced, unchanged credential is not re-sent', async () => {
      const c = header();
      store.update(c.id, { n8nCredentialId: 'n8n-1', dirty: false });
      const out: any = await wireWorkflowCredentials(wf({ httpHeaderAuth: { name: 'Svc Key' } }), deps);
      expect(out.nodes[1].credentials.httpHeaderAuth.id).toBe('n8n-1');
      expect(api).not.toHaveBeenCalled();
    });

    test('a reference with an existing n8n id and no HomeBot match is left alone', async () => {
      const out: any = await wireWorkflowCredentials(wf({ slackApi: { id: '42', name: 'My Slack' } }), deps);
      expect(out.nodes[1].credentials.slackApi).toEqual({ id: '42', name: 'My Slack' });
    });

    test('a missing credential fails the deploy, naming what to add', async () => {
      header();
      await expect(wireWorkflowCredentials(wf({ httpBasicAuth: { name: 'Svc Key' } }), deps))
        .rejects.toThrow(/"Svc Key" \(httpBasicAuth\) for node "A".*Credentials/);
    });
  });
});

describe('N8nApiError', () => {
  test('keeps status and n8n\'s message, drops the request config (API key header, body)', () => {
    const raw: any = new Error('Request failed with status code 400');
    raw.config = { headers: { 'X-N8N-API-KEY': 'dummy-api-key' }, data: '{"data":{"value":"dummy-secret"}}' };
    raw.response = { status: 400, data: { message: 'bad body' } };
    const e = new N8nApiError('POST', '/credentials', raw);
    expect(e.status).toBe(400);
    expect(e.message).toBe('n8n POST /credentials failed (HTTP 400): bad body');
    expect(JSON.stringify(e)).not.toMatch(/dummy-/);
    expect(String(e.stack)).not.toMatch(/dummy-/);
    expect((e as any).config).toBeUndefined();
  });
});
