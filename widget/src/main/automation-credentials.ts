/**
 * automation-credentials.ts
 * Automation Center → Credentials: the local store.
 *
 * The user adds API keys, logins, OAuth2 client secrets and SMTP accounts in
 * HomeBot; HomeBot creates the matching n8n credential when an automation
 * deploys (automation-credential-sync.ts). Nobody has to open n8n.
 *
 * Where things live:
 *  - Metadata (name, type, the NON-secret fields, sync status, the n8n id) is
 *    plain JSON in `<userData>/automation-credentials.json`.
 *  - Secret field values never touch that file. Each credential's secrets are
 *    one JSON blob saved through config-manager's `saveIntegrationSecret`,
 *    which encrypts with Electron safeStorage (DPAPI / Keychain / libsecret)
 *    and FAILS CLOSED when the OS cannot encrypt — no plaintext fallback.
 *  - The renderer only ever sees `secretFieldsSet: ['password']` style flags,
 *    never a value. Editing a credential sends only fields the user re-typed;
 *    an empty secret input means "keep what is saved".
 */

import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { app } from 'electron';
import { loadIntegrationSecret, saveIntegrationSecret } from './config-manager';

export type CredentialKind = 'apiKeyHeader' | 'basicAuth' | 'oauth2' | 'smtp' | 'generic';
export type CredentialStatus = 'not_synced' | 'connected' | 'failed';

export interface CredentialFieldSpec {
  key: string;
  label: string;
  /** Secret fields are masked in the UI and stored only in the encrypted store. */
  secret: boolean;
  required: boolean;
  input: 'text' | 'url' | 'number' | 'checkbox' | 'select';
  options?: Array<{ value: string; label: string }>;
  defaultValue?: string | number | boolean;
  placeholder?: string;
  /** Hover text for the field (HomeBot rule: every control explains itself). */
  tooltip: string;
  /**
   * The key n8n uses for this field. Fields with no n8nKey are HomeBot-only
   * (for example the optional test URL) and are not sent to n8n.
   */
  n8nKey?: string;
}

export interface CredentialKindSpec {
  kind: CredentialKind;
  label: string;
  /** n8n credential type. Empty for `generic` — the user names it. */
  n8nType: string;
  tooltip: string;
  fields: CredentialFieldSpec[];
}

