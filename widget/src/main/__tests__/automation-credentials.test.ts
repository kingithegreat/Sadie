/** @jest-environment node */
/**
 * Automation Center → Credentials: the local store.
 * Dummy values only — every secret literal in this file starts with "dummy-".
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('electron', () => ({ app: { getPath: () => require('os').tmpdir() }, safeStorage: {} }));

import {
  createCredentialStore,
  CREDENTIAL_KINDS,
  secretIdFor,
  SecretBackend,
} from '../automation-credentials';

function memorySecrets(): SecretBackend & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    load: (id) => data.get(id),
    save: (id, v) => { if (v === undefined) data.delete(id); else data.set(id, v); },
  };
}

describe('credential store', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-creds-'));
    file = path.join(dir, 'automation-credentials.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('saves metadata in JSON and secrets only in the secret backend', () => {
    const secrets = memorySecrets();
    const store = createCredentialStore({ filePath: file, secrets });
    const c = store.save({ name: 'Weather API', kind: 'apiKeyHeader', fields: { headerName: 'X-API-Key' }, secrets: { headerValue: 'dummy-header-secret' } });
    expect(c.n8nType).toBe('httpHeaderAuth');
    expect(c.status).toBe('not_synced');
    expect(c.secretFieldsSet).toEqual(['headerValue']);
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain('dummy-header-secret');
    expect(raw).toContain('X-API-Key');
    expect(JSON.stringify(store.list())).not.toContain('dummy-header-secret');
    expect(secrets.data.get(secretIdFor(c.id))).toContain('dummy-header-secret');
    expect(store.getSecrets(c.id)).toEqual({ headerValue: 'dummy-header-secret' });
  });

  test('editing with an empty secret keeps the saved one; a typed one replaces it', () => {
    const store = createCredentialStore({ filePath: file, secrets: memorySecrets() });
    const c = store.save({ name: 'Mail', kind: 'smtp', fields: { host: 'smtp.example.com', port: 587 }, secrets: { password: 'dummy-pw-1' } });
    store.update(c.id, { status: 'connected', dirty: false, n8nCredentialId: 'n1' });
    const kept = store.save({ id: c.id, name: 'Mail', kind: 'smtp', fields: { host: 'smtp.example.com', port: 587 }, secrets: { password: '' } });
    expect(store.getSecrets(c.id).password).toBe('dummy-pw-1');
    expect(kept.status).toBe('connected'); // nothing changed → still connected
    expect(kept.dirty).toBe(false);
    const changed = store.save({ id: c.id, name: 'Mail', kind: 'smtp', fields: { host: 'smtp.example.com', port: 587 }, secrets: { password: 'dummy-pw-2' } });
    expect(store.getSecrets(c.id).password).toBe('dummy-pw-2');
    expect(changed.dirty).toBe(true);
    expect(changed.status).toBe('not_synced');
    expect(changed.n8nCredentialId).toBe('n1'); // the n8n copy is updated, not duplicated
  });

  test('clearSecrets removes an optional secret', () => {
    const store = createCredentialStore({ filePath: file, secrets: memorySecrets() });
    const c = store.save({ name: 'Mail', kind: 'smtp', fields: { host: 'h', port: 25 }, secrets: { password: 'dummy-pw' } });
    const cleared = store.save({ id: c.id, name: 'Mail', kind: 'smtp', fields: { host: 'h', port: 25 }, clearSecrets: ['password'] });
    expect(cleared.secretFieldsSet).toEqual([]);
    expect(store.getSecrets(c.id)).toEqual({});
  });

  test('validation: required fields, unique names, fixed type, URLs, generic type names', () => {
    const store = createCredentialStore({ filePath: file, secrets: memorySecrets() });
    expect(() => store.save({ name: '', kind: 'basicAuth' })).toThrow(/name/);
    expect(() => store.save({ name: 'A', kind: 'basicAuth', fields: { user: 'u' } })).toThrow(/Password/);
    const a = store.save({ name: 'A', kind: 'basicAuth', fields: { user: 'u' }, secrets: { password: 'dummy-p' } });
    expect(() => store.save({ name: 'a', kind: 'basicAuth', fields: { user: 'u' }, secrets: { password: 'dummy-p' } })).toThrow(/already exists/);
    expect(() => store.save({ id: a.id, name: 'A', kind: 'smtp', fields: { host: 'h' } })).toThrow(/cannot change/);
    expect(() => store.save({ name: 'O', kind: 'oauth2', fields: { accessTokenUrl: 'ftp://x', clientId: 'c' }, secrets: { clientSecret: 'dummy-s' } })).toThrow(/http/);
    expect(() => store.save({ name: 'G', kind: 'generic', n8nType: 'bad type!', genericFields: [{ key: 'k', secret: false }] })).toThrow(/n8n credential type/);
    expect(() => store.save({ name: 'G', kind: 'generic', n8nType: 'githubApi', genericFields: [] })).toThrow(/at least one/);
    expect(() => store.save({ name: 'S', kind: 'smtp', fields: { host: 'h', port: 'abc' } })).toThrow(/number/);
  });

  test('generic credentials keep plain and secret fields apart', () => {
    const store = createCredentialStore({ filePath: file, secrets: memorySecrets() });
    const g = store.save({
      name: 'GitHub', kind: 'generic', n8nType: 'githubApi',
      genericFields: [{ key: 'server', secret: false }, { key: 'accessToken', secret: true }],
      fields: { server: 'https://api.github.com' }, secrets: { accessToken: 'dummy-gh-token' },
    });
    expect(g.fields).toEqual({ server: 'https://api.github.com' });
    expect(fs.readFileSync(file, 'utf8')).not.toContain('dummy-gh-token');
    expect(store.getSecrets(g.id)).toEqual({ accessToken: 'dummy-gh-token' });
  });

  test('defaults are applied (header name, OAuth2 auth mode, SMTP port)', () => {
    const store = createCredentialStore({ filePath: file, secrets: memorySecrets() });
    expect(store.save({ name: 'K', kind: 'apiKeyHeader', secrets: { headerValue: 'dummy-k' } }).fields.headerName).toBe('Authorization');
    expect(store.save({ name: 'O', kind: 'oauth2', fields: { accessTokenUrl: 'https://a/t', clientId: 'c' }, secrets: { clientSecret: 'dummy-s' } }).fields.authentication).toBe('header');
    expect(store.save({ name: 'S', kind: 'smtp', fields: { host: 'h' } }).fields.port).toBe(587);
  });

  test('remove deletes the secret too', () => {
    const secrets = memorySecrets();
    const store = createCredentialStore({ filePath: file, secrets });
    const c = store.save({ name: 'K', kind: 'apiKeyHeader', secrets: { headerValue: 'dummy-k' } });
    store.remove(c.id);
    expect(store.list()).toEqual([]);
    expect(secrets.data.size).toBe(0);
  });

  test('fails closed: when the secret backend cannot encrypt, nothing is written', () => {
    const store = createCredentialStore({
      filePath: file,
      secrets: { load: () => undefined, save: () => { throw new Error('HomeBot could not save the connection securely on this PC.'); } },
    });
    expect(() => store.save({ name: 'K', kind: 'apiKeyHeader', secrets: { headerValue: 'dummy-k' } })).toThrow(/securely/);
    expect(fs.existsSync(file)).toBe(false);
  });

  test('unknown fields sent by a renderer never reach the metadata file', () => {
    const store = createCredentialStore({ filePath: file, secrets: memorySecrets() });
    store.save({
      name: 'K', kind: 'apiKeyHeader',
      fields: { headerName: 'X', headerValue: 'dummy-smuggled-into-fields', extra: 'dummy-extra' } as any,
      secrets: { headerValue: 'dummy-k' },
    });
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain('dummy-smuggled-into-fields');
    expect(raw).not.toContain('dummy-extra');
  });

  test('every kind marks its password/key/secret fields as secret', () => {
    for (const spec of Object.values(CREDENTIAL_KINDS)) {
      for (const f of spec.fields) {
        if (/password|secret|value/i.test(f.key)) expect(f.secret).toBe(true);
        expect(f.tooltip.length).toBeGreaterThan(10);
      }
      expect(spec.tooltip.length).toBeGreaterThan(10);
    }
  });
});
