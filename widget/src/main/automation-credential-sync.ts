/**
 * automation-credential-sync.ts
 * Pushes Automation Center credentials into n8n through its public REST API
 * (`/api/v1/credentials`, `X-N8N-API-KEY`), tests them, and points workflow
 * nodes at them on deploy — so the user never has to open the n8n UI.
 *
 * Secrets: values come from the encrypted store, go into the request body to
 * the user's own n8n, and nowhere else. Errors are rebuilt as plain messages
 * (status + n8n's reason) — never a raw axios error, whose config carries the
 * API key header and the request body.
 */

import axios from 'axios';
import { n8nApiRequest, n8nConnectionSummary } from './n8n-api';
import {
  CredentialStore,
  PublicCredential,
  StoredCredential,
  fieldSpecsFor,
  getCredentialStore,
} from './automation-credentials';

type ApiFn = <T = any>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', apiPath: string, body?: object) => Promise<T>;

export interface SyncDeps {
  store: CredentialStore;
  api: ApiFn;
  hasApiKey: () => boolean;
  /** Plain HTTP for the local fallback tests (test URL, OAuth2 token). */
  http: { request: (cfg: any) => Promise<{ status: number; data: any }> };
}

function defaultDeps(): SyncDeps {
  return {
    store: getCredentialStore(),
    api: n8nApiRequest,
    hasApiKey: () => n8nConnectionSummary().hasApiKey,
    http: { request: (cfg) => axios.request(cfg) },
  };
}

function withDefaults(partial?: Partial<SyncDeps>): SyncDeps {
  if (partial && partial.store && partial.api && partial.hasApiKey && partial.http) return partial as SyncDeps;
  return { ...defaultDeps(), ...(partial || {}) };
}

const NO_KEY_MESSAGE = 'No n8n API key saved yet. Add it under "n8n connection" at the top of Credentials, then try again.';

/** Message of an error, without anything that could carry request data. */
function reason(err: any): string {
  const msg = typeof err?.message === 'string' ? err.message : String(err);
  return msg.slice(0, 400);
}

/** The `data` object n8n expects for this credential type. */
export function buildN8nCredentialData(cred: StoredCredential, secrets: Record<string, string>): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const spec of fieldSpecsFor(cred.kind, cred.genericFields)) {
    if (!spec.n8nKey) continue; // HomeBot-only (for example testUrl)
    const value = spec.secret ? secrets[spec.key] : cred.fields[spec.key];
    if (value === undefined || value === '') continue;
    data[spec.n8nKey] = value;
  }
  if (cred.kind === 'oauth2') data.grantType = 'clientCredentials';
  return data;
}

/** Create or update the n8n credential for a HomeBot credential. Returns the updated record. */
export async function syncCredential(id: string, partial?: Partial<SyncDeps>): Promise<PublicCredential> {
  const deps = withDefaults(partial);
  const cred = deps.store.get(id);
  if (!cred) throw new Error('That credential no longer exists.');
  if (!deps.hasApiKey()) {
    return deps.store.update(id, { status: 'failed', lastError: NO_KEY_MESSAGE })!;
  }
  const body = { name: cred.name, type: cred.n8nType, data: buildN8nCredentialData(cred, deps.store.getSecrets(id)) };

  try {
    let n8nId = cred.n8nCredentialId;
    if (n8nId) {
      try {
        await deps.api('PATCH', `/credentials/${encodeURIComponent(n8nId)}`, body);
      } catch (err: any) {
        if (err?.status === 404) {
          // Deleted in n8n behind our back — make a fresh one.
          n8nId = undefined;
        } else if (err?.status === 405) {
          // Older n8n without PATCH: replace it. Workflows deployed after this
          // point use the new id; the old one is removed best-effort.
          const old = n8nId;
          n8nId = undefined;
          const created = await deps.api<{ id?: string | number }>('POST', '/credentials', body);
          n8nId = String(created?.id ?? '');
          if (!n8nId) throw new Error('n8n did not return a credential id');
          try { await deps.api('DELETE', `/credentials/${encodeURIComponent(old)}`); } catch { /* best effort */ }
        } else {
          throw err;
        }
      }
    }
    if (!n8nId) {
      const created = await deps.api<{ id?: string | number }>('POST', '/credentials', body);
      n8nId = created?.id !== undefined && created?.id !== null ? String(created.id) : '';
      if (!n8nId) throw new Error('n8n did not return a credential id');
    }
    console.log(`[Credentials] Synced "${cred.name}" (${cred.n8nType}) to n8n as ${n8nId}`);
    return deps.store.update(id, {
      n8nCredentialId: n8nId,
      syncedAt: new Date().toISOString(),
      dirty: false,
      status: 'connected',
      lastError: undefined,
      statusNote: 'Synced to n8n — press Test to check it works.',
    })!;
  } catch (err: any) {
    const message = `Could not save it to n8n: ${reason(err)}`;
    console.warn(`[Credentials] Sync failed for "${cred.name}": ${reason(err)}`);
    deps.store.update(id, { status: 'failed', lastError: message });
    throw new Error(message);
  }
}