export const CREDENTIAL_KINDS: Readonly<Record<CredentialKind, CredentialKindSpec>> = {
  apiKeyHeader: {
    kind: 'apiKeyHeader',
    label: 'API key (header)',
    n8nType: 'httpHeaderAuth',
    tooltip: 'For services that want a key in a request header, such as "Authorization: Bearer …" or "X-API-Key: …". Becomes an n8n "Header Auth" credential.',
    fields: [
      { key: 'headerName', label: 'Header name', secret: false, required: true, input: 'text', defaultValue: 'Authorization', placeholder: 'Authorization', n8nKey: 'name',
        tooltip: 'The HTTP header the service reads the key from. Usually "Authorization" or "X-API-Key" — the service\'s API docs say which.' },
      { key: 'headerValue', label: 'Key / header value', secret: true, required: true, input: 'text', placeholder: 'Bearer sk-…', n8nKey: 'value',
        tooltip: 'The full header value, for example "Bearer abc123". Stored encrypted on this PC and only ever sent to your n8n.' },
      { key: 'testUrl', label: 'Test URL (optional)', secret: false, required: false, input: 'url', placeholder: 'https://api.example.com/me',
        tooltip: 'Any address on the service that needs the key. The Test button calls it with the key attached; a 401 or 403 means the key was rejected. n8n has no built-in test for header keys.' },
    ],
  },
  basicAuth: {
    kind: 'basicAuth',
    label: 'Basic auth (user + password)',
    n8nType: 'httpBasicAuth',
    tooltip: 'Username and password sent as HTTP Basic authentication. Becomes an n8n "Basic Auth" credential.',
    fields: [
      { key: 'user', label: 'Username', secret: false, required: true, input: 'text', n8nKey: 'user',
        tooltip: 'The username or account name for the service.' },
      { key: 'password', label: 'Password', secret: true, required: true, input: 'text', n8nKey: 'password',
        tooltip: 'The password. Stored encrypted on this PC and only ever sent to your n8n.' },
      { key: 'testUrl', label: 'Test URL (optional)', secret: false, required: false, input: 'url', placeholder: 'https://example.com/protected',
        tooltip: 'An address that needs this login. The Test button calls it with the login attached; a 401 or 403 means it was rejected.' },
    ],
  },
  oauth2: {
    kind: 'oauth2',
    label: 'OAuth2 (client id + secret)',
    n8nType: 'oAuth2Api',
    tooltip: 'OAuth2 client-credentials login: HomeBot gives n8n the client id and secret and n8n fetches tokens itself. Becomes an n8n "OAuth2 API" credential.',
    fields: [
      { key: 'accessTokenUrl', label: 'Access token URL', secret: false, required: true, input: 'url', placeholder: 'https://auth.example.com/oauth/token', n8nKey: 'accessTokenUrl',
        tooltip: 'The token endpoint from the service\'s OAuth2 docs. The Test button asks it for a token with your client id and secret.' },
      { key: 'clientId', label: 'Client ID', secret: false, required: true, input: 'text', n8nKey: 'clientId',
        tooltip: 'The client (application) ID the service gave you when you registered an app.' },
      { key: 'clientSecret', label: 'Client secret', secret: true, required: true, input: 'text', n8nKey: 'clientSecret',
        tooltip: 'The client secret that goes with the client ID. Stored encrypted on this PC and only ever sent to your n8n.' },
      { key: 'scope', label: 'Scope (optional)', secret: false, required: false, input: 'text', placeholder: 'read write', n8nKey: 'scope',
        tooltip: 'Space-separated permissions to request, if the service needs them. Leave empty if unsure.' },
      { key: 'authentication', label: 'Send credentials in', secret: false, required: true, input: 'select', defaultValue: 'header', n8nKey: 'authentication',
        options: [{ value: 'header', label: 'Authorization header' }, { value: 'body', label: 'Request body' }],
        tooltip: 'How the client id and secret are sent to the token URL. "Authorization header" works for most services; pick "Request body" only if their docs say so.' },
    ],
  },
  smtp: {
    kind: 'smtp',
    label: 'SMTP (email sending)',
    n8nType: 'smtp',
    tooltip: 'An outgoing mail server so automations can send email. Becomes an n8n "SMTP" credential; the Test button has n8n connect to the server.',
    fields: [
      { key: 'host', label: 'SMTP server', secret: false, required: true, input: 'text', placeholder: 'smtp.example.com', n8nKey: 'host',
        tooltip: 'The outgoing mail server name from your email provider\'s settings page.' },
      { key: 'port', label: 'Port', secret: false, required: true, input: 'number', defaultValue: 587, n8nKey: 'port',
        tooltip: 'Usually 587 (STARTTLS) or 465 (SSL). Your provider\'s settings page says which.' },
      { key: 'secure', label: 'Use SSL/TLS from the start (port 465)', secret: false, required: false, input: 'checkbox', defaultValue: false, n8nKey: 'secure',
        tooltip: 'Tick for port 465. Leave unticked for port 587, which upgrades to TLS after connecting.' },
      { key: 'user', label: 'Username', secret: false, required: false, input: 'text', placeholder: 'you@example.com', n8nKey: 'user',
        tooltip: 'Usually your full email address.' },
      { key: 'password', label: 'Password / app password', secret: true, required: false, input: 'text', n8nKey: 'password',
        tooltip: 'Your mail password, or an app password if the provider uses 2-step sign-in. Stored encrypted on this PC and only ever sent to your n8n.' },
    ],
  },
  generic: {
    kind: 'generic',
    label: 'Other n8n credential type',
    n8nType: '',
    tooltip: 'Any other n8n credential type (for example "githubApi" or "telegramApi"). You give the n8n type name and its fields.',
    fields: [],
  },
};

