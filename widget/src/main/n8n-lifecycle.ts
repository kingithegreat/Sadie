/**
 * n8n-lifecycle.ts
 * Checks whether n8n is reachable on startup and attempts to start it
 * automatically:
 *   1. Existing Docker container (`docker start homebot-n8n`)
 *   2. Scoped Docker Compose (`docker compose up -d n8n` — does NOT pull Qdrant/Ollama)
 *   3. Native local `n8n` CLI fallback (zero Docker RAM overhead on Windows/macOS/Linux)
 *
 * Fails fast (`start_failed`) if neither Docker nor native `n8n` is available
 * instead of polling an unreachable port for 45 seconds.
 *
 * This runs in the Electron main process. It is intentionally lightweight:
 * - No external npm deps (uses Node built-ins only)
 * - Never throws — failures are logged and surfaced via the returned status
 * - Skipped entirely in E2E test mode to avoid interfering with mock upstreams
 */

import * as cp from 'child_process';
import * as http from 'http';
import * as path from 'path';
import * as fs from 'fs';

export type N8nStatus = 'already_running' | 'started' | 'start_failed' | 'timeout' | 'skipped';

const DEFAULT_N8N_URL = 'http://localhost:5678';
const CONTAINER_NAME = 'homebot-n8n';
const POLL_INTERVAL_MS = 1500;
const POLL_TIMEOUT_MS = 90_000;
const NATIVE_START_COOLDOWN_MS = 120_000;

let lastNativeStartAt = 0;

/** Resolves the absolute path to docker-compose.yml, searching from the app root upward. */
function findDockerCompose(): string | null {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, 'docker-compose.yml');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Locates a native local `n8n` binary on PATH or user-scoped Node install dir. */
function findNativeN8nBin(): string | null {
  const names = process.platform === 'win32' ? ['n8n.cmd', 'n8n.exe'] : ['n8n'];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'nodejs'));
  }
  if (process.platform === 'win32' && process.env.APPDATA) {
    dirs.push(path.join(process.env.APPDATA, 'npm'));
  }
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* next */ }
    }
  }
  return null;
}

/** Reads HomeBot's persisted webhook shared secret if present. */
function readWebhookSecret(): string {
  if (process.env.HOMEBOT_WEBHOOK_SECRET) return process.env.HOMEBOT_WEBHOOK_SECRET;
  const appData = process.env.APPDATA || '';
  if (!appData) return '';
  for (const folder of ['HomeBot', 'homebot-widget']) {
    const candidate = path.join(appData, folder, 'config', 'webhook-secret');
    try {
      const val = fs.readFileSync(candidate, 'utf8').trim();
      if (val) return val;
    } catch { /* try next */ }
  }
  return '';
}

/** Builds optimized environment variables for running native local n8n. */
export function buildOptimizedN8nEnv(baseUrl = DEFAULT_N8N_URL): NodeJS.ProcessEnv {
  let port = '5678';
  let host = '127.0.0.1';
  try {
    const parsed = new URL(baseUrl);
    if (parsed.port) port = parsed.port;
    if (parsed.hostname) host = parsed.hostname === 'localhost' ? '127.0.0.1' : parsed.hostname;
  } catch { /* use defaults */ }

  const webhookSecret = readWebhookSecret();
  return {
    ...process.env,
    N8N_HOST: host,
    N8N_PORT: port,
    N8N_PROTOCOL: 'http',
    WEBHOOK_URL: `http://localhost:${port}`,
    N8N_DIAGNOSTICS_ENABLED: 'false',
    N8N_PERSONALIZATION_ENABLED: 'false',
    N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
    GENERIC_TIMEZONE: 'Pacific/Auckland',
    N8N_LOG_LEVEL: 'warn',
    N8N_BLOCK_ENV_ACCESS_IN_NODE: 'false',
    EXECUTIONS_DATA_PRUNE: 'true',
    EXECUTIONS_DATA_MAX_AGE: '168',
    EXECUTIONS_DATA_PRUNE_MAX_COUNT: '250',
    EXECUTIONS_DATA_SAVE_ON_SUCCESS: 'none',
    EXECUTIONS_DATA_SAVE_ON_ERROR: 'all',
    EXECUTIONS_DATA_SAVE_MANUAL_EXECUTIONS: 'false',
    DB_SQLITE_VACUUM_ON_STARTUP: 'true',
    N8N_CONCURRENCY_PRODUCTION_LIMIT: '5',
    ...(webhookSecret ? { HOMEBOT_WEBHOOK_SECRET: webhookSecret } : {}),
  };
}