/** Local check for types n8n cannot test itself. Returns null when there is nothing to check. */
async function localTest(cred: StoredCredential, secrets: Record<string, string>, deps: SyncDeps): Promise<{ ok: boolean; message: string } | null> {
  try {
    if ((cred.kind === 'apiKeyHeader' || cred.kind === 'basicAuth') && cred.fields.testUrl) {
      const url = String(cred.fields.testUrl);
      const cfg: any = { method: 'GET', url, timeout: 8000, validateStatus: () => true, maxRedirects: 3 };
      if (cred.kind === 'apiKeyHeader') cfg.headers = { [String(cred.fields.headerName)]: secrets.headerValue };
      else cfg.auth = { username: String(cred.fields.user ?? ''), password: secrets.password ?? '' };
      const res = await deps.http.request(cfg);
      if (res.status === 401 || res.status === 403) return { ok: false, message: `The test URL rejected it (HTTP ${res.status}).` };
      if (res.status >= 200 && res.status < 400) return { ok: true, message: `The test URL accepted it (HTTP ${res.status}).` };
      return { ok: false, message: `The test URL answered HTTP ${res.status}.` };
    }
    if (cred.kind === 'oauth2' && cred.fields.accessTokenUrl) {
      const params = new URLSearchParams({ grant_type: 'client_credentials' });
      if (cred.fields.scope) params.set('scope', String(cred.fields.scope));
      const cfg: any = {
        method: 'POST', url: String(cred.fields.accessTokenUrl), timeout: 8000, validateStatus: () => true,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      };
      if (cred.fields.authentication === 'body') {
        params.set('client_id', String(cred.fields.clientId ?? ''));
        params.set('client_secret', secrets.clientSecret ?? '');
      } else {
        cfg.auth = { username: String(cred.fields.clientId ?? ''), password: secrets.clientSecret ?? '' };
      }
      cfg.data = params.toString();
      const res = await deps.http.request(cfg);
      if (res.status >= 200 && res.status < 300 && res.data && typeof res.data === 'object' && res.data.access_token) {
        return { ok: true, message: 'The token URL issued an access token.' };
      }
      const why = typeof res.data?.error === 'string' ? ` (${String(res.data.error).slice(0, 80)})` : '';
      return { ok: false, message: `The token URL refused the client id/secret: HTTP ${res.status}${why}.` };
    }
  } catch (err: any) {
    return { ok: false, message: `Could not reach the test address: ${err?.code || reason(err)}` };
  }
  return null;
}

/**
 * Sync if needed, then test: n8n's own credential test first; HomeBot's local
 * check for types n8n has no test for. Always resolves with the updated record.
 */
