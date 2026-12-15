/** Optional source — is a deployed site up? One GET, 10 s timeout, no body kept. */
import type { HttpGet } from './http';
import type { LiveCheck } from './types';

export async function checkUrl(http: HttpGet, url: string, now: () => number = Date.now): Promise<LiveCheck> {
  if (!/^https?:\/\//i.test(url)) return { url, up: false, error: 'not an http(s) URL' };
  const t0 = now();
  try {
    const res = await http(url, { method: 'GET', timeoutMs: 10_000, headers: { 'User-Agent': 'HomeBot-Project-Dashboard' } });
    return { url, up: res.status < 400, status: res.status, ms: now() - t0, ...(res.status >= 400 ? { error: `HTTP ${res.status}` } : {}) };
  } catch (err) {
    return { url, up: false, ms: now() - t0, error: err instanceof Error && err.name === 'AbortError' ? 'timed out' : 'unreachable' };
  }
}
