/**
 * Project Dashboard — one Refresh press shows where every project is up to.
 * Opens instantly from the cached snapshot; every source fails into its own
 * badge. Read-only: nothing here writes to GitHub, Drive or any repo.
 * Tokens never reach the renderer — they stay in the main-process credential store.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  DashboardSettings, DashboardSnapshot, DerivedStatus, ProjectCard, ProjectConfig, RepoSummary, SourceState, WaitingItem,
} from '../../shared/project-dashboard-types';
import '../styles/project-dashboard.css';

const NZ_TZ = 'Pacific/Auckland';

export function formatNz(iso: string | undefined, withTime = true): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-NZ', {
    timeZone: NZ_TZ, day: 'numeric', month: 'short', year: 'numeric',
    ...(withTime ? { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' } : {}),
  }).format(d);
}

export function relativeDays(iso: string | undefined, now = Date.now()): string {
  if (!iso) return 'no activity found';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const mins = Math.round((now - t) / 60_000);
  if (mins < 60) return mins <= 1 ? 'just now' : `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  const days = Math.round(hrs / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

const STATUS_LABEL: Record<DerivedStatus, string> = {
  on_track: 'On track', waiting_on_aden: 'Waiting on Aden', blocked: 'Blocked', stale: 'Stale', paused: 'Paused', done: 'Done',
};
const STATUS_RULE: Record<DerivedStatus, string> = {
  blocked: 'Blocked = registry says blocked, a BLOCKED row in the Current Plan, CI failing on the default branch, or the site is down.',
  waiting_on_aden: 'Waiting on Aden = registry says waiting_on_aden, an item in WAITING_ON_ADEN.md, a plan row owned by Aden, or a draft PR awaiting review.',
  stale: 'Stale = nothing blocking or waiting, but no commit, push, local change or dated plan row within the stale limit (Settings).',
  on_track: 'On track = recent activity and nothing blocking or waiting on you.',
  paused: 'Paused = the registry marks this project paused.',
  done: 'Done = the registry marks this project done.',
};
const SOURCE_LABEL: Record<SourceState['id'], string> = {
  github: 'GitHub', drive: 'Google Drive', local: 'Local folders', live: 'Live sites', ollama: 'Ollama', hub: 'aden-hub',
};
const WAITING_LABEL: Record<WaitingItem['kind'], [string, string]> = {
  draft_pr: ['Draft PR', 'A draft pull request waiting for your review before anyone marks it ready or merges it.'],
  plan_owner: ['Plan: yours', 'A recent row in "HomeBot — Current Plan" that is waiting on you or names you as owner.'],
  plan_blocked: ['Plan: blocked', 'A recent BLOCKED row in "HomeBot — Current Plan".'],
  hub_file: ['WAITING_ON_ADEN.md', 'An open item in WAITING_ON_ADEN.md in the aden-hub repo.'],
  registry: ['Registry', 'The project registry marks this project waiting_on_aden; the text is its next step.'],
};

function openUrl(url?: string) {
  if (url) window.electron?.openExternalUrl?.(url);
}

function CiBadge({ ci, label }: { ci?: RepoSummary['ci']; label: string }) {
  if (!ci) return <span className="pd-ci pd-ci-none" title={`${label}: CI not checked (repo not read in detail, or no access).`}>CI ?</span>;
  const text = ci.state === 'success' ? 'CI ✓' : ci.state === 'failure' ? 'CI ✗' : ci.state === 'pending' ? 'CI …' : 'CI –';
  return <span className={`pd-ci pd-ci-${ci.state}`} title={`${label}: ${ci.state}${ci.detail ? ` — ${ci.detail}` : ''}`}>{text}</span>;
}

function SourceBadge({ s }: { s: SourceState }) {
  const tone = s.ok ? (s.badge ? 'warn' : 'ok') : 'error';
  const text = s.badge ?? `${SOURCE_LABEL[s.id]} ✓`;
  return (
    <span className={`pd-badge pd-badge-${tone}`} title={`${SOURCE_LABEL[s.id]}${s.mode ? ` (${s.mode})` : ''}: ${s.detail ?? (s.ok ? 'read OK' : 'failed')}`} data-source={s.id}>
      {tone === 'ok' ? '●' : tone === 'warn' ? '▲' : '✕'} {text}
    </span>
  );
}

function Card({ card }: { card: ProjectCard }) {
  const repo = card.repo;
  const drafts = repo?.openPulls.filter(p => p.draft).length ?? 0;
  return (
    <article className={`pd-card pd-status-${card.status}`} data-testid={`pd-card-${card.id}`}>
      <header className="pd-card-head">
        <h3 title={`${card.name}${card.goal ? ` — ${card.goal}` : ''}. Project id "${card.id}".`}>{card.name}</h3>
        <span className={`pd-pill pd-pill-${card.status}`} title={`${STATUS_LABEL[card.status]} because: ${card.statusReasons.join('; ')}.\n\nRule: ${STATUS_RULE[card.status]}`}>
          {STATUS_LABEL[card.status]}
        </span>
      </header>
      {card.goal && <p className="pd-goal" title="One-line goal from the project registry or settings.">{card.goal}</p>}
      {card.summary && <p className="pd-summary" title="One-line summary written by your local Ollama model from the facts on this card. No paid AI service was used.">🦙 {card.summary}</p>}
      {card.configErrors?.length ? (
        <p className="pd-config-error" title={`Problems in this project's registry entry (bad fields were ignored):\n• ${card.configErrors.join('\n• ')}`}>⚠ {card.configErrors.length} registry problem{card.configErrors.length > 1 ? 's' : ''}</p>
      ) : null}
      <dl className="pd-fields">
        <dt title="Newest of: last commit on the default branch, last push, last local commit, uncommitted local changes (count as now), and dated Current Plan rows.">Last activity</dt>
        <dd title={card.lastActivity ? `${formatNz(card.lastActivity)} (NZ time)` : 'No activity found in any source.'}>{relativeDays(card.lastActivity)}</dd>

        <dt title="Latest commit on the repo's default branch, with its date in NZ time.">Last commit</dt>
        <dd title={repo?.lastCommit ? `${repo.lastCommit.sha.slice(0, 8)} by ${repo.lastCommit.author ?? 'unknown'} — ${formatNz(repo.lastCommit.date)}\n${repo.lastCommit.message}` : repo?.error ? `Not read: ${repo.error}` : 'Not read — repo not mapped or only listed.'}>
          {repo?.lastCommit ? <><code>{repo.lastCommit.sha.slice(0, 7)}</code> {repo.lastCommit.message}</> : repo?.error ? <span className="pd-muted">{repo.error}</span> : <span className="pd-muted">—</span>}
        </dd>

        <dt title="Continuous integration on the default branch's head commit (GitHub Actions check runs plus commit statuses).">CI ({repo?.defaultBranch ?? 'main'})</dt>
        <dd><CiBadge ci={repo?.ci} label={`CI on ${repo?.defaultBranch ?? 'default branch'}`} />{repo?.headSha && <code className="pd-sha" title={`Default-branch head commit: ${repo.headSha}`}>{repo.headSha.slice(0, 7)}</code>}</dd>

        <dt title="Open pull requests on GitHub. Draft PRs are waiting for your review.">Open PRs</dt>
        <dd>
          {repo ? (repo.openPulls.length ? (
            <ul className="pd-prs">
              {repo.openPulls.slice(0, 4).map(pr => (
                <li key={pr.number}>
                  <button type="button" className="pd-link" onClick={() => openUrl(pr.url)} title={`Open PR #${pr.number} on GitHub: "${pr.title}"${pr.author ? ` by ${pr.author}` : ''}${pr.updatedAt ? `, updated ${formatNz(pr.updatedAt)}` : ''}.`}>#{pr.number}</button>
                  {' '}{pr.title}{' '}
                  {pr.draft && <span className="pd-tag" title="Draft: not ready to merge; waiting for your review.">draft</span>}
                  {pr.ci && <CiBadge ci={pr.ci} label={`CI on PR #${pr.number}`} />}
                </li>
              ))}
              {repo.openPulls.length > 4 && <li className="pd-muted" title="Use the PRs link below to see them all.">+{repo.openPulls.length - 4} more</li>}
            </ul>
          ) : <span className="pd-muted" title="No open pull requests.">none</span>) : <span className="pd-muted">—</span>}
          {drafts > 0 && <span className="pd-muted"> ({drafts} draft)</span>}
        </dd>

        <dt title="Open issues on GitHub (pull requests not counted).">Open issues</dt>
        <dd title="Open issues, excluding pull requests.">{repo ? repo.openIssues : '—'}</dd>

        <dt title="The project's next step: the registry's next_step, else the newest NOW / NEXT row for this project in the Current Plan.">Next step</dt>
        <dd title={card.nextStep ?? 'No next step recorded.'}>{card.nextStep ?? <span className="pd-muted">—</span>}</dd>

        <dt title="What is in the way: the registry's blocker, a BLOCKED plan row, failing CI or a down site.">Blocker</dt>
        <dd title={card.blocker ?? 'Nothing blocking.'} className={card.blocker ? 'pd-blocker' : ''}>{card.blocker ?? <span className="pd-muted">none</span>}</dd>

        {card.local && (<>
          <dt title="git status of the local folder set in Settings. Ahead/behind is relative to the last git fetch (the dashboard never fetches).">Local</dt>
          <dd title={`${card.local.folder}${card.local.branch ? ` on ${card.local.branch}` : ''}${card.local.upstream ? ` tracking ${card.local.upstream}` : ''}`}>
            {card.local.error ? <span className="pd-blocker">{card.local.error}</span> : (
              <>{card.local.branch ?? '?'} · {card.local.changed} changed · {card.local.untracked} untracked · ↑{card.local.ahead} ↓{card.local.behind}</>
            )}
          </dd>
        </>)}
        {card.live && (<>
          <dt title="Result of one GET request to the project's live URL during the last refresh.">Site</dt>
          <dd title={`${card.live.url} — ${card.live.up ? 'up' : 'down'}${card.live.status ? ` (HTTP ${card.live.status})` : ''}${card.live.ms !== undefined ? ` in ${card.live.ms} ms` : ''}${card.live.error ? ` — ${card.live.error}` : ''}`}>
            <span className={card.live.up ? 'pd-up' : 'pd-down'}>{card.live.up ? '▲ up' : '▼ down'}</span>{card.live.status ? ` HTTP ${card.live.status}` : ''}
          </dd>
        </>)}
      </dl>
      {card.planRows.length > 0 && (
        <details className="pd-plan">
          <summary title="Recent rows from 'HomeBot — Current Plan' that mention this project.">Current Plan rows ({card.planRows.length})</summary>
          <ul>
            {card.planRows.map((r, i) => (
              <li key={i} title={`${r.kind} row${r.sectionDate ? ` from the ${r.sectionDate} entry` : ''}${r.owner ? `, owner ${r.owner}` : ''}${r.blocker ? `, blocker: ${r.blocker}` : ''}. Found as a ${r.via} row.`}>
                <span className={`pd-kind pd-kind-${r.kind}`}>{r.kind}</span> {r.text}
              </li>
            ))}
          </ul>
        </details>
      )}
      <footer className="pd-links">
        <button type="button" className="pd-link" disabled={!card.links.repo} onClick={() => openUrl(card.links.repo)} title={card.links.repo ? `Open the repository on GitHub: ${card.links.repo}` : 'No repository mapped — set one in Settings or projects.yaml.'}>Repo</button>
        <button type="button" className="pd-link" disabled={!card.links.prs} onClick={() => openUrl(card.links.prs)} title={card.links.prs ? 'Open the pull request list on GitHub.' : 'No repository mapped.'}>PRs</button>
        <button type="button" className="pd-link" disabled={!card.links.doc} onClick={() => openUrl(card.links.doc)} title={card.links.doc ? `Open the project's Google Doc: ${card.links.doc}` : 'No Drive doc mapped and the Current Plan was not read.'}>Doc</button>
        <button type="button" className="pd-link" disabled={!card.links.site} onClick={() => openUrl(card.links.site)} title={card.links.site ? `Open the live site: ${card.links.site}` : 'No live URL mapped.'}>Site</button>
      </footer>
    </article>
  );
}

const EMPTY_PROJECT: ProjectConfig = { id: '', name: '' };

export function DashboardSettingsPanel({ settings, projectSource, onSave, onCancel }: {
  settings: DashboardSettings; projectSource?: DashboardSnapshot['projectSource'];
  onSave: (s: DashboardSettings) => Promise<string | null>; onCancel: () => void;
}) {
  const [draft, setDraft] = useState<DashboardSettings>(() => JSON.parse(JSON.stringify(settings)));
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const setProject = (i: number, patch: Partial<ProjectConfig>) => setDraft(d => ({ ...d, projects: d.projects.map((p, j) => (j === i ? { ...p, ...patch } : p)) }));
  const field = (i: number, key: keyof ProjectConfig, label: string, tip: string, placeholder = '') => (
    <label className="pd-set-field" title={tip}>
      <span>{label}</span>
      <input
        type="text" aria-label={`${label} for project ${i + 1}`} placeholder={placeholder} title={tip}
        value={key === 'plan_keywords' ? (draft.projects[i].plan_keywords ?? []).join(', ') : String(draft.projects[i][key] ?? '')}
        onChange={e => setProject(i, key === 'plan_keywords' ? { plan_keywords: e.target.value.split(',').map(s => s.trim()).filter(Boolean) } : { [key]: e.target.value } as Partial<ProjectConfig>)}
      />
    </label>
  );
  return (
    <section className="pd-settings" aria-label="Project Dashboard settings">
      <h3 title="Projects shown on the dashboard and where each one's data comes from.">Dashboard settings</h3>
      {projectSource === 'aden-hub' && (
        <p className="pd-note" title="When kingithegreat/aden-hub has a readable projects.yaml, it decides which projects appear. These in-app entries still supply local folders and plan keywords for projects with the same id.">
          aden-hub projects.yaml is the active project list. In-app entries with the same id add local folders and plan keywords.
        </p>
      )}
      <div className="pd-set-projects">
        {draft.projects.map((p, i) => (
          <fieldset key={i} className="pd-set-project">
            <legend title="One project card.">{p.name || `Project ${i + 1}`}</legend>
            {field(i, 'name', 'Name', 'The name shown on the card.', 'Nuvu Radio')}
            {field(i, 'id', 'Id', 'Short unique id (letters, digits, -). Must match the id in aden-hub projects.yaml to merge local settings.', 'nuvu-radio')}
            {field(i, 'repo', 'GitHub repo', 'owner/name or a github.com URL. Read-only: last commit, PRs, CI and issues.', 'kingithegreat/nuvu-radio')}
            {field(i, 'drive_doc', 'Drive doc', 'Google Doc id or URL for this project. The Doc link opens it. Leave empty to link the Current Plan.', 'https://docs.google.com/document/d/…')}
            {field(i, 'local_folder', 'Local folder', 'A git checkout on this PC. The dashboard runs a read-only git status there (no fetch, no changes).', 'C:\\Users\\you\\code\\nuvu-radio')}
            {field(i, 'live_url', 'Live URL', 'Deployed site to ping once per refresh (up/down).', 'https://nuvu-radio.vercel.app')}
            {field(i, 'one_line_goal', 'Goal', 'One line about what the project is for.', 'Online radio station')}
            {field(i, 'plan_keywords', 'Plan keywords', 'Comma-separated words that tie Current Plan rows to this project, e.g. "Nuvu, Radio Station". The name, id and repo name are always used too.', 'Nuvu, Radio Station')}
            <button type="button" className="btn-secondary pd-remove" onClick={() => setDraft(d => ({ ...d, projects: d.projects.filter((_, j) => j !== i) }))} title={`Remove "${p.name || `project ${i + 1}`}" from the dashboard. Nothing is deleted on GitHub or Drive.`}>Remove</button>
          </fieldset>
        ))}
      </div>
      <button type="button" className="btn-secondary" onClick={() => setDraft(d => ({ ...d, projects: [...d.projects, { ...EMPTY_PROJECT }] }))} title="Add another project card. Give it a name and at least a repo, folder or URL.">+ Add project</button>
      <div className="pd-set-grid">
        <label className="pd-set-field" title="GitHub account whose repositories are listed under 'Other repositories'."><span>GitHub owner</span>
          <input type="text" value={draft.github.owner} title="GitHub account whose repositories are listed." onChange={e => setDraft(d => ({ ...d, github: { ...d.github, owner: e.target.value } }))} /></label>
        <label className="pd-set-field" title="Name of the credential in Automation Center → Credentials that holds your GitHub token (field accessToken). The token itself is never stored here."><span>GitHub credential name</span>
          <input type="text" value={draft.github.credentialName} title="Credential name in Automation Center → Credentials." onChange={e => setDraft(d => ({ ...d, github: { ...d.github, credentialName: e.target.value } }))} /></label>
        <label className="pd-set-field" title="Name of the credential in Automation Center → Credentials with your Google refreshToken + clientId + clientSecret (or an accessToken). Read-only Drive access is enough."><span>Google credential name</span>
          <input type="text" value={draft.drive.credentialName} title="Credential name for Google Drive." onChange={e => setDraft(d => ({ ...d, drive: { ...d.drive, credentialName: e.target.value } }))} /></label>
        <label className="pd-set-field" title="Exact title of the plan Google Doc. Used to find it when no doc id is set."><span>Plan doc name</span>
          <input type="text" value={draft.drive.planDocName} title="Exact Google Doc title of the plan." onChange={e => setDraft(d => ({ ...d, drive: { ...d.drive, planDocName: e.target.value } }))} /></label>
        <label className="pd-set-field" title="Optional: the plan doc's id or URL. Faster and exact; overrides the name search."><span>Plan doc id / URL</span>
          <input type="text" value={draft.drive.planDocId ?? ''} title="Optional Google Doc id or URL of the plan." onChange={e => setDraft(d => ({ ...d, drive: { ...d.drive, planDocId: e.target.value } }))} /></label>
        <label className="pd-set-field" title="Private repo with projects.yaml and WAITING_ON_ADEN.md. Read-only; when missing or unreadable the in-app list above is used."><span>Registry repo</span>
          <input type="text" value={draft.hub.repo} title="owner/name of the registry repo (aden-hub)." onChange={e => setDraft(d => ({ ...d, hub: { ...d.hub, repo: e.target.value } }))} /></label>
        <label className="pd-set-field pd-set-check" title="Use aden-hub projects.yaml as the project list when it exists. Untick to always use the in-app list."><input type="checkbox" checked={draft.hub.enabled} onChange={e => setDraft(d => ({ ...d, hub: { ...d.hub, enabled: e.target.checked } }))} /><span>Use aden-hub registry</span></label>
        <label className="pd-set-field" title="A project with no commits, pushes, local changes or plan rows for this many days is marked Stale."><span>Stale after (days)</span>
          <input type="number" min={1} max={365} value={draft.staleDays} title="Days without activity before a card is Stale." onChange={e => setDraft(d => ({ ...d, staleDays: Number(e.target.value) || 14 }))} /></label>
        <label className="pd-set-field pd-set-check" title="Ask your local Ollama (127.0.0.1:11434) for a one-line summary per card. Free and local; no paid AI service. Off by default."><input type="checkbox" checked={draft.ollamaSummaries} onChange={e => setDraft(d => ({ ...d, ollamaSummaries: e.target.checked }))} /><span>Local Ollama summaries</span></label>
        <label className="pd-set-field" title="Local Ollama model name, e.g. llama3.2. Must already be pulled in Ollama."><span>Ollama model</span>
          <input type="text" value={draft.ollamaModel ?? ''} title="Ollama model name." onChange={e => setDraft(d => ({ ...d, ollamaModel: e.target.value }))} /></label>
      </div>
      {err && <p className="pd-blocker" role="alert">{err}</p>}
      <div className="pd-set-actions">
        <button type="button" className="btn-primary" disabled={saving} onClick={async () => { setSaving(true); setErr(await onSave(draft)); setSaving(false); }} title="Save these settings on this PC (no tokens are stored here). Press Refresh afterwards to re-read every source.">{saving ? 'Saving…' : 'Save settings'}</button>
        <button type="button" className="btn-secondary" onClick={onCancel} title="Close settings without saving.">Cancel</button>
      </div>
    </section>
  );
}

export function ProjectDashboard() {
  const [settings, setSettings] = useState<DashboardSettings | null>(null);
  const [snap, setSnap] = useState<DashboardSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [fromCache, setFromCache] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await window.electron?.projectDashboardGet?.();
        if (!alive) return;
        if (res?.success) { setSettings(res.settings); setSnap(res.snapshot); setFromCache(!!res.snapshot); }
        else setError('Project Dashboard is not available in this build.');
      } catch { if (alive) setError('Could not load the dashboard.'); }
      finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true); setError(null);
    try {
      const res = await window.electron?.projectDashboardRefresh?.();
      if (res?.success && res.snapshot) { setSnap(res.snapshot); setFromCache(false); if (res.cacheError) setError(`Refreshed, but the cache was not saved: ${res.cacheError}`); }
      else setError(res?.error ?? 'Refresh failed.');
    } catch { setError('Refresh failed.'); }
    finally { setRefreshing(false); }
  }, []);

  const saveSettings = useCallback(async (s: DashboardSettings): Promise<string | null> => {
    const res = await window.electron?.projectDashboardSaveSettings?.(s);
    if (res?.success && res.settings) { setSettings(res.settings); setShowSettings(false); return null; }
    return res?.error ?? 'Could not save settings.';
  }, []);

  const counts = useMemo(() => {
    const c: Partial<Record<DerivedStatus, number>> = {};
    for (const card of snap?.cards ?? []) c[card.status] = (c[card.status] ?? 0) + 1;
    return c;
  }, [snap]);

  return (
    <section className="project-dashboard" aria-label="Project Dashboard">
      <div className="pd-head">
        <div>
          <h2 title="Where every project is up to, from GitHub, the Current Plan doc, local folders and live sites. Read-only.">📊 Project Dashboard</h2>
          <p className="pd-refreshed" title="When the sources were last read, in New Zealand time (Pacific/Auckland). Cached results open instantly; press Refresh for live data.">
            {snap ? <>Last refreshed {formatNz(snap.refreshedAt)}{fromCache ? ' · cached' : ''}</> : loading ? 'Loading…' : 'Never refreshed — press Refresh'}
          </p>
        </div>
        <div className="pd-head-actions">
          <button type="button" className="btn-primary" onClick={refresh} disabled={refreshing || loading} title="Read every source now (GitHub, Google Drive Current Plan, aden-hub, local git status, live sites). Read-only — nothing is changed anywhere. Takes a few seconds.">
            {refreshing ? '↻ Refreshing…' : '↻ Refresh'}
          </button>
          <button type="button" className={showSettings ? 'btn-primary' : 'btn-secondary'} aria-pressed={showSettings} disabled={!settings} onClick={() => setShowSettings(v => !v)} title="Add or remove projects and map each one to its GitHub repo, Drive doc, local folder and live URL. Tokens are set in 🔑 Credentials, not here.">
            ⚙ Settings
          </button>
        </div>
      </div>

      {error && <div className="automation-error" role="alert"><span>{error}</span><button onClick={() => setError(null)} aria-label="Dismiss error" title="Dismiss this message.">✕</button></div>}

      {showSettings && settings && <DashboardSettingsPanel settings={settings} projectSource={snap?.projectSource} onSave={saveSettings} onCancel={() => setShowSettings(false)} />}

      {snap && (
        <>
          <div className="pd-badges" aria-label="Source status">
            <span className={`pd-badge ${snap.projectSource === 'aden-hub' ? 'pd-badge-ok' : 'pd-badge-info'}`} data-testid="pd-project-source"
              title={`Where the project list came from: ${snap.projectSourceDetail ?? snap.projectSource}. aden-hub projects.yaml is used when readable; otherwise the in-app Settings list.`}>
              Projects: {snap.projectSource === 'aden-hub' ? 'aden-hub' : 'in-app settings'}
            </span>
            {snap.sources.map(s => <SourceBadge key={s.id} s={s} />)}
          </div>

          <section className="pd-waiting" aria-label="Waiting on you">
            <h3 title="Everything that needs you: draft PRs to review, Current Plan rows owned by you or BLOCKED, WAITING_ON_ADEN.md items, and projects the registry marks waiting on you.">
              Waiting on you <span className="pd-count">{snap.waiting.length}</span>
            </h3>
            {snap.waiting.length === 0 ? <p className="pd-muted" title="Nothing found in any source.">Nothing waiting on you. 🎉</p> : (
              <ul>
                {snap.waiting.map((w, i) => (
                  <li key={i}>
                    <span className={`pd-wkind pd-wkind-${w.kind}`} title={WAITING_LABEL[w.kind][1]}>{WAITING_LABEL[w.kind][0]}</span>
                    {w.projectName && <span className="pd-wproj" title="The project this item belongs to.">{w.projectName}</span>}
                    <span className="pd-wtext" title={w.text}>{w.text}</span>
                    {w.url && <button type="button" className="pd-link" onClick={() => openUrl(w.url)} title={`Open where this came from: ${w.url}`}>Open</button>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="pd-summary-row" title="How many cards are in each status. Hover a card's status for the reason.">
            {(['blocked', 'waiting_on_aden', 'stale', 'on_track', 'paused', 'done'] as DerivedStatus[]).filter(s => counts[s]).map(s => (
              <span key={s} className={`pd-pill pd-pill-${s}`} title={STATUS_RULE[s]}>{STATUS_LABEL[s]}: {counts[s]}</span>
            ))}
          </div>

          <div className="pd-cards">{snap.cards.map(c => <Card key={c.id} card={c} />)}</div>

          {snap.registryErrors.length > 0 && (
            <section className="pd-registry-errors" aria-label="Registry problems">
              <h3 title="Entries in aden-hub projects.yaml that failed validation. Bad fields are ignored; entries without a valid id are skipped.">Registry problems</h3>
              <ul>{snap.registryErrors.map((e, i) => (
                <li key={i} title={e.errors.join('\n')}><span className="pd-badge pd-badge-error">✕ entry {e.index + 1}{e.id ? ` (${e.id})` : ''}</span> {e.errors.join('; ')}</li>
              ))}</ul>
            </section>
          )}

          {snap.unassignedPlanRows && snap.unassignedPlanRows.length > 0 && (
            <details className="pd-other">
              <summary title="Recent NOW / NEXT rows in the Current Plan that did not match any project. Add plan keywords in Settings to place them on a card.">Current Plan — other rows ({snap.unassignedPlanRows.length})</summary>
              <ul>{snap.unassignedPlanRows.map((r, i) => <li key={i} title={`${r.kind}${r.sectionDate ? ` · ${r.sectionDate}` : ''}`}><span className={`pd-kind pd-kind-${r.kind}`}>{r.kind}</span> {r.text}</li>)}</ul>
            </details>
          )}

          {snap.otherRepos.length > 0 && (
            <details className="pd-other">
              <summary title="Every other repository on the GitHub account, newest push first. Recently active ones are read in detail when a token is set.">Other repositories ({snap.otherRepos.length})</summary>
              <table className="pd-table">
                <thead><tr>
                  <th title="Repository name.">Repo</th><th title="Last push to any branch (NZ time).">Last push</th>
                  <th title="Open pull requests (detail read only for recently active repos).">PRs</th><th title="Open issues (includes PRs when only listed).">Issues</th><th title="CI on the default branch head.">CI</th>
                </tr></thead>
                <tbody>{snap.otherRepos.map(r => (
                  <tr key={r.fullName}>
                    <td><button type="button" className="pd-link" onClick={() => openUrl(r.url)} title={`Open ${r.fullName} on GitHub${r.private ? ' (private)' : ''}.`}>{r.fullName.split('/')[1]}</button>{r.private && <span className="pd-tag" title="Private repository.">private</span>}</td>
                    <td title={formatNz(r.pushedAt)}>{relativeDays(r.pushedAt)}</td>
                    <td title={r.shallow ? 'Not read in detail this refresh.' : r.openPulls.map(p => `#${p.number} ${p.title}${p.draft ? ' (draft)' : ''}`).join('\n') || 'No open PRs.'}>{r.shallow ? '—' : r.openPulls.length}</td>
                    <td title="Open issues.">{r.openIssues}</td>
                    <td>{r.shallow ? <span className="pd-muted" title="Not read in detail this refresh.">—</span> : <CiBadge ci={r.ci} label={`CI on ${r.fullName}`} />}</td>
                  </tr>
                ))}</tbody>
              </table>
            </details>
          )}
        </>
      )}
    </section>
  );
}
