/**
 * Refresh orchestrator: one press reads every source (read-only), builds the
 * snapshot, and returns it with the tokens used so the caller can guard the
 * cache. Each source fails independently into a badge — never a crash.
 */
import type { CredentialStore } from '../automation-credentials';
import { GithubClient } from './github';
import { defaultHttp, scrub, type HttpGet } from './http';
import { fetchPlanDoc, googleAccessToken, docIdFrom } from './drive';
import { parsePlanDoc, recentPlanRows, matchRowToProject } from './planParser';
import { parseProjectsYaml, parseWaitingMarkdown, type WaitingFileItem } from './registry';
import { localGitStatus, defaultGitRunner, type GitRunner } from './gitStatus';
import { checkUrl } from './liveCheck';
import { ollamaSummary } from './ollama';
import { deriveStatus, lastActivity } from './statusRules';
import { resolveGithubToken, resolveGoogleAuth } from './tokens';
import type {
  DashboardSettings, DashboardSnapshot, LiveCheck, LocalGitStatus, PlanRow, ProjectCard, ProjectConfig,
  RegistryEntryError, RepoSummary, SourceState, WaitingItem,
} from './types';

export interface RefreshDeps {
  settings: DashboardSettings;
  store?: CredentialStore;
  http?: HttpGet;
  git?: GitRunner;
  now?: () => Date;
  /** Only for tests/harnesses: a GitHub token supplied via env instead of the store. */
  githubTokenOverride?: string;
}

export interface RefreshResult { snapshot: DashboardSnapshot; secretsUsed: string[] }

const PLAN_MAX_AGE_DAYS = 30;

/** Run fn over items with at most `limit` in flight; results keep input order. */
export async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function mergeProject(hub: ProjectConfig, local?: ProjectConfig): ProjectConfig {
  if (!local) return hub;
  // The registry wins; machine-specific fields (local folder, keywords) fall back to in-app settings.
  return {
    ...hub,
    local_folder: hub.local_folder || local.local_folder,
    plan_keywords: hub.plan_keywords?.length ? hub.plan_keywords : local.plan_keywords,
    repo: hub.repo || local.repo,
    live_url: hub.live_url || local.live_url,
    drive_doc: hub.drive_doc || local.drive_doc,
  };
}

function hubItemProject(item: WaitingFileItem, projects: ProjectConfig[]): string | undefined {
  if (item.project) {
    const h = item.project.toLowerCase();
    const hit = projects.find(p => p.id.toLowerCase() === h || p.name.toLowerCase() === h || h.includes(p.name.toLowerCase()));
    if (hit) return hit.id;
  }
  return matchRowToProject({ kind: 'WAITING', text: item.text, via: 'inline' }, projects);
}

