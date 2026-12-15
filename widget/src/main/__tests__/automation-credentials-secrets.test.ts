/** @jest-environment node */
/**
 * Guards for the rule "secrets never appear in plain JSON, logs, the renderer
 * or git". Drives the real IPC handlers, the real config-manager secure store
 * (safeStorage mocked as a reversible cipher) and the real credential store.
 * Every secret literal here starts with "dummy-".
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-cred-ipc-'));
const mockHandlers = new Map<string, (...a: any[]) => any>();
let mockEncryptionAvailable = true;

jest.mock('electron', () => ({
  app: { getPath: () => mockDir, isPackaged: false, getVersion: () => '0.0.0-test' },
  ipcMain: { handle: (ch: string, fn: any) => mockHandlers.set(ch, fn), on: jest.fn() },
  safeStorage: {
    isEncryptionAvailable: () => mockEncryptionAvailable,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (v: string) => Buffer.from('ENC:' + Buffer.from(v).toString('base64')),
    decryptString: (b: Buffer) => {
      const s = b.toString();
      if (!s.startsWith('ENC:')) throw new Error('not ciphertext');
      return Buffer.from(s.slice(4), 'base64').toString();
    },
  },
}));

import { registerAutomationCredentialHandlers, CREDENTIAL_CHANNELS } from '../automation-credentials-ipc';
import { registerN8nConnectionProvider } from '../n8n-api';
import { getSettings, getSettingsPath, invalidateSettingsCache } from '../config-manager';
import { setCredentialStoreForTests } from '../automation-credentials';

const SECRETS = ['dummy-header-value-1', 'dummy-smtp-pass-2', 'dummy-n8n-api-key-3', 'dummy-client-secret-4'];
const logs: string[] = [];
let spies: jest.SpyInstance[] = [];

function call(channel: string, payload?: any) {
  const fn = mockHandlers.get(channel);
  if (!fn) throw new Error(`no handler for ${channel}`);
  return fn({}, payload);
}

beforeAll(() => {
  registerN8nConnectionProvider(() => {
    const s = getSettings();
    return { baseUrl: s.n8nUrl || 'http://127.0.0.1:9', apiKey: (s as any).n8nApiKey };
  });
  registerAutomationCredentialHandlers(() => 'pro');
  spies = (['log', 'warn', 'error', 'info'] as const).map((m) =>
    jest.spyOn(console, m).mockImplementation((...a: any[]) => { logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); }));
});

afterAll(() => {
  spies.forEach((s) => s.mockRestore());
  setCredentialStoreForTests(null);
  invalidateSettingsCache();
  fs.rmSync(mockDir, { recursive: true, force: true });
});

describe('Credentials IPC never hands a secret to the renderer', () => {
  const responses: any[] = [];

  test('save → list → edit → test (n8n unreachable) → delete', async () => {
    // n8n points at a closed port, so sync/test take their failure paths too.
    responses.push(await call(CREDENTIAL_CHANNELS.n8nKey, { apiKey: SECRETS[2], baseUrl: 'http://127.0.0.1:9' }));
    expect(responses[0]).toMatchObject({ success: true, n8n: { hasApiKey: true } });

    const a = await call(CREDENTIAL_CHANNELS.save, { name: 'Svc', kind: 'apiKeyHeader', fields: { headerName: 'X-Key' }, secrets: { headerValue: SECRETS[0] } });
    responses.push(a);
    expect(a.success).toBe(true);
    responses.push(await call(CREDENTIAL_CHANNELS.save, { name: 'Mail', kind: 'smtp', fields: { host: 'h', port: 587 }, secrets: { password: SECRETS[1] } }));
    responses.push(await call(CREDENTIAL_CHANNELS.save, { name: 'OA', kind: 'oauth2', fields: { accessTokenUrl: 'http://127.0.0.1:9/t', clientId: 'cid' }, secrets: { clientSecret: SECRETS[3] } }));
    responses.push(await call(CREDENTIAL_CHANNELS.save, { id: a.credential.id, name: 'Svc', kind: 'apiKeyHeader', fields: { headerName: 'X-Key' }, secrets: { headerValue: '' } }));
    const list = await call(CREDENTIAL_CHANNELS.list);
    responses.push(list);
    expect(list.credentials).toHaveLength(3);
    expect(list.credentials.find((c: any) => c.name === 'Svc').secretFieldsSet).toEqual(['headerValue']);

    const tested = await call(CREDENTIAL_CHANNELS.test, { id: a.credential.id });
    responses.push(tested);
    expect(tested.success).toBe(false);
    expect(tested.credential.status).toBe('failed');
    expect(tested.credential.lastError).toMatch(/Could not save it to n8n/);

    responses.push(await call(CREDENTIAL_CHANNELS.remove, { id: list.credentials[1].id }));
  });

  test('no response contains a secret value or the n8n API key', () => {
    const all = JSON.stringify(responses);
    for (const s of SECRETS) expect(all).not.toContain(s);
  });

  test('no secret is in plain text in any file HomeBot wrote', () => {
    const files = fs.readdirSync(mockDir, { recursive: true } as any).map(String)
      .map((f) => path.join(mockDir, f)).filter((f) => fs.statSync(f).isFile());
    expect(files).toEqual(expect.arrayContaining([getSettingsPath(), path.join(mockDir, 'automation-credentials.json')]));
    for (const f of files) {
      const text = fs.readFileSync(f, 'utf8');
      for (const s of SECRETS) expect(text).not.toContain(s);
    }
    // ...and the settings file holds them as safeStorage ciphertext.
    const settings = JSON.parse(fs.readFileSync(getSettingsPath(), 'utf8'));
    expect(String(settings.n8nApiKey)).toMatch(/^enc:v1:/);
    for (const v of Object.values(settings._integrationSecrets || {})) expect(String(v)).toMatch(/^enc:v1:/);
  });

  test('nothing secret was logged', () => {
    const all = logs.join('\n');
    for (const s of SECRETS) expect(all).not.toContain(s);
  });

  test('without OS encryption, nothing is saved (fails closed)', async () => {
    mockEncryptionAvailable = false;
    try {
      const r = await call(CREDENTIAL_CHANNELS.save, { name: 'NoKeychain', kind: 'basicAuth', fields: { user: 'u' }, secrets: { password: 'dummy-never-stored' } });
      expect(r.success).toBe(false);
      expect(r.error).toMatch(/cannot encrypt/);
      const k = await call(CREDENTIAL_CHANNELS.n8nKey, { apiKey: 'dummy-never-stored-key' });
      expect(k.success).toBe(false);
      const text = fs.readFileSync(getSettingsPath(), 'utf8') + fs.readFileSync(path.join(mockDir, 'automation-credentials.json'), 'utf8');
      expect(text).not.toContain('dummy-never-stored');
      expect(text).not.toContain('NoKeychain');
    } finally {
      mockEncryptionAvailable = true;
    }
  });

  test('a Free tier caller is refused at the handler layer', async () => {
    const free = new Map<string, any>();
    const { ipcMain } = jest.requireMock('electron');
    const orig = ipcMain.handle;
    ipcMain.handle = (ch: string, fn: any) => free.set(ch, fn);
    try {
      registerAutomationCredentialHandlers(() => 'free');
    } finally {
      ipcMain.handle = orig;
    }
    const r = await free.get(CREDENTIAL_CHANNELS.save)({}, { name: 'x', kind: 'basicAuth', fields: { user: 'u' }, secrets: { password: 'dummy-x' } });
    expect(r.status).toBe('upgrade_required');
    const listed = await free.get(CREDENTIAL_CHANNELS.list)({});
    expect(listed.success).toBe(true); // listing stays open so the panel can explain itself
  });
});

describe('git guard', () => {
  test('no credential store or encrypted secret blob is tracked in the repo', () => {
    let tracked: string[];
    try {
      tracked = execFileSync('git', ['ls-files'], { cwd: path.resolve(__dirname, '../../../..'), encoding: 'utf8' }).split('\n').filter(Boolean);
    } catch {
      return; // not a git checkout (packaged build) — nothing to guard
    }
    expect(tracked.filter((f) => /(^|\/)automation-credentials\.json$/.test(f))).toEqual([]);
    const repoRoot = path.resolve(__dirname, '../../../..');
    // A tracked settings file (widget/config/user-settings.json holds dev
    // defaults) must never carry a key, a token or the secure-store section.
    for (const f of tracked.filter((t) => /(^|\/)user-settings\.json$/.test(t))) {
      const settings = JSON.parse(fs.readFileSync(path.join(repoRoot, f), 'utf8'));
      const secretish = Object.entries(settings).filter(([k, v]) =>
        (k === '_integrationSecrets' || /ApiKey$|apiKey$|Token$|Secret$|calendarIcsUrl/.test(k)) && v !== '' && v !== undefined && v !== null);
      expect({ file: f, keys: secretish.map(([k]) => k) }).toEqual({ file: f, keys: [] });
    }
    const offenders: string[] = [];
    for (const f of tracked) {
      if (!/\.(json|ts|tsx|js|md|yml|yaml|env)$/.test(f)) continue;
      let text = '';
      try { text = fs.readFileSync(path.join(repoRoot, f), 'utf8'); } catch { continue; }
      // A real safeStorage blob: the marker followed by a long base64 payload.
      if (/enc:v1:[A-Za-z0-9+/]{40,}={0,2}/.test(text)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });
});
