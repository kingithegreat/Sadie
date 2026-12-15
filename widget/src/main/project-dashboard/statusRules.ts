/**
 * Card status rules (documented in docs/project-dashboard.md). First match wins:
 *
 *  1. done / paused   — the registry says so (aden-hub or in-app status).
 *  2. blocked         — registry status "blocked"; or a BLOCKED plan row for the
 *                       project; or default-branch CI failing; or the live URL is down.
 *  3. waiting_on_aden — registry status "waiting_on_aden"; or a WAITING_ON_ADEN.md
 *                       item for the project; or a recent plan row owned by Aden;
 *                       or an open draft PR (drafts wait for Aden's review).
 *  4. stale           — no activity for `staleDays` (default 14): newest of last
 *                       commit, repo push, local commit, local uncommitted changes
 *                       (count as today), and dated plan rows.
 *  5. on_track        — otherwise.
 */
import type { DerivedStatus, LiveCheck, LocalGitStatus, PlanRow, ProjectConfig, RepoSummary } from './types';

export interface StatusInput {
  project: ProjectConfig;
  repo?: RepoSummary;
  planRows: PlanRow[];
  hubWaiting: number;
  local?: LocalGitStatus;
  live?: LiveCheck;
  now: Date;
  staleDays: number;
}

export function lastActivity(i: Pick<StatusInput, 'repo' | 'local' | 'planRows' | 'now'>): string | undefined {
  const dates: number[] = [];
  const add = (s?: string) => { if (s) { const t = Date.parse(s.length === 10 ? `${s}T12:00:00Z` : s); if (Number.isFinite(t)) dates.push(t); } };
  add(i.repo?.lastCommit?.date);
  add(i.repo?.pushedAt);
  add(i.local?.lastCommitDate);
  if (i.local && !i.local.error && (i.local.changed > 0 || i.local.untracked > 0)) dates.push(i.now.getTime());
  for (const r of i.planRows) add(r.sectionDate);
  if (!dates.length) return undefined;
  return new Date(Math.max(...dates)).toISOString();
}

export function deriveStatus(i: StatusInput): { status: DerivedStatus; reasons: string[] } {
  const p = i.project;
  if (p.status === 'done') return { status: 'done', reasons: ['registry status is done'] };
  if (p.status === 'paused') return { status: 'paused', reasons: ['registry status is paused'] };

  const blocked: string[] = [];
  if (p.status === 'blocked') blocked.push(p.blocker ? `registry: blocked — ${p.blocker}` : 'registry status is blocked');
  const blockedRows = i.planRows.filter(r => r.kind === 'BLOCKED');
  if (blockedRows.length) blocked.push(`${blockedRows.length} BLOCKED row${blockedRows.length > 1 ? 's' : ''} in the Current Plan`);
  if (i.repo?.ci?.state === 'failure') blocked.push(`CI failing on ${i.repo.defaultBranch}`);
  if (i.live && !i.live.up) blocked.push(`site down (${i.live.error ?? 'unreachable'})`);
  if (blocked.length) return { status: 'blocked', reasons: blocked };

  const waiting: string[] = [];
  if (p.status === 'waiting_on_aden') waiting.push('registry status is waiting_on_aden');
  if (i.hubWaiting) waiting.push(`${i.hubWaiting} item${i.hubWaiting > 1 ? 's' : ''} in WAITING_ON_ADEN.md`);
  const adenRows = i.planRows.filter(r => r.kind === 'WAITING' || /^aden\b/i.test(r.owner ?? ''));
  if (adenRows.length) waiting.push(`${adenRows.length} plan row${adenRows.length > 1 ? 's' : ''} owned by Aden`);
  const drafts = i.repo?.openPulls.filter(pr => pr.draft) ?? [];
  if (drafts.length) waiting.push(`${drafts.length} draft PR${drafts.length > 1 ? 's' : ''} awaiting review`);
  if (waiting.length) return { status: 'waiting_on_aden', reasons: waiting };

  const last = lastActivity(i);
  if (!last) return { status: 'stale', reasons: [i.repo?.error ? `no activity found — repo unreadable (${i.repo.error})` : 'no activity found in any source'] };
  const days = Math.floor((i.now.getTime() - Date.parse(last)) / 86_400_000);
  if (days > i.staleDays) return { status: 'stale', reasons: [`no activity for ${days} days (limit ${i.staleDays})`] };
  return { status: 'on_track', reasons: [`active ${days === 0 ? 'today' : `${days} day${days > 1 ? 's' : ''} ago`}, nothing blocking`] };
}