export async function refreshDashboard(deps: RefreshDeps): Promise<RefreshResult> {
  const http = deps.http ?? defaultHttp;
  const git = deps.git ?? defaultGitRunner;
  const now = (deps.now ?? (() => new Date()))();
  const settings = deps.settings;
  const secrets: string[] = [];
  const sources: SourceState[] = [];
  const clean = (msg: string) => scrub(msg, secrets);

  // ── GitHub client ──
  const tok = deps.githubTokenOverride ? { token: deps.githubTokenOverride } : resolveGithubToken(deps.store, settings.github.credentialName);
  if (tok.token) secrets.push(tok.token);
  const gh = new GithubClient({ http, token: tok.token });

  // ── aden-hub registry (primary project list when readable) ──
  let projects: ProjectConfig[] = settings.projects;
  let projectSource: DashboardSnapshot['projectSource'] = 'in-app';
  let projectSourceDetail = 'In-app project settings';
  let registryErrors: RegistryEntryError[] = [];
  let hubItems: WaitingFileItem[] = [];
  if (settings.hub.enabled) {
    const hubRepo = settings.hub.repo;
    try {
      const parsed = parseProjectsYaml(await gh.getFileText(hubRepo, 'projects.yaml'));
      registryErrors = parsed.errors;
      if (parsed.fatal) {
        sources.push({ id: 'hub', ok: false, badge: 'aden-hub projects.yaml invalid', detail: `${parsed.fatal}. Using in-app settings.` });
        projectSourceDetail = `In-app settings (aden-hub projects.yaml invalid)`;
      } else if (!parsed.projects.length) {
        sources.push({ id: 'hub', ok: false, badge: 'aden-hub has no valid projects', detail: 'projects.yaml has no usable entries. Using in-app settings.' });
        projectSourceDetail = 'In-app settings (aden-hub projects.yaml empty)';
      } else {
        const local = new Map(settings.projects.map(p => [p.id, p]));
        projects = parsed.projects.map(p => mergeProject(p, local.get(p.id)));
        projectSource = 'aden-hub';
        projectSourceDetail = `${hubRepo}/projects.yaml (${parsed.projects.length} projects${parsed.errors.length ? `, ${parsed.errors.length} with errors` : ''})`;
        sources.push({ id: 'hub', ok: parsed.errors.length === 0, badge: parsed.errors.length ? `${parsed.errors.length} registry entr${parsed.errors.length > 1 ? 'ies' : 'y'} with errors` : undefined, detail: projectSourceDetail });
      }
    } catch (err) {
      const status = (err as { status?: number }).status;
      const why = status === 404
        ? (gh.authenticated ? `${hubRepo} not found (or projects.yaml missing)` : `${hubRepo} not found or private — add a GitHub token`)
        : clean(err instanceof Error ? err.message : 'unreadable');
      sources.push({ id: 'hub', ok: false, badge: status === 404 ? 'aden-hub not found' : 'aden-hub unreadable', detail: `${why}. Using in-app settings.` });
      projectSourceDetail = `In-app settings (${status === 404 ? 'aden-hub not found' : 'aden-hub unreadable'})`;
    }
    if (projectSource === 'aden-hub') {
      try { hubItems = parseWaitingMarkdown(await gh.getFileText(hubRepo, 'WAITING_ON_ADEN.md')); }
      catch (err) {
        const status = (err as { status?: number }).status;
        if (status !== 404) {
          const s = sources.find(x => x.id === 'hub');
          if (s) { s.ok = false; s.badge = 'WAITING_ON_ADEN.md unreadable'; }
        }
      }
    }
  }

  // ── GitHub repos ──
  const projectRepos = new Set(projects.map(p => p.repo?.toLowerCase()).filter((r): r is string => !!r));
  const repoMap = new Map<string, RepoSummary>();
  let otherRepos: RepoSummary[] = [];
  const ghState: SourceState = { id: 'github', ok: true, mode: gh.authenticated ? 'authenticated' : 'unauthenticated' };
  if (!gh.authenticated) {
    ghState.badge = tok.problem ? 'GitHub token missing' : 'GitHub unauthenticated';
    ghState.detail = `${tok.problem ?? 'No token'}. Reading public data only (60 requests/hour); private repos are hidden.`;
  }
  try {
    const listed = await gh.listOwnerRepos(settings.github.owner);
    for (const r of listed) repoMap.set(r.fullName.toLowerCase(), r);
    for (const full of projectRepos) {
      if (!repoMap.has(full)) {
        try { const r = await gh.getRepo(full); repoMap.set(full, r); }
        catch (err) { repoMap.set(full, { fullName: full, url: `https://github.com/${full}`, private: false, archived: false, defaultBranch: 'main', openIssues: 0, openPulls: [], error: clean(err instanceof Error ? err.message : 'unreadable') }); }
      }
    }
    // Detail: every project repo; authenticated runs also detail recently-pushed other repos.
    const maxPullCi = gh.authenticated ? 5 : 1;
    await mapPool([...projectRepos], 4, async full => {
      const r = repoMap.get(full);
      if (r && !r.error) repoMap.set(full, await gh.detail(r, { maxPullCi }));
    });
    const others = [...repoMap.values()].filter(r => !projectRepos.has(r.fullName.toLowerCase()) && !r.archived)
      .sort((a, b) => (b.pushedAt ?? '').localeCompare(a.pushedAt ?? ''));
    // Authenticated runs read up to 10 recently-pushed other repos in detail.
    const detailSet = new Set(gh.authenticated
      ? others.filter(r => r.pushedAt && now.getTime() - Date.parse(r.pushedAt) < 30 * 86_400_000).slice(0, 10).map(r => r.fullName)
      : []);
    otherRepos = await mapPool(others, 4, async r => (detailSet.has(r.fullName) ? gh.detail(r, { maxPullCi: 3 }) : r));
    const errs = [...repoMap.values()].filter(r => r.error);
    if (errs.length) {
      ghState.ok = false;
      ghState.badge = ghState.badge ?? `GitHub: ${errs.length} repo${errs.length > 1 ? 's' : ''} unreadable`;
      ghState.detail = [ghState.detail, ...errs.map(r => `${r.fullName}: ${clean(r.error!)}`)].filter(Boolean).join(' ');
    }
  } catch (err) {
    ghState.ok = false;
    ghState.badge = (err as { status?: number }).status === 401 ? 'GitHub token rejected' : 'GitHub unavailable';
    ghState.detail = clean(err instanceof Error ? err.message : 'GitHub error');
  }
  ghState.detail = [ghState.detail, `${gh.calls} API calls${gh.rateRemaining !== undefined ? `, ${gh.rateRemaining} left this hour` : ''}.`].filter(Boolean).join(' ');
  sources.push(ghState);

  // ── Google Drive plan doc ──
  let planRows: PlanRow[] = [];
  let planDoc: DashboardSnapshot['planDoc'];
  const gAuth = resolveGoogleAuth(deps.store, settings.drive.credentialName);
  for (const v of [gAuth.accessToken, gAuth.refreshToken, gAuth.clientSecret]) if (v) secrets.push(v);
  if (gAuth.problem) {
    const badge = /missing/.test(gAuth.problem) ? 'Google sign-in missing'
      : /unavailable|unreadable|decrypt/.test(gAuth.problem) ? 'Credential store unavailable' : 'Google credential incomplete';
    sources.push({ id: 'drive', ok: false, badge, detail: gAuth.problem });
  } else {
    try {
      const access = await googleAccessToken(http, gAuth);
      secrets.push(access);
      const doc = await fetchPlanDoc(http, access, { docId: settings.drive.planDocId, docName: settings.drive.planDocName });
      const all = parsePlanDoc(doc.text);
      planRows = recentPlanRows(all, now, PLAN_MAX_AGE_DAYS);
      planDoc = { name: doc.name, url: doc.url, modifiedTime: doc.modifiedTime };
      sources.push({ id: 'drive', ok: true, detail: `${doc.name}: ${all.length} rows found, ${planRows.length} from the last ${PLAN_MAX_AGE_DAYS} days.` });
    } catch (err) {
      sources.push({ id: 'drive', ok: false, badge: 'Current Plan unavailable', detail: clean(err instanceof Error ? err.message : 'Drive error') });
    }
  }

  // ── Local folders + live URLs (parallel) ──
  const localMap = new Map<string, LocalGitStatus>();
  const liveMap = new Map<string, LiveCheck>();
  await Promise.all([
    ...projects.filter(p => p.local_folder).map(async p => { localMap.set(p.id, await localGitStatus(p.local_folder!, git)); }),
    ...projects.filter(p => p.live_url).map(async p => { liveMap.set(p.id, await checkUrl(http, p.live_url!)); }),
  ]);
  const localErrs = [...localMap.values()].filter(l => l.error);
  sources.push(localMap.size === 0
    ? { id: 'local', ok: true, badge: 'No local folders set', detail: 'Add a local folder to a project in Settings to see uncommitted changes and ahead/behind.' }
    : { id: 'local', ok: localErrs.length === 0, badge: localErrs.length ? `${localErrs.length} folder${localErrs.length > 1 ? 's' : ''} unreadable` : undefined, detail: `${localMap.size} folder${localMap.size > 1 ? 's' : ''} checked (ahead/behind as of the last git fetch).` });
  const down = [...liveMap.values()].filter(l => !l.up);
  if (liveMap.size) sources.push({ id: 'live', ok: down.length === 0, badge: down.length ? `${down.length} site${down.length > 1 ? 's' : ''} down` : undefined, detail: `${liveMap.size} URL${liveMap.size > 1 ? 's' : ''} checked.` });

  // ── Cards ──
  const rowsByProject = new Map<string, PlanRow[]>();
  const unmatchedRows: PlanRow[] = [];
  for (const r of planRows) {
    const id = matchRowToProject(r, projects);
    if (id) rowsByProject.set(id, [...(rowsByProject.get(id) ?? []), r]); else unmatchedRows.push(r);
  }
  const hubByProject = new Map<string, number>();
  const waiting: WaitingItem[] = [];
  for (const item of hubItems) {
    const pid = hubItemProject(item, projects);
    if (pid) hubByProject.set(pid, (hubByProject.get(pid) ?? 0) + 1);
    const p = projects.find(x => x.id === pid);
    waiting.push({ kind: 'hub_file', text: item.text, projectId: pid, projectName: p?.name ?? item.project, source: 'hub', url: `https://github.com/${settings.hub.repo}/blob/HEAD/WAITING_ON_ADEN.md` });
  }

  const cards: ProjectCard[] = projects.map(p => {
    const repo = p.repo ? repoMap.get(p.repo.toLowerCase()) : undefined;
    const rows = rowsByProject.get(p.id) ?? [];
    const local = localMap.get(p.id);
    const live = liveMap.get(p.id);
    const { status, reasons } = deriveStatus({ project: p, repo, planRows: rows, hubWaiting: hubByProject.get(p.id) ?? 0, local, live, now, staleDays: settings.staleDays });
    const nextRow = rows.find(r => r.kind === 'NOW') ?? rows.find(r => r.kind === 'NEXT') ?? rows.find(r => r.kind === 'WAITING');
    const blockRow = rows.find(r => r.kind === 'BLOCKED');
    const docId = docIdFrom(p.drive_doc);
    return {
      id: p.id,
      name: p.name,
      goal: p.one_line_goal,
      status,
      statusReasons: reasons,
      lastActivity: lastActivity({ repo, local, planRows: rows, now }),
      nextStep: p.next_step || nextRow?.text,
      blocker: p.blocker || blockRow?.blocker || (repo?.ci?.state === 'failure' ? `CI failing on ${repo.defaultBranch}` : undefined) || (live && !live.up ? `${live.url} is down` : undefined),
      owner: p.owner,
      repo,
      planRows: rows.slice(0, 8),
      local,
      live,
      links: {
        repo: repo?.url ?? (p.repo ? `https://github.com/${p.repo}` : undefined),
        prs: repo ? `${repo.url}/pulls` : undefined,
        doc: docId ? `https://docs.google.com/document/d/${docId}/edit` : p.drive_doc && /^https?:/.test(p.drive_doc) ? p.drive_doc : planDoc?.url,
        site: p.live_url,
      },
      ...(p.configErrors?.length ? { configErrors: p.configErrors } : {}),
    };
  });

  // ── Waiting on you ──
  for (const p of projects) {
    if (p.status === 'waiting_on_aden') waiting.push({ kind: 'registry', projectId: p.id, projectName: p.name, text: p.next_step || p.blocker || 'Marked waiting on Aden in the registry', source: projectSource === 'aden-hub' ? 'hub' : 'local' });
  }
  for (const r of [...repoMap.values(), ...otherRepos]) {
    for (const pr of r.openPulls.filter(x => x.draft)) {
      const p = projects.find(x => x.repo?.toLowerCase() === r.fullName.toLowerCase());
      const key = `${r.fullName}#${pr.number}`;
      if (waiting.some(w => w.kind === 'draft_pr' && w.text.startsWith(key))) continue;
      waiting.push({ kind: 'draft_pr', projectId: p?.id, projectName: p?.name ?? r.fullName, text: `${key} ${pr.title}${pr.ci ? ` — CI ${pr.ci.state}` : ''}`, url: pr.url, source: 'github' });
    }
  }
  for (const r of planRows) {
    const pid = matchRowToProject(r, projects);
    const pname = projects.find(x => x.id === pid)?.name;
    if (r.kind === 'BLOCKED') waiting.push({ kind: 'plan_blocked', projectId: pid, projectName: pname, text: r.text, url: planDoc?.url, source: 'drive' });
    else if (r.kind === 'WAITING' || /^aden\b/i.test(r.owner ?? '')) waiting.push({ kind: 'plan_owner', projectId: pid, projectName: pname, text: r.text, url: planDoc?.url, source: 'drive' });
  }

  // ── Optional local Ollama summaries ──
  if (settings.ollamaSummaries) {
    let fails = 0;
    for (const c of cards) {
      try { c.summary = await ollamaSummary(http, settings.ollamaModel || 'llama3.2', c); } catch { fails++; }
    }
    sources.push({ id: 'ollama', ok: fails === 0, badge: fails ? (fails === cards.length ? 'Ollama not running' : `${fails} summaries failed`) : undefined, detail: 'Local Ollama at 127.0.0.1:11434 only — no paid model APIs.' });
  }

  const snapshot: DashboardSnapshot = {
    refreshedAt: now.toISOString(),
    projectSource,
    projectSourceDetail,
    sources: sources.map(s => ({ ...s, ...(s.detail ? { detail: clean(s.detail) } : {}), ...(s.badge ? { badge: clean(s.badge) } : {}) })),
    waiting,
    cards,
    otherRepos,
    registryErrors,
    unassignedPlanRows: unmatchedRows.filter(x => x.kind === 'NOW' || x.kind === 'NEXT').slice(0, 10),
    ...(planDoc ? { planDoc } : {}),
  };
  return { snapshot, secretsUsed: secrets };
}