export async function testCredential(id: string, partial?: Partial<SyncDeps>): Promise<PublicCredential> {
  const deps = withDefaults(partial);
  let cred = deps.store.get(id);
  if (!cred) throw new Error('That credential no longer exists.');
  if (!deps.hasApiKey()) {
    return deps.store.update(id, { status: 'failed', lastError: NO_KEY_MESSAGE, testedAt: new Date().toISOString() })!;
  }
  if (!cred.n8nCredentialId || cred.dirty) {
    try { cred = await syncCredential(id, deps); } catch { return deps.store.get(id)!; }
  }
  const secrets = deps.store.getSecrets(id);
  const testedAt = new Date().toISOString();

  let n8nResult: { status?: string; message?: string } | null = null;
  try {
    n8nResult = await deps.api('POST', `/credentials/${encodeURIComponent(cred.n8nCredentialId!)}/test`);
  } catch (err: any) {
    if (err?.status === 404 && /not found/i.test(reason(err)) && /Credential/i.test(reason(err))) {
      // The n8n copy was deleted. Re-create it once and test again.
      deps.store.update(id, { n8nCredentialId: undefined, dirty: true });
      try { await syncCredential(id, deps); } catch { return deps.store.get(id)!; }
      return testCredential(id, deps);
    }
    if (err?.status !== 404 && err?.status !== 405) {
      return deps.store.update(id, { status: 'failed', lastError: `n8n could not test it: ${reason(err)}`, testedAt })!;
    }
    // Older n8n without the test endpoint — fall through to the local check.
  }

  const noTester = !n8nResult || /no testing function/i.test(String(n8nResult.message || ''));
  if (n8nResult && !noTester) {
    if (n8nResult.status === 'OK') {
      return deps.store.update(id, { status: 'connected', lastError: undefined, statusNote: `n8n test passed: ${String(n8nResult.message || 'OK').slice(0, 200)}`, testedAt })!;
    }
    return deps.store.update(id, { status: 'failed', lastError: `n8n test failed: ${String(n8nResult.message || 'unknown error').slice(0, 300)}`, testedAt })!;
  }

  const local = await localTest(cred, secrets, deps);
  if (local) {
    return local.ok
      ? deps.store.update(id, { status: 'connected', lastError: undefined, statusNote: local.message, testedAt })!
      : deps.store.update(id, { status: 'failed', lastError: local.message, testedAt })!;
  }
  return deps.store.update(id, {
    status: 'connected',
    lastError: undefined,
    statusNote: 'Saved in n8n. n8n has no built-in test for this type' +
      (cred.kind === 'apiKeyHeader' || cred.kind === 'basicAuth' ? ' — add a Test URL to check the key itself.' : '.'),
    testedAt,
  })!;
}

/** Remove the n8n copy. A credential n8n no longer has counts as removed. */
export async function deleteRemoteCredential(cred: StoredCredential, partial?: Partial<SyncDeps>): Promise<void> {
  if (!cred.n8nCredentialId) return;
  const deps = withDefaults(partial);
  if (!deps.hasApiKey()) throw new Error(NO_KEY_MESSAGE);
  try {
    await deps.api('DELETE', `/credentials/${encodeURIComponent(cred.n8nCredentialId)}`);
  } catch (err: any) {
    if (err?.status === 404) return;
    throw new Error(reason(err));
  }
}

/**
 * Point every node's `credentials` entry at the matching HomeBot credential,
 * syncing it to n8n first when it has never been synced or changed since.
 *
 * Matching: same n8n credential type AND same name (case-insensitive). An
 * entry that already carries an id and has no HomeBot match is left alone —
 * it refers to a credential that already exists in n8n. An entry with no id
 * and no match fails the deploy with a message naming what to add, instead
 * of deploying a workflow that cannot run.
 */
export async function wireWorkflowCredentials<T extends object>(workflow: T, partial?: Partial<SyncDeps>): Promise<T> {
  const nodes = (workflow as any)?.nodes;
  if (!Array.isArray(nodes)) return workflow;
  const refs: Array<{ node: any; type: string; ref: any }> = [];
  for (const node of nodes) {
    const creds = node?.credentials;
    if (!creds || typeof creds !== 'object' || Array.isArray(creds)) continue;
    for (const [type, ref] of Object.entries(creds)) refs.push({ node, type, ref });
  }
  if (!refs.length) return workflow;

  const deps = withDefaults(partial);
  const synced = new Map<string, PublicCredential>();
  const missing: string[] = [];
  const out = { ...(workflow as any), nodes: nodes.map((n: any) => (n?.credentials ? { ...n, credentials: { ...n.credentials } } : n)) };

  for (const { node, type, ref } of refs) {
    const name = typeof ref === 'string' ? ref : String((ref as any)?.name ?? '');
    const existingId = typeof ref === 'object' && ref ? (ref as any).id : undefined;
    const match = name ? deps.store.findByName(name) : undefined;
    const target = out.nodes[nodes.indexOf(node)];
    if (!match || match.n8nType !== type) {
      if (existingId) continue;
      missing.push(`"${name || '(unnamed)'}" (${type}) for node "${node?.name ?? '?'}"`);
      continue;
    }
    let cred = synced.get(match.id);
    if (!cred) {
      cred = (!match.n8nCredentialId || match.dirty) ? await syncCredential(match.id, deps) : match;
      synced.set(match.id, cred);
    }
    target.credentials[type] = { id: cred.n8nCredentialId, name: cred.name };
  }

  if (missing.length) {
    throw new Error(
      `This workflow needs credentials HomeBot does not have: ${missing.join('; ')}. ` +
      'Add them in Automation Center → Credentials with exactly that name and type, then deploy again.'
    );
  }
  return out as T;
}
