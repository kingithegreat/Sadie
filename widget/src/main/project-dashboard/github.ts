/**
 * GitHub source — read-only REST v3 GETs. Parsers are pure and unit-tested
 * against synthetic payloads; fetchers take an injectable HttpGet.
 */
import type { CiSummary, PullSummary, RepoSummary } from './types';
import { SourceError, type HttpGet } from './http';

export const GITHUB_API = 'https://api.github.com';

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

export function parseRepo(raw: unknown): RepoSummary | undefined {
  const r = obj(raw);
  const fullName = str(r.full_name);
  if (!fullName) return undefined;
  return {
    fullName,
    url: str(r.html_url) ?? `https://github.com/${fullName}`,
    private: r.private === true,
    archived: r.archived === true,
    defaultBranch: str(r.default_branch) ?? 'main',
    pushedAt: str(r.pushed_at),
    // GitHub counts open PRs inside open_issues_count; corrected once PRs are known.
    openIssues: typeof r.open_issues_count === 'number' ? r.open_issues_count : 0,
    openPulls: [],
    shallow: true,
  };
}

export function parseRepoList(raw: unknown): RepoSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(parseRepo).filter((r): r is RepoSummary => !!r);
}

export function parseCommit(raw: unknown): RepoSummary['lastCommit'] | undefined {
  const c = obj(raw);
  const sha = str(c.sha);
  if (!sha) return undefined;
  const commit = obj(c.commit);
  const committer = obj(commit.committer);
  const author = obj(commit.author);
  const message = (str(commit.message) ?? '').split('\n')[0].slice(0, 200);
  return {
    sha,
    message,
    date: str(committer.date) ?? str(author.date) ?? '',
    author: str(obj(c.author).login) ?? str(author.name),
    url: str(c.html_url),
  };
}

export function parsePulls(raw: unknown): PullSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((p): PullSummary | undefined => {
    const o = obj(p);
    if (typeof o.number !== 'number') return undefined;
    return {
      number: o.number,
      title: (str(o.title) ?? '').slice(0, 200),
      url: str(o.html_url) ?? '',
      draft: o.draft === true,
      author: str(obj(o.user).login),
      updatedAt: str(o.updated_at),
      headSha: str(obj(o.head).sha),
    };
  }).filter((p): p is PullSummary => !!p);
}

/**
 * Combine check-runs (Actions) and the legacy combined status into one state.
 * failure wins over pending, pending over success; nothing reported → none.
 */
export function summariseCi(checkRuns: unknown, combinedStatus?: unknown): CiSummary {
  let passed = 0, failed = 0, pending = 0;
  const runs = Array.isArray(obj(checkRuns).check_runs) ? (obj(checkRuns).check_runs as unknown[]) : [];
  for (const r of runs) {
    const o = obj(r);
    if (o.status !== 'completed') { pending++; continue; }
    const c = str(o.conclusion);
    if (c === 'success' || c === 'neutral' || c === 'skipped') passed++;
    else if (c === 'failure' || c === 'timed_out' || c === 'cancelled' || c === 'action_required' || c === 'startup_failure' || c === 'stale') failed++;
    else pending++;
  }
  const statuses = Array.isArray(obj(combinedStatus).statuses) ? (obj(combinedStatus).statuses as unknown[]) : [];
  for (const s of statuses) {
    const st = str(obj(s).state);
    if (st === 'success') passed++;
    else if (st === 'failure' || st === 'error') failed++;
    else pending++;
  }
  const total = passed + failed + pending;
  if (!total) return { state: 'none', detail: 'no checks reported' };
  const parts = [`${passed} passed`];
  if (failed) parts.push(`${failed} failed`);
  if (pending) parts.push(`${pending} running`);
  return { state: failed ? 'failure' : pending ? 'pending' : 'success', detail: parts.join(', ') };
}

export interface GithubClientOptions { http: HttpGet; token?: string; apiBase?: string }

export class GithubClient {
  /** Calls made so far — the refresh keeps unauthenticated runs under the 60/h limit. */
  calls = 0;
  rateRemaining?: number;
  constructor(private readonly opts: GithubClientOptions) {}

  get authenticated(): boolean { return !!this.opts.token; }

