/**
 * project-orchestrator.ts — Pure, Electron-free multi-project registry,
 * YAML codec, fuzzy matcher, and cross-project standup briefing engine.
 *
 * Compatible 1:1 with `aden-hub/projects.yaml` and `scripts/check.py` so
 * HomeBot, Antigravity, Claude, and GitHub Actions share one live source of truth.
 */

export type ProjectStatus = 'active' | 'waiting_on_aden' | 'blocked' | 'paused' | 'done';

export const ALLOWED_PROJECT_STATUSES: readonly ProjectStatus[] = [
  'active',
  'waiting_on_aden',
  'blocked',
  'paused',
  'done',
] as const;

export interface ProjectRecord {
  id: string;
  name: string;
  one_line_goal: string;
  status: ProjectStatus;
  next_step: string;
  blocker: string;
  owner: string;
  repo: string;
  drive_doc: string;
  live_url: string;
  local_folder: string;
  last_checked: string;
  evidence: string[];
}

export interface ProjectGitProbe {
  isRepo: boolean;
  branch?: string;
  dirtyCount?: number;
  lastCommitHash?: string;
  lastCommitSubject?: string;
  lastCommitDate?: string;
}

export interface ProjectServiceProbe {
  url: string;
  reachable: boolean;
  summary?: string;
}

export type ProjectRecommendedMode = 'media' | 'code' | 'quiz' | 'automation' | 'chat';

export interface OrchestratedProject extends ProjectRecord {
  localExists: boolean;
  git: ProjectGitProbe;
  service?: ProjectServiceProbe;
  recommendedMode: ProjectRecommendedMode;
  guardrails: string[];
}

export interface ProjectOrchestratorSummary {
  total: number;
  active: number;
  waitingOnAden: number;
  blocked: number;
  paused: number;
  done: number;
  localFoldersFound: number;
  dirtyRepos: number;
  liveServicesUp: number;
}

export interface ProjectOrchestratorSnapshot {
  hubDir: string;
  projectsFile: string;
  rulesLoaded: boolean;
  generatedAtNz: string;
  summary: ProjectOrchestratorSummary;
  projects: OrchestratedProject[];
  sharedRules: string[];
}

export type ProjectOrchestratorAction =
  | 'open_folder'
  | 'open_drive'
  | 'open_repo'
  | 'open_live'
  | 'open_workspace'
  | 'start_radio'
  | 'validate_hub';

export interface ProjectActionResult {
  ok: boolean;
  action: ProjectOrchestratorAction;
  projectId?: string;
  message: string;
  target?: string;
  mode?: ProjectRecommendedMode;
  error?: string;
}

export interface ProjectUpdatePatch {
  name?: string;
  one_line_goal?: string;
  status?: ProjectStatus;
  next_step?: string;
  blocker?: string;
  owner?: string;
  repo?: string;
  drive_doc?: string;
  live_url?: string;
  local_folder?: string;
  add_evidence?: string;
  evidence?: string[];
}