/** Returns true if the configured n8n instance responds. */
function checkN8nHealth(baseUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(baseUrl, { timeout: 3000, autoSelectFamily: true } as http.RequestOptions, (res) => {
      resolve(res.statusCode !== undefined && res.statusCode < 500);
      res.resume();
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

/** Polls n8n health until it's up or the timeout elapses. */
async function waitForN8n(baseUrl: string): Promise<boolean> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await checkN8nHealth(baseUrl)) return true;
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  return false;
}

/** Spawns native local `n8n start` detached with optimized desktop settings. */
function startNativeN8n(baseUrl: string): boolean {
  if (typeof cp.spawn !== 'function') return false;
  const bin = findNativeN8nBin();
  if (!bin) return false;
  if (Date.now() - lastNativeStartAt < NATIVE_START_COOLDOWN_MS) {
    console.log('[n8n-lifecycle] Native n8n startup already in progress — waiting...');
    return true;
  }
  try {
    const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
    const cmd = isWinBatch ? (process.env.ComSpec || 'cmd.exe') : bin;
    const args = isWinBatch ? ['/d', '/s', '/c', `""${bin}" start"`] : ['start'];
    const child = cp.spawn(cmd, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: isWinBatch,
      shell: false,
      env: buildOptimizedN8nEnv(baseUrl),
    });
    child.unref();
    lastNativeStartAt = Date.now();
    console.log(`[n8n-lifecycle] Started native n8n (${bin})`);
    return true;
  } catch (err: any) {
    console.warn('[n8n-lifecycle] Failed to start native n8n:', err?.message || err);
    return false;
  }
}

/**
 * Attempts to start n8n via Docker (`docker start homebot-n8n`, then scoped
 * `docker compose up -d n8n`), falling back to native local `n8n` if Docker
 * is unavailable. Returns `true` only if a start command actually succeeded.
 */
function startN8nBackend(composeFile: string | null, baseUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    cp.execFile('docker', ['start', CONTAINER_NAME], { timeout: 15_000 }, (err) => {
      if (!err) { resolve(true); return; }

      const dockerMissing = (err as NodeJS.ErrnoException)?.code === 'ENOENT';
      if (!dockerMissing && composeFile) {
        const composeDir = path.dirname(composeFile);
        cp.execFile(
          'docker',
          ['compose', '-f', composeFile, 'up', '-d', 'n8n'],
          { cwd: composeDir, timeout: 60_000 },
          (composeErr) => {
            if (!composeErr) { resolve(true); return; }
            resolve(startNativeN8n(baseUrl));
          },
        );
        return;
      }

      resolve(startNativeN8n(baseUrl));
    });
  });
}

/**
 * Ensures n8n is running.
 * - If already reachable: returns `'already_running'` immediately.
 * - If not reachable: attempts Docker (`homebot-n8n` only) or native local `n8n`,
 *   failing fast (`'start_failed'`) if neither is installed/available.
 * - In E2E test mode: returns `'skipped'` immediately.
 *
 * @param baseUrl  Resolved n8n URL from Settings (or the environment override).
 * @param onStatusUpdate  Optional callback called when the status changes (e.g. to notify the renderer).
 */
export async function ensureN8nRunning(
  baseUrl = DEFAULT_N8N_URL,
  onStatusUpdate?: (status: 'checking' | 'starting' | N8nStatus) => void
): Promise<N8nStatus> {
  if (process.env.HOMEBOT_E2E === '1' || process.env.HOMEBOT_E2E === 'true') {
    console.log('[n8n-lifecycle] E2E mode — skipping n8n startup check');
    return 'skipped';
  }

  onStatusUpdate?.('checking');
  console.log('[n8n-lifecycle] Checking n8n health...');

  if (await checkN8nHealth(baseUrl)) {
    console.log('[n8n-lifecycle] n8n already running ✓');
    onStatusUpdate?.('already_running');
    return 'already_running';
  }

  console.log('[n8n-lifecycle] n8n not reachable — attempting to start...');
  onStatusUpdate?.('starting');

  const composeFile = findDockerCompose();
  if (composeFile) {
    console.log('[n8n-lifecycle] Found docker-compose.yml at:', composeFile);
  }

  const launched = await startN8nBackend(composeFile, baseUrl);
  if (!launched) {
    console.log('[n8n-lifecycle] Neither Docker nor native n8n is available — skipping wait');
    onStatusUpdate?.('start_failed');
    return 'start_failed';
  }

  console.log('[n8n-lifecycle] Start command sent. Waiting for n8n to become healthy...');
  const healthy = await waitForN8n(baseUrl);
  const status: N8nStatus = healthy ? 'started' : 'timeout';
  console.log(`[n8n-lifecycle] Final status: ${status}`);
  onStatusUpdate?.(status);
  return status;
}
