import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import * as http from 'http';
import type { AddressInfo } from 'net';
import type {
  GoogleDriveAccount,
  GoogleDriveConnectionStatus,
  GoogleDriveFileContent,
  GoogleDriveFileItem,
} from '../../shared/gdrive-connection';
import { requestProviderEndpoint } from '../utils/provider-network-policy';

export const GDRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ABOUT_URL = 'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,photoLink)';
const FILES_API_BASE = 'https://www.googleapis.com/drive/v3/files';
const CANCELLED = 'Google Drive sign-in was cancelled. You can try again when Online access is enabled.';
const MAX_JSON_BYTES = 2_000_000;
const MAX_TEXT_DOWNLOAD_BYTES = 1_500_000;

interface DesktopClient {
  id: string;
  secret?: string;
}

interface GoogleTokens {
  access: string;
  refresh: string;
  expiresAt: number;
  scope?: string;
}

interface SavedDriveConnection {
  version: 1;
  client: DesktopClient;
  tokens?: GoogleTokens;
  account?: GoogleDriveAccount;
  recentFiles?: GoogleDriveFileItem[];
  lastChecked?: string;
}

export type DriveRequestKind = 'token' | 'json' | 'text';

export interface DriveRequestParams {
  url: string;
  method?: 'GET' | 'POST';
  access?: string;
  form?: Record<string, string>;
}

export interface GoogleDriveConnectionDependencies {
  load: () => string | undefined;
  save: (value: string | undefined) => void;
  loadYouTubeSecret?: () => string | undefined;
  assertAccess: () => void;
  openBrowser: (url: string) => Promise<void>;
  request?: (kind: DriveRequestKind, params: DriveRequestParams, signal: AbortSignal) => Promise<any>;
  timeoutMs?: number;
}

/** Only deliberately authored errors cross IPC; remote bodies are never echoed raw. */
export class GoogleDriveConnectionError extends Error {
  constructor(message: string, readonly needsSignIn = false) {
    super(message);
  }
}

function tokenString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\s\x00-\x1f\x7f]/.test(value);
}

function desktopClient(value: any): DesktopClient {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.client_id !== 'string' ||
    !/^[\w-]{1,200}\.apps\.googleusercontent\.com$/.test(value.client_id) ||
    (value.client_secret !== undefined && !tokenString(value.client_secret))
  ) {
    throw new GoogleDriveConnectionError(
      'Choose the JSON file downloaded for a Google Desktop app OAuth client from Google Cloud Console.'
    );
  }
  // Never trust auth_uri, token_uri, or redirect_uris supplied by an imported JSON.
  return {
    id: value.client_id,
    ...(value.client_secret ? { secret: value.client_secret } : {}),
  };
}

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\x00-\x1f\x7f]/g, ' ').trim();
}

function sanitizeFileItem(raw: any): GoogleDriveFileItem | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.name !== 'string') return null;
  const mimeType = typeof raw.mimeType === 'string' ? raw.mimeType : 'application/octet-stream';
  return {
    id: raw.id.slice(0, 200),
    name: raw.name.slice(0, 300),
    mimeType: mimeType.slice(0, 200),
    ...(typeof raw.modifiedTime === 'string' ? { modifiedTime: raw.modifiedTime } : {}),
    ...(typeof raw.size === 'string' ? { size: raw.size } : {}),
    ...(typeof raw.webViewLink === 'string' && raw.webViewLink.startsWith('https://')
      ? { webViewLink: raw.webViewLink }
      : {}),
    isFolder: mimeType === 'application/vnd.google-apps.folder',
  };
}

function isReadableTextFile(mimeType: string, name: string): boolean {
  const lowerMime = mimeType.toLowerCase();
  if (lowerMime.startsWith('text/')) return true;
  if (
    lowerMime === 'application/json' ||
    lowerMime === 'application/xml' ||
    lowerMime === 'application/javascript' ||
    lowerMime === 'application/x-subrip' ||
    lowerMime === 'application/yaml' ||
    lowerMime === 'application/x-yaml'
  ) {
    return true;
  }
  return /\.(txt|md|markdown|json|csv|tsv|srt|vtt|yaml|yml|xml|html|css|js|ts|tsx|jsx|py|sh|ps1|log|ini|cfg)$/i.test(name);
}