/** Return today's date in New Zealand time (`Pacific/Auckland`) as YYYY-MM-DD. */
export function getNewZealandDateString(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Pacific/Auckland',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback to UTC+13 approximation if ICU timezone data is absent.
  }
  const shifted = new Date(now.getTime() + 13 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function unquoteYamlScalar(raw: string): string {
  const val = raw.trim();
  if (val.length >= 2) {
    if (val.startsWith('"') && val.endsWith('"')) {
      return val.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    if (val.startsWith("'") && val.endsWith("'")) {
      return val.slice(1, -1).replace(/''/g, "'");
    }
  }
  return val;
}

function quoteYamlScalar(val: string, forceQuote = false): string {
  const clean = String(val ?? '').replace(/\r?\n/g, ' ').trim();
  if (clean === '') return '""';
  const needsQuote =
    forceQuote ||
    /[:#\[\]{},&*!?|>'\"%@`]/.test(clean) ||
    /^\s|\s$/.test(clean) ||
    /^(true|false|null|yes|no|\d+(\.\d+)?)$/i.test(clean);
  if (!needsQuote) return clean;
  if (!clean.includes("'")) return `'${clean}'`;
  return `"${clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Pure parser for `aden-hub/projects.yaml` mirroring `scripts/check.py`.
 */
export function parseOrchestratorProjectsYaml(raw: string): ProjectRecord[] {
  const projects: Record<string, unknown>[] = [];
  let current: Record<string, unknown> | null = null;
  let inListKey: string | null = null;

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, '');
    const stripped = line.trim();
    if (!stripped || stripped.startsWith('#') || stripped === 'projects:') continue;

    if (/^\s{2}-\s+/.test(line)) {
      current = {};
      projects.push(current);
      inListKey = null;
      const rest = stripped.slice(1).trim();
      const colonIdx = rest.indexOf(':');
      if (colonIdx !== -1) {
        const k = rest.slice(0, colonIdx).trim();
        const v = rest.slice(colonIdx + 1).trim();
        current[k] = unquoteYamlScalar(v);
      }
      continue;
    }

    if (!current) continue;

    if (/^\s{6}-\s+/.test(line) && inListKey) {
      const list = current[inListKey];
      if (Array.isArray(list)) {
        list.push(unquoteYamlScalar(stripped.slice(1).trim()));
      }
      continue;
    }

    if (/^\s{4}[a-zA-Z0-9_]+:/.test(line)) {
      const colonIdx = stripped.indexOf(':');
      const key = stripped.slice(0, colonIdx).trim();
      const val = stripped.slice(colonIdx + 1).trim();
      if (val === '') {
        current[key] = [];
        inListKey = key;
      } else if (val === '[]') {
        current[key] = [];
        inListKey = null;
      } else {
        current[key] = unquoteYamlScalar(val);
        inListKey = null;
      }
    }
  }

  return projects.map((p): ProjectRecord => {
    const rawStatus = String(p.status || 'waiting_on_aden').trim();
    const status: ProjectStatus = (ALLOWED_PROJECT_STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as ProjectStatus)
      : 'waiting_on_aden';
    const evidence = Array.isArray(p.evidence)
      ? p.evidence.map((e) => String(e)).filter(Boolean)
      : [];
    return {
      id: String(p.id || '').trim(),
      name: String(p.name || p.id || 'Untitled Project').trim(),
      one_line_goal: String(p.one_line_goal || 'unknown - Aden to confirm').trim(),
      status,
      next_step: String(p.next_step || 'unknown - Aden to confirm').trim(),
      blocker: String(p.blocker ?? '').trim(),
      owner: String(p.owner || 'Aden').trim(),
      repo: String(p.repo ?? '').trim(),
      drive_doc: String(p.drive_doc ?? '').trim(),
      live_url: String(p.live_url ?? '').trim(),
      local_folder: String(p.local_folder ?? '').trim(),
      last_checked: String(p.last_checked || getNewZealandDateString()).trim(),
      evidence: evidence.length > 0 ? evidence : ['unknown - Aden to confirm'],
    };
  }).filter((p) => p.id.length > 0);
}

/**
 * Serialize `ProjectRecord[]` cleanly in the exact 2/4/6-space YAML format
 * validated by `aden-hub/scripts/check.py`.
 */
export function serializeProjectsYaml(projects: ProjectRecord[]): string {
  const lines: string[] = ['projects:'];
  for (let i = 0; i < projects.length; i++) {
    const p = projects[i];
    if (i > 0) lines.push('');
    lines.push(`  - id: ${quoteYamlScalar(p.id)}`);
    lines.push(`    name: ${quoteYamlScalar(p.name)}`);
    lines.push(`    one_line_goal: ${quoteYamlScalar(p.one_line_goal)}`);
    lines.push(`    status: ${p.status}`);
    lines.push(`    next_step: ${quoteYamlScalar(p.next_step)}`);
    lines.push(`    blocker: ${quoteYamlScalar(p.blocker)}`);
    lines.push(`    owner: ${quoteYamlScalar(p.owner)}`);
    lines.push(`    repo: ${quoteYamlScalar(p.repo)}`);
    lines.push(`    drive_doc: ${quoteYamlScalar(p.drive_doc)}`);
    lines.push(`    live_url: ${quoteYamlScalar(p.live_url)}`);
    lines.push(`    local_folder: ${quoteYamlScalar(p.local_folder)}`);
    lines.push(`    last_checked: "${p.last_checked}"`);
    lines.push('    evidence:');
    const ev = p.evidence.length > 0 ? p.evidence : ['unknown - Aden to confirm'];
    for (const item of ev) {
      lines.push(`      - ${quoteYamlScalar(item)}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * Regenerate `WAITING_ON_ADEN.md` in the exact format produced by `scripts/check.py`.
 */
export function renderWaitingOnAdenMarkdown(projects: ProjectRecord[]): string {
  const waiting = projects.filter((p) => p.status === 'waiting_on_aden');
  const lines: string[] = [
    '# Waiting on Aden',
    '',
    '_Auto-generated by `scripts/check.py` from `projects.yaml`. Do not edit by hand._',
    '',
    `**Total items waiting on Aden:** ${waiting.length}`,
    '',
  ];
  if (waiting.length === 0) {
    lines.push('Nothing is currently waiting on Aden.', '');
    return lines.join('\n');
  }
  waiting.forEach((p, idx) => {
    lines.push(`## ${idx + 1}. ${p.name} (\`${p.id}\`)`);
    lines.push(`- **Owner:** ${p.owner}`);
    lines.push(`- **Decision / Action Needed:** ${p.next_step}`);
    if (p.blocker) lines.push(`- **Blocker / Notes:** ${p.blocker}`);
    if (p.repo) lines.push(`- **Repo:** ${p.repo}`);
    if (p.live_url) lines.push(`- **Live URL:** ${p.live_url}`);
    lines.push(`- **Last Checked (NZ):** ${p.last_checked}`);
    lines.push('- **Evidence:**');
    for (const ev of p.evidence) {
      lines.push(`  - ${ev}`);
    }
    lines.push('');
  });
  return lines.join('\n');
}

/** Pick the best HomeBot workspace mode for orchestrating a given project. */
export function recommendModeForProject(p: Pick<ProjectRecord, 'id' | 'name' | 'one_line_goal'> & { repo?: string }): ProjectRecommendedMode {
  const hay = `${p.id} ${p.name} ${p.one_line_goal}`.toLowerCase();
  if (/leila|flappy|ancient|streetlight|nuvu|radio|youtube|channel|longwhite420|video|music/.test(hay)) {
    return 'media';
  }
  if (/cert|ccna|network\+|study|quiz/.test(hay)) {
    return 'quiz';
  }
  if (
    /sadie|homebot|command|comand|businessflow|arcade|autoclicker|clicker|cv-website|github\.io|code/.test(hay) ||
    /^https?:\/\/github\.com\//i.test(p.repo || '')
  ) {
    return 'code';
  }
  return 'chat';
}

/** Compute project-specific safety guardrails surfaced by HomeBot before acting. */
export function guardrailsForProject(p: Pick<ProjectRecord, 'id' | 'name'>): string[] {
  const rules: string[] = ['No paid APIs or cloud spend without explicit OK'];
  const id = p.id.toLowerCase();
  if (id.includes('leila') || id.includes('ancient')) {
    rules.push('NEVER move/rename Drive Ancient_Pathways or edit MS-RIG-0');
    rules.push('Zero burned subtitles on rendered episodes (separate .srt only)');
  }
  if (id.includes('nuvu') || id.includes('streetlight') || id.includes('longwhite')) {
    rules.push('Rights gate: Suno free-plan demos stay non-commercial');
  }
  if (id.includes('homebot') || id.includes('sadie')) {
    rules.push('Verify tsc + Jest before committing; never leak API keys');
  }
  return rules;
}

/** Fuzzy lookup by id, partial name, or repo/keyword. */
export function resolveProjectByQuery<T extends ProjectRecord>(
  projects: T[],
  query: string,
): T | null {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return null;
  const exactId = projects.find((p) => p.id.toLowerCase() === q);
  if (exactId) return exactId;
  const exactName = projects.find((p) => p.name.toLowerCase() === q);
  if (exactName) return exactName;
  const partialId = projects.find((p) => p.id.toLowerCase().includes(q) || q.includes(p.id.toLowerCase()));
  if (partialId) return partialId;
  const partialName = projects.find((p) =>
    `${p.name} ${p.one_line_goal} ${p.repo}`.toLowerCase().includes(q),
  );
  return partialName ?? null;
}

/** Build a concise cross-project standup briefing suitable for chat or UI. */
export function buildCrossProjectBrief(snapshot: ProjectOrchestratorSnapshot): string {
  const { summary, projects } = snapshot;
  const active = projects.filter((p) => p.status === 'active');
  const waiting = projects.filter((p) => p.status === 'waiting_on_aden');
  const blocked = projects.filter((p) => p.status === 'blocked');
  const dirty = projects.filter((p) => p.git.isRepo && (p.git.dirtyCount ?? 0) > 0);
  const liveServices = projects.filter((p) => p.service);

  const lines: string[] = [
    `# Cross-Project Orchestration Briefing (${snapshot.generatedAtNz} NZ)`,
    '',
    `**Portfolio:** ${summary.total} projects — **${summary.active} active**, **${summary.waitingOnAden} waiting on Aden**, **${summary.blocked} blocked**, **${summary.paused} paused**, **${summary.done} done**.`,
    `**Local Health:** ${summary.localFoldersFound} local folders ready · ${summary.dirtyRepos} dirty Git repo(s) · ${summary.liveServicesUp} live local service(s) up.`,
    '',
  ];

  if (active.length > 0) {
    lines.push('## Active Momentum');
    for (const p of active) {
      const gitTag = p.git.isRepo
        ? ` [git: ${p.git.branch || 'main'}${p.git.dirtyCount ? `, ${p.git.dirtyCount} uncommitted` : ', clean'}]`
        : '';
      const svcTag = p.service
        ? ` [service: ${p.service.reachable ? 'LIVE' : 'OFFLINE'}]`
        : '';
      lines.push(`- **${p.name}** (\`${p.id}\`)${gitTag}${svcTag} — Next: ${p.next_step}`);
    }
    lines.push('');
  }

  if (waiting.length > 0) {
    lines.push('## Waiting on Aden (Decisions Needed)');
    for (const p of waiting) {
      lines.push(`- **${p.name}** (\`${p.id}\`) — ${p.next_step}`);
    }
    lines.push('');
  }

  if (blocked.length > 0) {
    lines.push('## Blocked');
    for (const p of blocked) {
      lines.push(`- **${p.name}** (\`${p.id}\`) — ${p.blocker || p.next_step}`);
    }
    lines.push('');
  }

  if (dirty.length > 0 || liveServices.length > 0) {
    lines.push('## Local Machine Telemetry');
    for (const p of dirty) {
      lines.push(`- Uncommitted changes in **${p.name}** (${p.git.dirtyCount} files on \`${p.git.branch}\`)`);
    }
    for (const p of liveServices) {
      lines.push(`- Service **${p.name}** (${p.service!.url}): ${p.service!.reachable ? 'ONLINE' : 'OFFLINE'}${p.service!.summary ? ` — ${p.service!.summary}` : ''}`);
    }
  }

  return lines.join('\n').trim();
}