  async get(path: string): Promise<unknown> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'HomeBot-Project-Dashboard',
    };
    if (this.opts.token) headers.Authorization = `Bearer ${this.opts.token}`;
    this.calls++;
    let res;
    try {
      res = await this.opts.http(`${this.opts.apiBase ?? GITHUB_API}${path}`, { headers, timeoutMs: 15_000 });
    } catch (err) {
      throw new SourceError(`GitHub unreachable (${err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'network error'})`);
    }
    const rem = Number(res.headers['x-ratelimit-remaining']);
    if (Number.isFinite(rem)) this.rateRemaining = rem;
    if (res.status === 401) throw new SourceError('GitHub token rejected (401) — update it in Automation Center → Credentials', 401);
    if (res.status === 403 && this.rateRemaining === 0) throw new SourceError(this.authenticated ? 'GitHub rate limit reached' : 'GitHub rate limit reached (unauthenticated: 60 requests/hour) — add a token', 403);
    if (res.status === 404) throw new SourceError('not found (or private and not visible to this token)', 404);
    if (res.status >= 400) throw new SourceError(`GitHub returned HTTP ${res.status}`, res.status);
    try { return JSON.parse(res.body) as unknown; } catch { throw new SourceError('GitHub returned invalid JSON'); }
  }

  /** Raw file text via the contents API (base64-decoded); read-only. */
  async getFileText(repo: string, path: string): Promise<string> {
    const raw = obj(await this.get(`/repos/${repo}/contents/${encodeURIComponent(path).replace(/%2F/g, '/')}`));
    if (str(raw.type) !== 'file' || typeof raw.content !== 'string') throw new SourceError(`${path} is not a file`);
    if (typeof raw.size === 'number' && raw.size > 512 * 1024) throw new SourceError(`${path} is larger than 512 KB`);
    return Buffer.from(raw.content.replace(/\n/g, ''), 'base64').toString('utf8');
  }

  async listOwnerRepos(owner: string): Promise<RepoSummary[]> {
    // Authenticated: /user/repos includes the owner's private repos. Filtered to `owner`.
    if (this.authenticated) {
      try {
        const all: RepoSummary[] = [];
        for (let page = 1; page <= 3; page++) {
          const batch = parseRepoList(await this.get(`/user/repos?affiliation=owner&per_page=100&sort=pushed&page=${page}`));
          all.push(...batch);
          if (batch.length < 100) break;
        }
        const mine = all.filter(r => r.fullName.toLowerCase().startsWith(`${owner.toLowerCase()}/`));
        if (mine.length) return mine;
      } catch (err) {
        // A rejected token must surface; anything else (e.g. a token without
        // user scope) falls back to the public listing below.
        if ((err as SourceError).status === 401) throw err;
      }
    }
    return parseRepoList(await this.get(`/users/${encodeURIComponent(owner)}/repos?per_page=100&sort=pushed`));
  }

  async getRepo(fullName: string): Promise<RepoSummary> {
    const r = parseRepo(await this.get(`/repos/${fullName}`));
    if (!r) throw new SourceError('unexpected repo payload');
    return r;
  }

  async ciFor(fullName: string, sha: string): Promise<CiSummary> {
    const runs = await this.get(`/repos/${fullName}/commits/${sha}/check-runs?per_page=100`);
    let status: unknown;
    try { status = await this.get(`/repos/${fullName}/commits/${sha}/status`); } catch { status = undefined; }
    return summariseCi(runs, status);
  }

  /** Fill in head commit, PRs (with CI) and CI for one repo. Errors land on repo.error. */
  async detail(repo: RepoSummary, opts: { maxPullCi?: number } = {}): Promise<RepoSummary> {
    const out: RepoSummary = { ...repo, shallow: false };
    try {
      out.lastCommit = parseCommit(await this.get(`/repos/${repo.fullName}/commits/${encodeURIComponent(repo.defaultBranch)}`));
      out.headSha = out.lastCommit?.sha;
      out.openPulls = parsePulls(await this.get(`/repos/${repo.fullName}/pulls?state=open&per_page=30&sort=updated&direction=desc`));
      out.openIssues = Math.max(0, repo.openIssues - out.openPulls.length);
      if (out.headSha) out.ci = await this.ciFor(repo.fullName, out.headSha);
      const maxPullCi = opts.maxPullCi ?? 5;
      for (const pr of out.openPulls.slice(0, maxPullCi)) {
        if (pr.headSha) {
          try { pr.ci = await this.ciFor(repo.fullName, pr.headSha); } catch { /* leave unknown */ }
        }
      }
    } catch (err) {
      out.error = err instanceof Error ? err.message : 'GitHub error';
    }
    return out;
  }
}

/** Extract a usable token from a stored secret value ("Bearer x" / "token x" / "x"). */
export function normaliseToken(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const t = v.trim().replace(/^(bearer|token)\s+/i, '').trim();
  return t || undefined;
}