export interface GenericFieldDef { key: string; secret: boolean }

export interface StoredCredential {
  id: string;
  name: string;
  kind: CredentialKind;
  n8nType: string;
  /** Non-secret field values only. */
  fields: Record<string, string | number | boolean>;
  /** Which secret fields currently have a saved value. */
  secretFieldsSet: string[];
  /** For `generic`: the user's field list. */
  genericFields?: GenericFieldDef[];
  status: CredentialStatus;
  lastError?: string;
  /** Extra detail from the last test (for example "n8n has no test for this type"). */
  statusNote?: string;
  n8nCredentialId?: string;
  syncedAt?: string;
  testedAt?: string;
  /** True when the saved values changed after the last successful sync. */
  dirty: boolean;
  createdAt: string;
  updatedAt: string;
}

/** What the renderer sees — StoredCredential has no secrets either, but keep the contract explicit. */
export type PublicCredential = StoredCredential;

export interface SaveCredentialInput {
  id?: string;
  name: string;
  kind: CredentialKind;
  n8nType?: string;
  fields?: Record<string, unknown>;
  /** Secret values the user typed. Absent or '' keeps the saved value. */
  secrets?: Record<string, unknown>;
  /** Secret fields to clear explicitly. */
  clearSecrets?: string[];
  genericFields?: GenericFieldDef[];
}

export interface SecretBackend {
  load(id: string): string | undefined;
  save(id: string, value: string | undefined): void;
}

const N8N_TYPE_RE = /^[a-zA-Z][a-zA-Z0-9]{1,79}$/;
const FIELD_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const MAX_FIELD_CHARS = 8_000;

export function secretIdFor(credentialId: string): string {
  return `n8n-cred.${credentialId.toLowerCase()}`;
}

function nowIso(): string { return new Date().toISOString(); }

export class CredentialValidationError extends Error {}

export interface CredentialStore {
  list(): PublicCredential[];
  get(id: string): StoredCredential | undefined;
  findByName(name: string): StoredCredential | undefined;
  save(input: SaveCredentialInput): PublicCredential;
  remove(id: string): void;
  /** Main-process only: the decrypted secret values. Never send to the renderer. */
  getSecrets(id: string): Record<string, string>;
  update(id: string, patch: Partial<Pick<StoredCredential, 'status' | 'lastError' | 'statusNote' | 'n8nCredentialId' | 'syncedAt' | 'testedAt' | 'dirty'>>): PublicCredential | undefined;
}

/** Fields for a kind, including the user's list for `generic`. */
export function fieldSpecsFor(kind: CredentialKind, genericFields?: GenericFieldDef[]): CredentialFieldSpec[] {
  if (kind !== 'generic') return CREDENTIAL_KINDS[kind].fields;
  return (genericFields || []).map((g) => ({
    key: g.key, label: g.key, secret: !!g.secret, required: false, input: 'text' as const, n8nKey: g.key,
    tooltip: g.secret ? 'Secret field — stored encrypted.' : 'Plain field.',
  }));
}