function googleDriveRequest(
  kind: DriveRequestKind,
  params: DriveRequestParams,
  signal: AbortSignal,
): Promise<any> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new GoogleDriveConnectionError(CANCELLED));
      return;
    }
    const body = kind === 'token' && params.form ? new URLSearchParams(params.form).toString() : '';
    const method = params.method || (kind === 'token' ? 'POST' : 'GET');
    const maxBytes = kind === 'text' ? MAX_TEXT_DOWNLOAD_BYTES : MAX_JSON_BYTES;
    const failed = () =>
      reject(new GoogleDriveConnectionError('Google Drive could not be reached. Check your internet connection and try again.'));

    const headers: Record<string, string | number> =
      kind === 'token'
        ? {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': Buffer.byteLength(body),
            Accept: 'application/json',
          }
        : {
            Authorization: `Bearer ${params.access || ''}`,
            Accept: kind === 'text' ? 'text/plain, text/csv, */*' : 'application/json',
          };

    const req = requestProviderEndpoint(params.url, 'Google Drive', { method, timeout: 20_000, headers }, (response) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      let truncated = false;
      response.on('data', (chunk) => {
        const buf = Buffer.from(chunk);
        if (bytes + buf.length > maxBytes) {
          if (kind === 'text') {
            const remaining = Math.max(0, maxBytes - bytes);
            if (remaining > 0) chunks.push(buf.subarray(0, remaining));
            truncated = true;
            req.destroy();
            return;
          }
          req.destroy();
          failed();
          return;
        }
        bytes += buf.length;
        chunks.push(buf);
      });
      response.on('error', (err: any) => {
        if (truncated && kind === 'text') {
          resolve({ text: Buffer.concat(chunks).toString('utf8'), truncated: true });
          return;
        }
        if (err && signal.aborted) {
          reject(new GoogleDriveConnectionError(CANCELLED));
          return;
        }
        failed();
      });
      response.on('end', () => {
        if (signal.aborted) {
          reject(new GoogleDriveConnectionError(CANCELLED));
          return;
        }
        const status = response.statusCode || 0;
        const rawText = Buffer.concat(chunks).toString('utf8');
        if (status < 200 || status >= 300) {
          let parsedErr: any;
          try {
            parsedErr = JSON.parse(rawText);
          } catch {
            /* ignore */
          }
          if (status === 401 || parsedErr?.error === 'invalid_grant') {
            reject(new GoogleDriveConnectionError('Google Drive sign-in expired or was revoked. Sign in again.', true));
          } else if (status === 403) {
            reject(
              new GoogleDriveConnectionError(
                'Google denied Drive access. Make sure the Google Drive API is enabled in your Google Cloud project and allow Drive permission when signing in.'
              )
            );
          } else if (status === 404) {
            reject(new GoogleDriveConnectionError('That Google Drive file or folder was not found.'));
          } else if (status === 429) {
            reject(new GoogleDriveConnectionError('Google Drive rate-limited the request. Wait a moment and try again.'));
          } else {
            reject(
              new GoogleDriveConnectionError(
                'Google Drive could not complete this request. Check your Desktop app credentials and OAuth test-user settings, then try again.'
              )
            );
          }
          return;
        }
        if (kind === 'text') {
          resolve({ text: rawText, truncated });
          return;
        }
        try {
          resolve(JSON.parse(rawText));
        } catch {
          reject(new GoogleDriveConnectionError('Google Drive returned an unreadable response. Try again.'));
        }
      });
    });

    const abort = () => {
      req.destroy();
      reject(new GoogleDriveConnectionError(CANCELLED));
    };
    signal.addEventListener('abort', abort, { once: true });
    req.on('close', () => signal.removeEventListener('abort', abort));
    req.on('error', () => {
      if (signal.aborted) reject(new GoogleDriveConnectionError(CANCELLED));
      else failed();
    });
    req.on('timeout', () => {
      req.destroy();
      failed();
    });
    req.end(body || undefined);
  });
}

