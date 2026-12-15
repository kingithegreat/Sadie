/** Minimal read-only HTTP helper with an injectable transport for tests. */

export interface HttpResponse { status: number; headers: Record<string, string>; body: string }
export type HttpGet = (url: string, init?: { headers?: Record<string, string>; timeoutMs?: number; method?: 'GET' | 'HEAD' | 'POST'; body?: string }) => Promise<HttpResponse>;

export const defaultHttp: HttpGet = async (url, init = {}) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 15_000);
  try {
    const res = await fetch(url, { method: init.method ?? 'GET', headers: init.headers, body: init.body, signal: ctrl.signal, redirect: 'follow' });
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    const body = init.method === 'HEAD' ? '' : await res.text();
    return { status: res.status, headers, body };
  } finally {
    clearTimeout(timer);
  }
};

/** An error whose message never includes request headers (so never a token). */
export class SourceError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = 'SourceError';
  }
}

/** Replace any occurrence of the given secrets in a string (defence in depth for error text). */
export function scrub(text: string, secrets: Array<string | undefined>): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('[redacted]');
  return out;
}
