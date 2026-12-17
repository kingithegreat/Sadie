/**
 * Google Drive source — read-only: find the plan doc and export it as text.
 * Uses drive.readonly-scoped tokens; nothing is written to Drive.
 */
import { SourceError, type HttpGet } from './http';
import type { GoogleAuth } from './tokens';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export interface PlanDocText { id: string; name: string; modifiedTime?: string; url: string; text: string }

/** Doc id from a bare id or a docs.google.com URL. */
export function docIdFrom(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const m = /\/d\/([A-Za-z0-9_-]{20,})/.exec(v) ?? /^([A-Za-z0-9_-]{20,})$/.exec(v.trim());
  return m?.[1];
}

export async function googleAccessToken(http: HttpGet, auth: GoogleAuth): Promise<string> {
  if (auth.refreshToken && auth.clientId) {
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: auth.refreshToken, client_id: auth.clientId, ...(auth.clientSecret ? { client_secret: auth.clientSecret } : {}) }).toString();
    let res;
    try {
      res = await http(TOKEN_URL, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeoutMs: 15_000 });
    } catch { throw new SourceError('Google sign-in unreachable'); }
    if (res.status >= 400) throw new SourceError(`Google sign-in refused (HTTP ${res.status}) — sign in again and update the refresh token`, res.status);
    try {
      const tok = (JSON.parse(res.body) as { access_token?: unknown }).access_token;
      if (typeof tok === 'string' && tok) return tok;
    } catch { /* fall through */ }
    throw new SourceError('Google sign-in returned no access token');
  }
  if (auth.accessToken) return auth.accessToken;
  throw new SourceError(auth.problem ?? 'Google sign-in missing');
}

async function driveGet(http: HttpGet, token: string, url: string): Promise<string> {
  let res;
  try { res = await http(url, { headers: { Authorization: `Bearer ${token}` }, timeoutMs: 20_000 }); }
  catch { throw new SourceError('Google Drive unreachable'); }
  if (res.status === 401) throw new SourceError('Google token expired or rejected (401)', 401);
  if (res.status === 403) throw new SourceError('Google Drive refused access (403) — the account needs read access to the plan doc', 403);
  if (res.status === 404) throw new SourceError('plan doc not found (404)', 404);
  if (res.status >= 400) throw new SourceError(`Google Drive returned HTTP ${res.status}`, res.status);
  return res.body;
}

export async function fetchPlanDoc(http: HttpGet, token: string, opts: { docId?: string; docName: string }): Promise<PlanDocText> {
  let id = docIdFrom(opts.docId);
  let name = opts.docName;
  let modifiedTime: string | undefined;
  if (!id) {
    const q = `name = '${opts.docName.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.document' and trashed = false`;
    const body = await driveGet(http, token, `${DRIVE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true`);
    let files: Array<{ id?: string; name?: string; modifiedTime?: string }> = [];
    try { files = (JSON.parse(body) as { files?: typeof files }).files ?? []; } catch { throw new SourceError('Google Drive returned invalid JSON'); }
    const f = files.find(x => x.id);
    if (!f?.id) throw new SourceError(`no Google Doc named "${opts.docName}" visible to this account`);
    id = f.id; name = f.name ?? name; modifiedTime = f.modifiedTime;
  } else {
    try {
      const meta = JSON.parse(await driveGet(http, token, `${DRIVE}/files/${id}?fields=name,modifiedTime&supportsAllDrives=true`)) as { name?: string; modifiedTime?: string };
      name = meta.name ?? name; modifiedTime = meta.modifiedTime;
    } catch (err) { if (err instanceof SourceError) throw err; }
  }
  const text = await driveGet(http, token, `${DRIVE}/files/${id}/export?mimeType=text%2Fplain`);
  return { id, name, modifiedTime, url: `https://docs.google.com/document/d/${id}/edit`, text };
}