/** One transient loopback listener per sign-in; no externally reachable server. */
async function authorizationCallback(
  state: string,
  signal: AbortSignal,
): Promise<{ redirect: string; code: Promise<string> }> {
  let settle: (value: string | Error) => void = () => {};
  const code = new Promise<string>((resolve, reject) => {
    settle = (value) => (value instanceof Error ? reject(value) : resolve(value));
  });
  void code.catch(() => {});
  let finished = false;
  let expectedHost = '';

  const close = (value: string | Error) => {
    if (finished) return;
    finished = true;
    signal.removeEventListener('abort', abort);
    server.close();
    server.closeIdleConnections();
    settle(value);
  };

  const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Connection', 'close');

    const invalid = () => {
      res.statusCode = 400;
      res.end('This sign-in response is not valid. Return to HomeBot.');
    };
    if (
      finished ||
      req.method !== 'GET' ||
      req.headers.host !== expectedHost ||
      !req.url?.startsWith('/') ||
      req.url.length > 8192
    ) {
      invalid();
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url, `http://${expectedHost}`);
    } catch {
      invalid();
      return;
    }
    const returned = url.searchParams.get('state') || '';
    if (
      url.host !== expectedHost ||
      url.pathname !== '/oauth2callback' ||
      url.searchParams.getAll('state').length !== 1 ||
      !/^[a-f0-9]{64}$/.test(returned) ||
      !timingSafeEqual(Buffer.from(returned), Buffer.from(state))
    ) {
      invalid();
      return;
    }
    if (url.searchParams.has('error')) {
      res.end('Google Drive sign-in was not completed. Return to HomeBot to try again.');
      close(new GoogleDriveConnectionError('Google Drive sign-in was declined. Your existing connection was kept.'));
      return;
    }
    const value = url.searchParams.get('code');
    if (url.searchParams.getAll('code').length !== 1 || !tokenString(value)) {
      invalid();
      return;
    }
    res.end('Google Drive sign-in complete! You can close this tab and return to HomeBot.');
    close(value);
  });

  const abort = () => {
    close(new GoogleDriveConnectionError(CANCELLED));
    server.closeAllConnections();
  };
  server.unref();
  await new Promise<void>((resolve, reject) => {
    server.once('error', () => {
      const err = new GoogleDriveConnectionError('HomeBot could not open the local sign-in callback. Try again.');
      close(err);
      reject(err);
    });
    server.listen(0, '127.0.0.1', () => resolve());
  });
  expectedHost = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  return { redirect: `http://${expectedHost}/oauth2callback`, code };
}

export class GoogleDriveConnection {
  private operation?: AbortController;

  constructor(private readonly dependencies: GoogleDriveConnectionDependencies) {}

  private load(): SavedDriveConnection | undefined {
    try {
      const raw = this.dependencies.load();
      if (!raw) return undefined;
      const saved = JSON.parse(raw) as SavedDriveConnection;
      if (saved.version !== 1) throw new Error();
      desktopClient({ client_id: saved.client?.id, client_secret: saved.client?.secret });
      if (
        saved.tokens &&
        (!tokenString(saved.tokens.access) ||
          !tokenString(saved.tokens.refresh) ||
          !Number.isFinite(saved.tokens.expiresAt))
      ) {
        throw new Error();
      }
      if (saved.account && (typeof saved.account.email !== 'string' || !saved.account.email.includes('@'))) {
        throw new Error();
      }
      if (saved.lastChecked !== undefined && (typeof saved.lastChecked !== 'string' || !Number.isFinite(Date.parse(saved.lastChecked)))) {
        throw new Error();
      }
      return saved;
    } catch {
      throw new GoogleDriveConnectionError(
        'HomeBot cannot read this saved Google Drive connection. Remove it and import your Desktop app JSON again.'
      );
    }
  }

  private save(value: SavedDriveConnection | undefined): void {
    try {
      this.dependencies.save(value ? JSON.stringify(value) : undefined);
    } catch {
      throw new GoogleDriveConnectionError('HomeBot could not save the Google Drive connection securely.');
    }
  }

  private readYouTubeClient(): DesktopClient | undefined {
    try {
      const raw = this.dependencies.loadYouTubeSecret?.();
      if (!raw) return undefined;
      const parsed = JSON.parse(raw);
      return desktopClient({ client_id: parsed?.client?.id, client_secret: parsed?.client?.secret });
    } catch {
      return undefined;
    }
  }