export function createCredentialStore(opts: { filePath: string; secrets: SecretBackend }): CredentialStore {
  const { filePath, secrets } = opts;

  function readAll(): StoredCredential[] {
    try {
      if (!fs.existsSync(filePath)) return [];
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      throw new Error('HomeBot could not read its saved credentials list.');
    }
  }

  function writeAll(list: StoredCredential[]): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    // Belt and braces: a secret value can never be part of this file even if
    // a future field slips past validation — only the known shape is written.
    const clean = list.map((c) => ({
      id: c.id, name: c.name, kind: c.kind, n8nType: c.n8nType, fields: c.fields,
      secretFieldsSet: c.secretFieldsSet, genericFields: c.genericFields,
      status: c.status, lastError: c.lastError, statusNote: c.statusNote,
      n8nCredentialId: c.n8nCredentialId, syncedAt: c.syncedAt, testedAt: c.testedAt,
      dirty: c.dirty, createdAt: c.createdAt, updatedAt: c.updatedAt,
    }));
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  }

  function loadSecrets(id: string): Record<string, string> {
    const raw = secrets.load(secretIdFor(id));
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch { return {}; }
  }

  const store: CredentialStore = {
    list: () => readAll().map((c) => ({ ...c })),

    get: (id) => readAll().find((c) => c.id === id),

    findByName: (name) => {
      const n = name.trim().toLowerCase();
      return readAll().find((c) => c.name.trim().toLowerCase() === n);
    },

    save(input) {
      const list = readAll();
      const existing = input.id ? list.find((c) => c.id === input.id) : undefined;
      if (input.id && !existing) throw new CredentialValidationError('That credential no longer exists.');

      const name = String(input.name ?? '').trim();
      if (!name) throw new CredentialValidationError('Give the credential a name.');
      if (name.length > 80) throw new CredentialValidationError('Keep the name under 80 characters.');
      if (list.some((c) => c.id !== existing?.id && c.name.trim().toLowerCase() === name.toLowerCase())) {
        throw new CredentialValidationError(`A credential called "${name}" already exists. Names must be unique — workflows find credentials by name.`);
      }

      const kind = input.kind;
      if (!Object.prototype.hasOwnProperty.call(CREDENTIAL_KINDS, kind)) {
        throw new CredentialValidationError('Unknown credential type.');
      }
      if (existing && existing.kind !== kind) {
        throw new CredentialValidationError('The type of a saved credential cannot change. Delete it and add a new one.');
      }

      let n8nType = CREDENTIAL_KINDS[kind].n8nType;
      let genericFields: GenericFieldDef[] | undefined;
      if (kind === 'generic') {
        n8nType = String(input.n8nType ?? '').trim();
        if (!N8N_TYPE_RE.test(n8nType)) {
          throw new CredentialValidationError('Enter the n8n credential type name, for example "githubApi" (letters and digits only).');
        }
        genericFields = [];
        const seen = new Set<string>();
        for (const g of input.genericFields || []) {
          const key = String(g?.key ?? '').trim();
          if (!FIELD_KEY_RE.test(key)) throw new CredentialValidationError(`"${key}" is not a valid field name (letters, digits and _).`);
          if (seen.has(key)) throw new CredentialValidationError(`Field "${key}" is listed twice.`);
          seen.add(key);
          genericFields.push({ key, secret: !!g.secret });
        }
        if (!genericFields.length) throw new CredentialValidationError('Add at least one field.');
      }

      const specs = fieldSpecsFor(kind, genericFields);
      const fields: Record<string, string | number | boolean> = {};
      for (const spec of specs.filter((s) => !s.secret)) {
        let v: unknown = input.fields?.[spec.key];
        if (v === undefined || v === null || v === '') v = spec.defaultValue;
        if (v === undefined || v === '') {
          if (spec.required) throw new CredentialValidationError(`"${spec.label}" is required.`);
          continue;
        }
        if (spec.input === 'number') {
          const n = Number(v);
          if (!Number.isFinite(n) || n <= 0 || n > 65535) throw new CredentialValidationError(`"${spec.label}" must be a number.`);
          fields[spec.key] = n;
        } else if (spec.input === 'checkbox') {
          fields[spec.key] = v === true || v === 'true';
        } else {
          const s = String(v).trim();
          if (s.length > MAX_FIELD_CHARS) throw new CredentialValidationError(`"${spec.label}" is too long.`);
          if (spec.input === 'url' && s && !/^https?:\/\//i.test(s)) throw new CredentialValidationError(`"${spec.label}" must start with http:// or https://.`);
          if (spec.input === 'select' && spec.options && !spec.options.some((o) => o.value === s)) {
            throw new CredentialValidationError(`"${spec.label}" has an unknown option.`);
          }
          if (s) fields[spec.key] = s;
          else if (spec.required) throw new CredentialValidationError(`"${spec.label}" is required.`);
        }
      }

      const id = existing?.id ?? randomUUID();
      const prevSecrets = existing ? loadSecrets(id) : {};
      const nextSecrets: Record<string, string> = {};
      const secretSpecs = specs.filter((s) => s.secret);
      const clear = new Set(input.clearSecrets || []);
      for (const spec of secretSpecs) {
        const typed = input.secrets?.[spec.key];
        if (typeof typed === 'string' && typed !== '') {
          if (typed.length > MAX_FIELD_CHARS) throw new CredentialValidationError(`"${spec.label}" is too long.`);
          nextSecrets[spec.key] = typed;
        } else if (!clear.has(spec.key) && prevSecrets[spec.key]) {
          nextSecrets[spec.key] = prevSecrets[spec.key];
        }
        if (spec.required && !nextSecrets[spec.key]) {
          throw new CredentialValidationError(`"${spec.label}" is required.`);
        }
      }

      const secretsChanged = JSON.stringify(Object.entries(prevSecrets).sort()) !== JSON.stringify(Object.entries(nextSecrets).sort());
      const fieldsChanged = !existing
        || existing.name !== name
        || existing.n8nType !== n8nType
        || JSON.stringify(existing.fields) !== JSON.stringify(fields)
        || JSON.stringify(existing.genericFields ?? null) !== JSON.stringify(genericFields ?? null);

      // Secrets first: if the OS cannot encrypt, nothing is written at all.
      if (secretsChanged || !existing) {
        secrets.save(secretIdFor(id), Object.keys(nextSecrets).length ? JSON.stringify(nextSecrets) : undefined);
      }

      const ts = nowIso();
      const record: StoredCredential = {
        ...(existing ?? { createdAt: ts, status: 'not_synced' as CredentialStatus, dirty: true }),
        id, name, kind, n8nType, fields,
        secretFieldsSet: Object.keys(nextSecrets).sort(),
        genericFields,
        updatedAt: ts,
      } as StoredCredential;
      if (existing && (secretsChanged || fieldsChanged)) {
        record.dirty = true;
        record.status = 'not_synced';
        record.lastError = undefined;
        record.statusNote = existing.n8nCredentialId ? 'Changed since the last sync — Test or deploy to update n8n.' : undefined;
      }
      const next = existing ? list.map((c) => (c.id === id ? record : c)) : [...list, record];
      writeAll(next);
      return { ...record };
    },

    remove(id) {
      const list = readAll();
      if (!list.some((c) => c.id === id)) return;
      secrets.save(secretIdFor(id), undefined);
      writeAll(list.filter((c) => c.id !== id));
    },

    getSecrets: (id) => loadSecrets(id),

    update(id, patch) {
      const list = readAll();
      const idx = list.findIndex((c) => c.id === id);
      if (idx === -1) return undefined;
      list[idx] = { ...list[idx], ...patch };
      writeAll(list);
      return { ...list[idx] };
    },
  };
  return store;
}

// ── App singleton (electron userData + config-manager secure store) ──

let appStore: CredentialStore | null = null;

/** Test hook: swap the store the IPC handlers and the deploy path use. */
export function setCredentialStoreForTests(store: CredentialStore | null): void {
  appStore = store;
}

export function getCredentialStore(): CredentialStore {
  if (appStore) return appStore;
  appStore = createCredentialStore({
    filePath: path.join(app.getPath('userData'), 'automation-credentials.json'),
    secrets: { load: loadIntegrationSecret, save: saveIntegrationSecret },
  });
  return appStore;
}
