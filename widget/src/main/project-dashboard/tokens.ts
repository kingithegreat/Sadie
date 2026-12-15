/**
 * Token lookup from the Automation Center credential store (#516). Tokens are
 * read in the main process at refresh time and never written anywhere else.
 */
import type { CredentialStore, StoredCredential } from '../automation-credentials';
import { normaliseToken } from './github';

export interface ResolvedToken { token?: string; credentialName?: string; problem?: string }
export interface GoogleAuth { accessToken?: string; refreshToken?: string; clientId?: string; clientSecret?: string; credentialName?: string; problem?: string }

function find(store: CredentialStore, name: string, n8nTypes: string[]): StoredCredential | undefined {
  const byName = name ? store.findByName(name) : undefined;
  if (byName) return byName;
  const lc = n8nTypes.map(t => t.toLowerCase());
  return store.list().find(c => lc.includes((c.n8nType || '').toLowerCase()));
}

export function resolveGithubToken(store: CredentialStore | undefined, name: string): ResolvedToken {
  if (!store) return { problem: 'credential store unavailable' };
  let cred: StoredCredential | undefined;
  try { cred = find(store, name, ['githubApi']); } catch { return { problem: 'credential store unreadable' }; }
  if (!cred) return { problem: `GitHub token missing — add a credential named "${name}" in Automation Center → Credentials` };
  let secrets: Record<string, string>;
  try { secrets = store.getSecrets(cred.id); } catch { return { credentialName: cred.name, problem: 'GitHub token could not be decrypted on this PC' }; }
  const raw = cred.kind === 'apiKeyHeader' ? secrets.headerValue
    : cred.kind === 'basicAuth' ? secrets.password
    : secrets.accessToken ?? secrets.token ?? secrets.apiKey ?? secrets.pat;
  const token = normaliseToken(raw);
  return token ? { token, credentialName: cred.name } : { credentialName: cred.name, problem: `credential "${cred.name}" has no token value (expected field accessToken)` };
}

export function resolveGoogleAuth(store: CredentialStore | undefined, name: string): GoogleAuth {
  if (!store) return { problem: 'credential store unavailable' };
  let cred: StoredCredential | undefined;
  try { cred = find(store, name, ['googleDriveOAuth2Api', 'googleOAuth2Api', 'googleDocsOAuth2Api']); } catch { return { problem: 'credential store unreadable' }; }
  if (!cred) return { problem: `Google sign-in missing — add a credential named "${name}" in Automation Center → Credentials` };
  let secrets: Record<string, string>;
  try { secrets = store.getSecrets(cred.id); } catch { return { credentialName: cred.name, problem: 'Google credential could not be decrypted on this PC' }; }
  const field = (k: string): string | undefined => {
    const v = secrets[k] ?? cred!.fields[k];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  const out: GoogleAuth = {
    credentialName: cred.name,
    accessToken: normaliseToken(field('accessToken') ?? (cred.kind === 'apiKeyHeader' ? secrets.headerValue : undefined)),
    refreshToken: field('refreshToken'),
    clientId: field('clientId'),
    clientSecret: field('clientSecret'),
  };
  if (!out.accessToken && !(out.refreshToken && out.clientId)) {
    out.problem = `credential "${cred.name}" needs refreshToken + clientId (+ clientSecret), or accessToken`;
  }
  return out;
}