  status(): GoogleDriveConnectionStatus {
    const saved = this.load();
    const canReuseYouTubeClient = !saved && !!this.readYouTubeClient();
    return {
      configured: !!saved,
      signedIn: !!saved?.tokens,
      busy: !!this.operation,
      account: saved?.account,
      recentFiles: Array.isArray(saved?.recentFiles) ? saved.recentFiles.slice(0, 8) : [],
      lastChecked: saved?.lastChecked,
      canReuseYouTubeClient,
    };
  }

  importClient(raw: string): GoogleDriveConnectionStatus {
    if (this.operation) throw new GoogleDriveConnectionError('Finish or cancel the current sign-in attempt first.');
    let parsed: any;
    try {
      if (typeof raw !== 'string' || Buffer.byteLength(raw) > 65_536) throw new Error();
      parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch {
      throw new GoogleDriveConnectionError('Choose a valid Desktop app JSON file downloaded from Google Cloud.');
    }
    const client = desktopClient(parsed?.installed ?? parsed);
    const previous = this.load();
    if (previous?.client.id === client.id && previous.client.secret === client.secret) return this.status();
    if (previous?.tokens) {
      throw new GoogleDriveConnectionError('Disconnect the saved Google Drive connection before switching Google projects.');
    }
    this.save({ version: 1, client });
    return this.status();
  }

  reuseYouTubeClient(): GoogleDriveConnectionStatus {
    if (this.operation) throw new GoogleDriveConnectionError('Finish or cancel the current sign-in attempt first.');
    const ytClient = this.readYouTubeClient();
    if (!ytClient) {
      throw new GoogleDriveConnectionError('No saved YouTube Google Desktop app JSON was found. Import your JSON file instead.');
    }
    const previous = this.load();
    if (previous?.tokens) {
      throw new GoogleDriveConnectionError('Disconnect the saved Google Drive connection before switching Google projects.');
    }
    this.save({ version: 1, client: ytClient });
    return this.status();
  }

  cancel(): GoogleDriveConnectionStatus {
    this.operation?.abort();
    return this.status();
  }

  remove(): GoogleDriveConnectionStatus {
    this.operation?.abort();
    this.save(undefined);
    return this.status();
  }

  private check(signal: AbortSignal): void {
    if (signal.aborted) throw new GoogleDriveConnectionError(CANCELLED);
    try {
      this.dependencies.assertAccess();
    } catch {
      throw new GoogleDriveConnectionError(
        'Google Drive needs Online access enabled in Settings. Enable Online access and try again.'
      );
    }
  }

  private async run(
    kind: 'connect' | 'refresh',
    action: (signal: AbortSignal) => Promise<void>,
  ): Promise<GoogleDriveConnectionStatus> {
    if (this.operation) throw new GoogleDriveConnectionError('A Google Drive sign-in is already in progress.');
    const op = new AbortController();
    this.check(op.signal);
    this.operation = op;
    const timer = setTimeout(() => op.abort(), this.dependencies.timeoutMs ?? 120_000);
    const watch = setInterval(() => {
      try {
        this.check(op.signal);
      } catch {
        op.abort();
      }
    }, 250);
    timer.unref();
    watch.unref();
    try {
      await action(op.signal);
    } catch (error) {
      if (kind === 'refresh' && error instanceof GoogleDriveConnectionError && error.needsSignIn && !op.signal.aborted) {
        const saved = this.load();
        if (saved) this.save({ version: 1, client: saved.client });
      }
      if (error instanceof GoogleDriveConnectionError) throw error;
      throw new GoogleDriveConnectionError('Google Drive could not complete the connection. Try again.');
    } finally {
      clearTimeout(timer);
      clearInterval(watch);
      op.abort();
      if (this.operation === op) this.operation = undefined;
    }
    return this.status();
  }

  private async request(kind: DriveRequestKind, params: DriveRequestParams, signal: AbortSignal): Promise<any> {
    this.check(signal);
    const result = await (this.dependencies.request || googleDriveRequest)(kind, params, signal);
    this.check(signal);
    return result;
  }

  private parseTokens(response: any, refresh?: string): GoogleTokens {
    const validScope =
      response.scope === undefined ||
      (typeof response.scope === 'string' &&
        response.scope
          .split(' ')
          .some((s: string) => s === GDRIVE_READONLY_SCOPE || s === 'https://www.googleapis.com/auth/drive'));
    if (
      !tokenString(response?.access_token) ||
      !tokenString(response?.refresh_token ?? refresh) ||
      typeof response.expires_in !== 'number' ||
      response.expires_in <= 0 ||
      response.expires_in > 86_400 ||
      String(response.token_type).toLowerCase() !== 'bearer' ||
      !validScope
    ) {
      throw new GoogleDriveConnectionError(
        'Google did not return Google Drive read permission. Sign in again and allow Drive access.'
      );
    }
    return {
      access: response.access_token,
      refresh: response.refresh_token ?? refresh,
      expiresAt: Date.now() + response.expires_in * 1000,
      scope: typeof response.scope === 'string' ? response.scope : undefined,
    };
  }

  private async fetchAccount(access: string, signal: AbortSignal): Promise<GoogleDriveAccount> {
    const data = await this.request('json', { url: ABOUT_URL, access }, signal);
    const user = data?.user;
    if (!user || typeof user.emailAddress !== 'string' || !user.emailAddress.includes('@')) {
      throw new GoogleDriveConnectionError('Google Drive did not return account details. Check that Drive API is enabled.');
    }
    return {
      email: user.emailAddress.slice(0, 254),
      ...(typeof user.displayName === 'string' ? { displayName: user.displayName.slice(0, 200) } : {}),
      ...(typeof user.photoLink === 'string' && user.photoLink.startsWith('https://')
        ? { photoLink: user.photoLink }
        : {}),
    };
  }

  private async fetchRecentPreview(access: string, signal: AbortSignal): Promise<GoogleDriveFileItem[]> {
    try {
      const url = new URL(FILES_API_BASE);
      url.searchParams.set('q', 'trashed = false');
      url.searchParams.set('pageSize', '8');
      url.searchParams.set('orderBy', 'modifiedTime desc');
      url.searchParams.set('fields', 'files(id,name,mimeType,modifiedTime,size,webViewLink)');
      url.searchParams.set('includeItemsFromAllDrives', 'true');
      url.searchParams.set('supportsAllDrives', 'true');
      const data = await this.request('json', { url: url.toString(), access }, signal);
      if (!Array.isArray(data?.files)) return [];
      return data.files.map(sanitizeFileItem).filter((f: GoogleDriveFileItem | null): f is GoogleDriveFileItem => !!f);
    } catch {
      return [];
    }
  }

  connect(): Promise<GoogleDriveConnectionStatus> {
    return this.run('connect', async (signal) => {
      const saved = this.load();
      if (!saved) throw new GoogleDriveConnectionError('Import your Google Desktop app JSON first.');
      const verifier = randomBytes(32).toString('base64url');
      const state = randomBytes(32).toString('hex');
      const callback = await authorizationCallback(state, signal);
      this.check(signal);

      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({
        client_id: saved.client.id,
        redirect_uri: callback.redirect,
        response_type: 'code',
        scope: GDRIVE_READONLY_SCOPE,
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        access_type: 'offline',
        prompt: 'consent select_account',
      }).toString();

      await this.dependencies.openBrowser(url.toString());
      this.check(signal);
      const code = await callback.code;
      const tokens = this.parseTokens(
        await this.request(
          'token',
          {
            url: TOKEN_URL,
            method: 'POST',
            form: {
              client_id: saved.client.id,
              ...(saved.client.secret ? { client_secret: saved.client.secret } : {}),
              code,
              code_verifier: verifier,
              redirect_uri: callback.redirect,
              grant_type: 'authorization_code',
            },
          },
          signal,
        ),
      );
      const account = await this.fetchAccount(tokens.access, signal);
      const recentFiles = await this.fetchRecentPreview(tokens.access, signal);
      this.check(signal);
      this.save({
        ...saved,
        tokens,
        account,
        recentFiles,
        lastChecked: new Date().toISOString(),
      });
    });
  }

  refresh(): Promise<GoogleDriveConnectionStatus> {
    return this.run('refresh', async (signal) => {
      const saved = this.load();
      if (!saved?.tokens) throw new GoogleDriveConnectionError('Sign in to Google Drive first.');
      let tokens = saved.tokens;
      if (tokens.expiresAt < Date.now() + 60_000) {
        tokens = this.parseTokens(
          await this.request(
            'token',
            {
              url: TOKEN_URL,
              method: 'POST',
              form: {
                client_id: saved.client.id,
                ...(saved.client.secret ? { client_secret: saved.client.secret } : {}),
                refresh_token: tokens.refresh,
                grant_type: 'refresh_token',
              },
            },
            signal,
          ),
          tokens.refresh,
        );
      }
      const account = await this.fetchAccount(tokens.access, signal);
      const recentFiles = await this.fetchRecentPreview(tokens.access, signal);
      this.check(signal);
      this.save({
        ...saved,
        tokens,
        account,
        recentFiles,
        lastChecked: new Date().toISOString(),
      });
    });
  }

  async getAccessToken(signal: AbortSignal): Promise<string> {
    this.check(signal);
    const saved = this.load();
    if (!saved?.tokens) {
      throw new GoogleDriveConnectionError(
        'Google Drive is not connected yet. Open the Connect tab in HomeBot, import your Google Desktop app JSON, and click Sign in with Google.',
        true,
      );
    }
    let tokens = saved.tokens;
    if (tokens.expiresAt < Date.now() + 60_000) {
      tokens = this.parseTokens(
        await this.request(
          'token',
          {
            url: TOKEN_URL,
            method: 'POST',
            form: {
              client_id: saved.client.id,
              ...(saved.client.secret ? { client_secret: saved.client.secret } : {}),
              refresh_token: tokens.refresh,
              grant_type: 'refresh_token',
            },
          },
          signal,
        ),
        tokens.refresh,
      );
      this.save({ ...saved, tokens, lastChecked: new Date().toISOString() });
    }
    return tokens.access;
  }

  async searchFiles(
    query: string,
    options?: { folderId?: string; mimeType?: string; limit?: number; signal?: AbortSignal },
  ): Promise<GoogleDriveFileItem[]> {
    const controller = new AbortController();
    const signal = options?.signal || controller.signal;
    const access = await this.getAccessToken(signal);

    const clauses = ['trashed = false'];
    const trimmed = (query || '').trim();
    if (trimmed) {
      const escaped = escapeDriveQuery(trimmed);
      clauses.push(`(name contains '${escaped}' or fullText contains '${escaped}')`);
    }
    if (options?.folderId) {
      clauses.push(`'${escapeDriveQuery(options.folderId)}' in parents`);
    }
    if (options?.mimeType) {
      clauses.push(`mimeType = '${escapeDriveQuery(options.mimeType)}'`);
    }

    const pageSize = Math.max(1, Math.min(30, Number(options?.limit) || 15));
    const url = new URL(FILES_API_BASE);
    url.searchParams.set('q', clauses.join(' and '));
    url.searchParams.set('pageSize', String(pageSize));
    url.searchParams.set('orderBy', 'modifiedTime desc');
    url.searchParams.set('fields', 'files(id,name,mimeType,modifiedTime,size,webViewLink)');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    url.searchParams.set('supportsAllDrives', 'true');

    const data = await this.request('json', { url: url.toString(), access }, signal);
    if (!Array.isArray(data?.files)) return [];
    return data.files.map(sanitizeFileItem).filter((f: GoogleDriveFileItem | null): f is GoogleDriveFileItem => !!f);
  }

  async listFolder(
    folderId = 'root',
    options?: { limit?: number; signal?: AbortSignal },
  ): Promise<GoogleDriveFileItem[]> {
    const controller = new AbortController();
    const signal = options?.signal || controller.signal;
    const access = await this.getAccessToken(signal);

    const safeFolder = escapeDriveQuery(folderId || 'root') || 'root';
    const pageSize = Math.max(1, Math.min(50, Number(options?.limit) || 25));
    const url = new URL(FILES_API_BASE);
    url.searchParams.set('q', `'${safeFolder}' in parents and trashed = false`);
    url.searchParams.set('pageSize', String(pageSize));
    url.searchParams.set('orderBy', 'folder,modifiedTime desc');
    url.searchParams.set('fields', 'files(id,name,mimeType,modifiedTime,size,webViewLink)');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    url.searchParams.set('supportsAllDrives', 'true');

    const data = await this.request('json', { url: url.toString(), access }, signal);
    if (!Array.isArray(data?.files)) return [];
    return data.files.map(sanitizeFileItem).filter((f: GoogleDriveFileItem | null): f is GoogleDriveFileItem => !!f);
  }

  async readFile(
    fileId: string,
    options?: { maxChars?: number; signal?: AbortSignal },
  ): Promise<GoogleDriveFileContent> {
    const controller = new AbortController();
    const signal = options?.signal || controller.signal;
    const access = await this.getAccessToken(signal);
    const cleanId = encodeURIComponent(fileId.trim());
    const maxChars = Math.max(500, Math.min(60_000, Number(options?.maxChars) || 24_000));

    const metaUrl = `${FILES_API_BASE}/${cleanId}?fields=id,name,mimeType,modifiedTime,size,webViewLink&supportsAllDrives=true`;
    const meta = await this.request('json', { url: metaUrl, access }, signal);
    const item = sanitizeFileItem(meta);
    if (!item) {
      throw new GoogleDriveConnectionError('Google Drive returned invalid file metadata.');
    }

    if (item.mimeType === 'application/vnd.google-apps.folder') {
      const children = await this.listFolder(item.id, { limit: 25, signal });
      const listing = children
        .map((c) => `${c.isFolder ? '[Folder]' : '[File]'} ${c.name} (id: ${c.id}, type: ${c.mimeType})`)
        .join('\n');
      return {
        id: item.id,
        name: item.name,
        mimeType: item.mimeType,
        modifiedTime: item.modifiedTime,
        webViewLink: item.webViewLink,
        content: listing || '(Empty folder)',
        truncated: false,
      };
    }

    let downloadUrl: string | null = null;
    if (item.mimeType === 'application/vnd.google-apps.document') {
      downloadUrl = `${FILES_API_BASE}/${cleanId}/export?mimeType=${encodeURIComponent('text/plain')}`;
    } else if (item.mimeType === 'application/vnd.google-apps.spreadsheet') {
      downloadUrl = `${FILES_API_BASE}/${cleanId}/export?mimeType=${encodeURIComponent('text/csv')}`;
    } else if (item.mimeType === 'application/vnd.google-apps.presentation') {
      downloadUrl = `${FILES_API_BASE}/${cleanId}/export?mimeType=${encodeURIComponent('text/plain')}`;
    } else if (isReadableTextFile(item.mimeType, item.name)) {
      downloadUrl = `${FILES_API_BASE}/${cleanId}?alt=media&supportsAllDrives=true`;
    }

    if (!downloadUrl) {
      return {
        id: item.id,
        name: item.name,
        mimeType: item.mimeType,
        modifiedTime: item.modifiedTime,
        webViewLink: item.webViewLink,
        content: `Binary or non-text file (${item.mimeType}${item.size ? `, ${item.size} bytes` : ''}). Open in Google Drive: ${item.webViewLink || `https://drive.google.com/file/d/${item.id}/view`}`,
        truncated: false,
        isBinary: true,
      };
    }

    const res = await this.request('text', { url: downloadUrl, access }, signal);
    const fullText = typeof res?.text === 'string' ? res.text : '';
    const truncated = Boolean(res?.truncated) || fullText.length > maxChars;
    return {
      id: item.id,
      name: item.name,
      mimeType: item.mimeType,
      modifiedTime: item.modifiedTime,
      webViewLink: item.webViewLink,
      content: truncated ? fullText.slice(0, maxChars) : fullText,
      truncated,
    };
  }
}

let sharedDriveConnection: GoogleDriveConnection | undefined;

/** Shared main-process Google Drive connection singleton (lazy-initialized). */
export function getGoogleDriveConnection(): GoogleDriveConnection {
  if (!sharedDriveConnection) {
    // Lazy require avoids loading Electron in isolated unit tests that instantiate GoogleDriveConnection directly.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { loadIntegrationSecret, saveIntegrationSecret } = require('../config-manager');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { assertProviderOnlineAccess } = require('../utils/provider-network-policy');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { shell } = require('electron');

    sharedDriveConnection = new GoogleDriveConnection({
      load: () => loadIntegrationSecret('gdrive.desktop'),
      save: (value) => saveIntegrationSecret('gdrive.desktop', value),
      loadYouTubeSecret: () => loadIntegrationSecret('youtube.desktop'),
      assertAccess: () => assertProviderOnlineAccess('Google Drive'),
      openBrowser: (url) => shell.openExternal(url),
    });
  }
  return sharedDriveConnection;
}
