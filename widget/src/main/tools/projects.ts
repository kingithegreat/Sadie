/**
 * HomeBot Project Brain & Workflow Automation Tools
 *
 * Turns HomeBot into the central control plane for all of the owner's projects
 * (Nuvu Radio, HomeBot, Comand, Business Builder, QoteFlow, etc.).
 *
 * Security invariants:
 * - Every command runs via execFile with an explicit argv array (never a shell).
 * - Only binaries in ALLOWED_BINS may be executed.
 * - Every local project path is verified with isWithinHomeDir() before running.
 * - User overrides live in ~/.homebot/projects.json (merged over config/projects.json).
 */

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { isWithinHomeDir } from '../utils/home-boundary';
import { automationsFilePath } from './automation';
import { ToolDefinition, ToolHandler, ToolResult } from './types';

const execFileAsync = promisify(execFile);
const HOME_DIR = os.homedir();

export const ALLOWED_BINS = new Set([
  'git',
  'npm',
  'npx',
  'node',
  'gh',
  'pnpm',
  'yarn',
  'python',
  'python3',
]);

export interface ProjectWorkflow {
  bin: string;
  args: string[];
  description?: string;
  timeoutMs?: number;
}

export interface ProjectEntry {
  id: string;
  name: string;
  description?: string;
  repo?: string;
  localPath?: string;
  liveUrl?: string;
  adminUrl?: string;
  supabaseRef?: string;
  vercelProject?: string;
  tags?: string[];
  workflows?: Record<string, ProjectWorkflow>;
}

export interface AutomationPreset {
  id: string;
  name: string;
  description: string;
  scheduleMinutes: number;
  instructions: string;
}

export interface ProjectRegistryFile {
  owner?: string;
  defaultSearchRoots?: string[];
  projects: ProjectEntry[];
}

function expandHome(p: string): string {
  if (p === '~') return HOME_DIR;
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(HOME_DIR, p.slice(2));
  return p;
}

function truncate(text: string, max = 8000): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + `\n... (truncated, ${text.length} chars total)`;
}

function bundledRegistryPaths(): string[] {
  const candidates = [
    path.resolve(__dirname, '../../../../config/projects.json'),
    path.resolve(__dirname, '../../../../../config/projects.json'),
    path.resolve(process.cwd(), 'config/projects.json'),
    path.resolve(process.cwd(), '../config/projects.json'),
  ];
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) candidates.unshift(path.join(resourcesPath, 'config', 'projects.json'));
  return candidates;
}

export function userProjectsFilePath(): string {
  return process.env.HOMEBOT_PROJECTS_FILE || path.join(HOME_DIR, '.homebot', 'projects.json');
}

export function loadProjectRegistry(): { owner: string; defaultSearchRoots: string[]; projects: ProjectEntry[] } {
  let base: ProjectRegistryFile = { owner: 'kingithegreat', defaultSearchRoots: ['~/Projects', '~/kingithegreat', '~/Documents/GitHub', '~/Desktop', '~'], projects: [] };
  for (const candidate of bundledRegistryPaths()) {
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as ProjectRegistryFile;
        if (Array.isArray(parsed.projects)) {
          base = { ...base, ...parsed };
          break;
        }
      }
    } catch { /* try next candidate */ }
  }

  const userFile = userProjectsFilePath();
  if (fs.existsSync(userFile)) {
    try {
      const userParsed = JSON.parse(fs.readFileSync(userFile, 'utf8')) as Partial<ProjectRegistryFile>;
      if (Array.isArray(userParsed.projects)) {
        const byId = new Map<string, ProjectEntry>();
        for (const p of base.projects) byId.set(p.id, p);
        for (const up of userParsed.projects) {
          const prev = byId.get(up.id);
          byId.set(up.id, prev ? { ...prev, ...up, workflows: { ...(prev.workflows || {}), ...(up.workflows || {}) } } : up);
        }
        base.projects = [...byId.values()];
      }
      if (Array.isArray(userParsed.defaultSearchRoots) && userParsed.defaultSearchRoots.length > 0) {
        base.defaultSearchRoots = userParsed.defaultSearchRoots;
      }
      if (userParsed.owner) base.owner = userParsed.owner;
    } catch { /* ignore malformed user override */ }
  }

  return {
    owner: base.owner || 'kingithegreat',
    defaultSearchRoots: base.defaultSearchRoots || ['~/Projects', '~/kingithegreat', '~/Documents/GitHub', '~/Desktop', '~'],
    projects: base.projects,
  };
}

export function saveUserProjectOverride(entry: ProjectEntry): void {
  const userFile = userProjectsFilePath();
  fs.mkdirSync(path.dirname(userFile), { recursive: true });
  let existing: ProjectRegistryFile = { projects: [] };
  if (fs.existsSync(userFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(userFile, 'utf8')) as ProjectRegistryFile;
      if (Array.isArray(parsed.projects)) existing = parsed;
    } catch { /* start fresh */ }
  }
  const idx = existing.projects.findIndex(p => p.id === entry.id);
  if (idx >= 0) existing.projects[idx] = { ...existing.projects[idx], ...entry };
  else existing.projects.push(entry);
  fs.writeFileSync(userFile, JSON.stringify(existing, null, 2), 'utf8');
}

export function resolveLocalProjectPath(project: ProjectEntry, searchRoots: string[]): string | null {
  if (project.localPath) {
    const resolved = path.resolve(expandHome(project.localPath));
    if (isWithinHomeDir(resolved, HOME_DIR) && fs.existsSync(resolved)) return resolved;
  }
  const repoName = project.repo?.split('/')[1];
  const candidateNames = [...new Set([repoName, project.id].filter(Boolean) as string[])];
  for (const root of searchRoots) {
    const baseDir = path.resolve(expandHome(root));
    for (const folder of candidateNames) {
      const candidate = path.join(baseDir, folder);
      if (isWithinHomeDir(candidate, HOME_DIR) && fs.existsSync(path.join(candidate, '.git'))) {
        return candidate;
      }
    }
  }
  return null;
}

async function runArgv(bin: string, args: string[], cwd: string, timeoutMs = 60000): Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number }> {
  const baseBin = path.basename(bin).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  if (!ALLOWED_BINS.has(baseBin)) {
    return { ok: false, stdout: '', stderr: `Binary "${bin}" is not in the allowed workflow binaries list.`, exitCode: 1 };
  }
  if (!isWithinHomeDir(path.resolve(cwd), HOME_DIR)) {
    return { ok: false, stdout: '', stderr: `Working directory "${cwd}" is outside home directory (${HOME_DIR}).`, exitCode: 1 };
  }
  const effectiveBin = process.platform === 'win32' && ['npm', 'npx', 'pnpm', 'yarn'].includes(baseBin) ? `${baseBin}.cmd` : bin;
  try {
    const { stdout, stderr } = await execFileAsync(effectiveBin, args, {
      cwd,
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { ok: true, stdout: truncate(stdout.trim()), stderr: truncate(stderr.trim()), exitCode: 0 };
  } catch (err: any) {
    return {
      ok: false,
      stdout: truncate(String(err?.stdout || '').trim()),
      stderr: truncate(String(err?.stderr || err?.message || 'Command failed').trim()),
      exitCode: typeof err?.code === 'number' ? err.code : 1,
    };
  }
}

async function checkHttpHealth(url: string): Promise<{ ok: boolean; status: number | null; latencyMs: number; error?: string }> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'follow', signal: controller.signal });
    return { ok: res.ok, status: res.status, latencyMs: Date.now() - start };
  } catch (err: any) {
    return { ok: false, status: null, latencyMs: Date.now() - start, error: err?.message || 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

async function checkGitStatus(localPath: string): Promise<{ branch: string; dirtyCount: number; lastCommit: string } | null> {
  const [branchRes, statusRes, logRes] = await Promise.all([
    runArgv('git', ['rev-parse', '--abbrev-ref', 'HEAD'], localPath, 10000),
    runArgv('git', ['status', '--porcelain'], localPath, 10000),
    runArgv('git', ['log', '-1', '--oneline'], localPath, 10000),
  ]);
  if (!branchRes.ok) return null;
  const dirtyCount = statusRes.stdout ? statusRes.stdout.split('\n').filter(Boolean).length : 0;
  return { branch: branchRes.stdout || 'unknown', dirtyCount, lastCommit: logRes.stdout || '' };
}

async function checkGitHubMeta(repo: string): Promise<{ openPrs: number; lastCi: string | null } | null> {
  try {
    const [prRes, runRes] = await Promise.all([
      execFileAsync('gh', ['pr', 'list', '-R', repo, '--state', 'open', '--json', 'number'], { timeout: 10000, windowsHide: true }),
      execFileAsync('gh', ['run', 'list', '-R', repo, '-L', '1', '--json', 'conclusion,status'], { timeout: 10000, windowsHide: true }),
    ]);
    const prs = JSON.parse(prRes.stdout || '[]');
    const runs = JSON.parse(runRes.stdout || '[]');
    const lastCi = runs[0] ? (runs[0].conclusion || runs[0].status || null) : null;
    return { openPrs: Array.isArray(prs) ? prs.length : 0, lastCi };
  } catch {
    return null;
  }
}

export const BUILTIN_AUTOMATION_PRESETS: AutomationPreset[] = [
  {
    id: 'homebot-preset-morning-projects-sweep',
    name: 'Morning All-Projects Health Sweep',
    description: 'Checks live URLs, local git status, open PRs, and CI across all active projects.',
    scheduleMinutes: 720,
    instructions:
      'Run projects_batch_sweep with preset="health_sweep" and tag="active", then run nuvu_station_status. Give me a short briefing of anything needing attention: offline sites, failing CI, open PRs, dirty repos, or Nuvu Radio issues.',
  },
  {
    id: 'homebot-preset-nuvu-auditor',
    name: 'Nuvu Radio Audio Auditor + HLS',
    description: 'Audits pending Nuvu Radio uploads and generates HLS streams locally every 30 minutes.',
    scheduleMinutes: 30,
    instructions:
      'Run projects_run_workflow with project_id="nuvu-radio" and workflow="auditor-hls". Report how many tracks were audited or transcoded and flag any errors.',
  },
  {
    id: 'homebot-preset-nuvu-watchdog',
    name: 'Nuvu Radio Live Station Watchdog',
    description: 'Checks that nuvu-radio.vercel.app is online and playing every hour.',
    scheduleMinutes: 60,
    instructions:
      'Run nuvu_station_status. If the station is unreachable or has no current track, notify me immediately with the details.',
  },
  {
    id: 'homebot-preset-weekly-pull-test',
    name: 'Weekly Pull & Test Active Repos',
    description: 'Pulls latest main and runs tests on all locally cloned active projects.',
    scheduleMinutes: 10080,
    instructions:
      'Run projects_batch_sweep with preset="pull_and_test" and tag="active". Summarize which repos updated cleanly and report any test failures.',
  },
];

// ============= TOOL DEFINITIONS =============

export const projectsListDef: ToolDefinition = {
  name: 'projects_list',
  description:
    'List all registered projects managed by HomeBot (Nuvu Radio, HomeBot, Comand, Business Builder, QoteFlow, etc.), including resolved local folder paths, live URLs, and runnable workflows.',
  category: 'utility',
  parameters: {
    type: 'object',
    properties: {
      tag: { type: 'string', description: 'Optional tag filter (e.g. "active", "web", "game", "music", "ai")' },
    },
    required: [],
  },
};

export const projectsStatusDef: ToolDefinition = {
  name: 'projects_status',
  description:
    'Check live health, local git status (branch & uncommitted changes), open GitHub PRs, and latest CI status for one project or all registered projects.',
  category: 'utility',
  parameters: {
    type: 'object',
    properties: {
      project_id: { type: 'string', description: 'Optional project ID (e.g. "nuvu-radio", "homebot", "comand"). Omit to check all matching projects.' },
      tag: { type: 'string', description: 'Optional tag filter when checking multiple projects (e.g. "active")' },
      include_github: { type: 'boolean', description: 'Query GitHub open PRs and CI via gh CLI (default: true)', default: true },
    },
    required: [],
  },
};

export const projectsRegisterDef: ToolDefinition = {
  name: 'projects_register',
  description:
    'Add a new project or update an existing project in HomeBot\'s Project Brain registry (~/.homebot/projects.json), such as setting its local folder path, live URL, or custom workflow.',
  category: 'utility',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Short project slug/ID (e.g. "nuvu-radio", "my-new-app")' },
      name: { type: 'string', description: 'Human-readable project name' },
      local_path: { type: 'string', description: 'Local folder path on this machine (must be inside home directory)' },
      repo: { type: 'string', description: 'GitHub owner/repo (e.g. "kingithegreat/nuvu-radio")' },
      live_url: { type: 'string', description: 'Live production URL (https://...)' },
      admin_url: { type: 'string', description: 'Optional admin dashboard URL' },
      description: { type: 'string', description: 'Short project description' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Tags (e.g. ["active", "web"])' },
    },
    required: ['id', 'name'],
  },
};

export const projectsRunWorkflowDef: ToolDefinition = {
  name: 'projects_run_workflow',
  description:
    'Run a registered workflow command for a project (e.g. "pull", "lint", "typecheck", "test", "build", "auditor", "auditor-hls") safely using whitelisted argv execution.',
  category: 'utility',
  parameters: {
    type: 'object',
    properties: {
      project_id: { type: 'string', description: 'Project ID from projects_list (e.g. "nuvu-radio", "homebot", "comand")' },
      workflow: { type: 'string', description: 'Workflow key defined on the project (e.g. "test", "build", "pull", "auditor-hls")' },
    },
    required: ['project_id', 'workflow'],
  },
};

export const projectsBatchSweepDef: ToolDefinition = {
  name: 'projects_batch_sweep',
  description:
    'Run an automated multi-project workflow across all or tagged projects: "health_sweep" (live HTTP + git + GitHub CI), "pull_all" (git pull on all local repos), or "pull_and_test" (git pull + run test workflow on all local repos).',
  category: 'utility',
  parameters: {
    type: 'object',
    properties: {
      preset: {
        type: 'string',
        enum: ['health_sweep', 'pull_all', 'pull_and_test'],
        description: 'Batch automation preset to run',
      },
      tag: { type: 'string', description: 'Optional tag filter (default: "active")', default: 'active' },
    },
    required: ['preset'],
  },
};

export const nuvuStationStatusDef: ToolDefinition = {
  name: 'nuvu_station_status',
  description:
    'Check Nuvu Radio live station status (/api/now-playing: current track, artist, upcoming queue) and local auditor readiness (ffmpeg, fpcalc, local nuvu-radio repo path).',
  category: 'utility',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
};

export const projectsSeedAutomationsDef: ToolDefinition = {
  name: 'projects_seed_automations',
  description:
    'Install ready-to-run scheduled workflow automations into HomeBot\'s Automation Center (Morning All-Projects Health Sweep, Nuvu Radio Auditor + HLS every 30 min, Live Station Watchdog, Weekly Pull & Test). Safe and idempotent.',
  category: 'utility',
  parameters: {
    type: 'object',
    properties: {
      enabled: { type: 'boolean', description: 'Whether newly seeded automations start enabled (default: true)', default: true },
    },
    required: [],
  },
};

// ============= HANDLERS =============

export const projectsListHandler: ToolHandler = async (args): Promise<ToolResult> => {
  const reg = loadProjectRegistry();
  const tag = typeof args.tag === 'string' && args.tag.trim() ? args.tag.trim().toLowerCase() : null;
  const list = reg.projects
    .filter(p => !tag || (p.tags || []).some(t => t.toLowerCase() === tag))
    .map(p => {
      const resolvedPath = resolveLocalProjectPath(p, reg.defaultSearchRoots);
      return {
        id: p.id,
        name: p.name,
        description: p.description || '',
        repo: p.repo || null,
        liveUrl: p.liveUrl || null,
        adminUrl: p.adminUrl || null,
        tags: p.tags || [],
        localPath: resolvedPath,
        clonedLocally: Boolean(resolvedPath),
        workflows: Object.keys(p.workflows || {}),
      };
    });
  return { success: true, result: { count: list.length, projects: list } };
};

export const projectsStatusHandler: ToolHandler = async (args): Promise<ToolResult> => {
  const reg = loadProjectRegistry();
  const projectId = typeof args.project_id === 'string' ? args.project_id.trim() : '';
  const tag = typeof args.tag === 'string' && args.tag.trim() ? args.tag.trim().toLowerCase() : null;
  const includeGithub = args.include_github !== false;

  const targets = projectId
    ? reg.projects.filter(p => p.id === projectId)
    : reg.projects.filter(p => !tag || (p.tags || []).some(t => t.toLowerCase() === tag));

  if (projectId && targets.length === 0) {
    return { success: false, error: `Unknown project "${projectId}". Call projects_list to see valid IDs.` };
  }

  const results = await Promise.all(
    targets.map(async p => {
      const localPath = resolveLocalProjectPath(p, reg.defaultSearchRoots);
      const [http, git, github] = await Promise.all([
        p.liveUrl ? checkHttpHealth(p.liveUrl) : Promise.resolve(null),
        localPath ? checkGitStatus(localPath) : Promise.resolve(null),
        includeGithub && p.repo ? checkGitHubMeta(p.repo) : Promise.resolve(null),
      ]);
      return {
        id: p.id,
        name: p.name,
        repo: p.repo || null,
        liveUrl: p.liveUrl || null,
        adminUrl: p.adminUrl || null,
        localPath,
        http,
        git,
        github,
        workflows: Object.keys(p.workflows || {}),
      };
    })
  );

  return { success: true, result: { checked: results.length, projects: results } };
};

export const projectsRegisterHandler: ToolHandler = async (args): Promise<ToolResult> => {
  const id = String(args.id || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  const name = String(args.name || '').trim();
  if (!id || !name) return { success: false, error: 'Both id and name are required.' };

  let localPath: string | undefined;
  if (args.local_path) {
    const resolved = path.resolve(expandHome(String(args.local_path)));
    if (!isWithinHomeDir(resolved, HOME_DIR)) {
      return { success: false, error: `local_path must be within home directory (${HOME_DIR}).` };
    }
    localPath = resolved;
  }

  const entry: ProjectEntry = {
    id,
    name,
    ...(localPath ? { localPath } : {}),
    ...(args.repo ? { repo: String(args.repo).trim() } : {}),
    ...(args.live_url ? { liveUrl: String(args.live_url).trim() } : {}),
    ...(args.admin_url ? { adminUrl: String(args.admin_url).trim() } : {}),
    ...(args.description ? { description: String(args.description).trim() } : {}),
    ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
  };

  saveUserProjectOverride(entry);
  return { success: true, result: { saved: entry, file: userProjectsFilePath() } };
};

export const projectsRunWorkflowHandler: ToolHandler = async (args): Promise<ToolResult> => {
  const reg = loadProjectRegistry();
  const projectId = String(args.project_id || '').trim();
  const workflowKey = String(args.workflow || '').trim();

  const project = reg.projects.find(p => p.id === projectId);
  if (!project) return { success: false, error: `Unknown project "${projectId}".` };

  const wf = project.workflows?.[workflowKey];
  if (!wf) {
    const available = Object.keys(project.workflows || {});
    return { success: false, error: `Unknown workflow "${workflowKey}" for ${project.name}. Available: ${available.join(', ') || 'none'}` };
  }

  const localPath = resolveLocalProjectPath(project, reg.defaultSearchRoots);
  if (!localPath) {
    return {
      success: false,
      error: `Project "${project.name}" is not cloned locally in your search roots (${reg.defaultSearchRoots.join(', ')}). Clone it or register its local_path with projects_register.`,
    };
  }

  const out = await runArgv(wf.bin, wf.args, localPath, wf.timeoutMs || 90000);
  return {
    success: out.ok,
    result: {
      project: project.id,
      workflow: workflowKey,
      cwd: localPath,
      exitCode: out.exitCode,
      stdout: out.stdout,
      stderr: out.stderr,
    },
    ...(out.ok ? {} : { error: out.stderr || `Workflow "${workflowKey}" exited with code ${out.exitCode}` }),
  };
};

export const projectsBatchSweepHandler: ToolHandler = async (args, context): Promise<ToolResult> => {
  const preset = String(args.preset || 'health_sweep');
  const tag = typeof args.tag === 'string' && args.tag.trim() ? args.tag.trim().toLowerCase() : 'active';

  if (preset === 'health_sweep') {
    return projectsStatusHandler({ tag, include_github: true }, context);
  }

  const reg = loadProjectRegistry();
  const targets = reg.projects.filter(p => !tag || tag === 'all' || (p.tags || []).some(t => t.toLowerCase() === tag));
  const summary: Array<{ id: string; name: string; localPath: string | null; steps: Record<string, { ok: boolean; detail: string }> }> = [];

  for (const p of targets) {
    const localPath = resolveLocalProjectPath(p, reg.defaultSearchRoots);
    const steps: Record<string, { ok: boolean; detail: string }> = {};
    if (!localPath) {
      summary.push({ id: p.id, name: p.name, localPath: null, steps: { skip: { ok: true, detail: 'Not cloned locally' } } });
      continue;
    }
    if (p.workflows?.pull) {
      const r = await runArgv(p.workflows.pull.bin, p.workflows.pull.args, localPath, 30000);
      steps.pull = { ok: r.ok, detail: r.ok ? (r.stdout || 'up to date') : r.stderr };
    }
    if (preset === 'pull_and_test' && p.workflows?.test) {
      const r = await runArgv(p.workflows.test.bin, p.workflows.test.args, localPath, 120000);
      steps.test = { ok: r.ok, detail: r.ok ? 'passed' : (r.stderr || r.stdout || `exit ${r.exitCode}`) };
    }
    summary.push({ id: p.id, name: p.name, localPath, steps });
  }

  return { success: true, result: { preset, tag, count: summary.length, projects: summary } };
};

export const nuvuStationStatusHandler: ToolHandler = async (): Promise<ToolResult> => {
  const reg = loadProjectRegistry();
  const nuvu = reg.projects.find(p => p.id === 'nuvu-radio');
  const baseUrl = nuvu?.liveUrl || 'https://nuvu-radio.vercel.app';
  const localPath = nuvu ? resolveLocalProjectPath(nuvu, reg.defaultSearchRoots) : null;

  let nowPlaying: any = null;
  let httpOk = false;
  let httpError: string | null = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/now-playing`, { signal: controller.signal });
    httpOk = res.ok;
    if (res.ok) nowPlaying = await res.json();
    else httpError = `HTTP ${res.status}`;
  } catch (err: any) {
    httpError = err?.message || 'unreachable';
  } finally {
    clearTimeout(timer);
  }

  const checkBin = async (bin: string) => {
    try {
      await execFileAsync(bin, ['-version'], { timeout: 4000, windowsHide: true });
      return true;
    } catch {
      return false;
    }
  };
  const [hasFfmpeg, hasFpcalc] = await Promise.all([checkBin('ffmpeg'), checkBin('fpcalc')]);

  return {
    success: true,
    result: {
      liveUrl: baseUrl,
      adminUrl: `${baseUrl.replace(/\/$/, '')}/admin`,
      online: httpOk,
      error: httpError,
      mode: nowPlaying?.station?.mode ?? null,
      currentTrack: nowPlaying?.current
        ? {
            title: nowPlaying.current.title,
            artist: nowPlaying.current.artist?.name ?? null,
            genre: nowPlaying.current.genre ?? null,
            explicit: Boolean(nowPlaying.current.explicit),
          }
        : null,
      upNextCount: Array.isArray(nowPlaying?.next) ? nowPlaying.next.length : 0,
      localRepoPath: localPath,
      auditorReady: {
        localRepoFound: Boolean(localPath),
        ffmpeg: hasFfmpeg,
        fpcalc: hasFpcalc,
        supabaseServiceKeyInEnv: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
      },
    },
  };
};

export const projectsSeedAutomationsHandler: ToolHandler = async (args): Promise<ToolResult> => {
  const enabled = args.enabled !== false;
  const file = automationsFilePath();
  let existing: any[] = [];
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) existing = parsed;
    } catch { /* start fresh */ }
  }

  const existingIds = new Set(existing.map(a => a?.id));
  const added: string[] = [];
  const skipped: string[] = [];
  const now = new Date().toISOString();

  for (const preset of BUILTIN_AUTOMATION_PRESETS) {
    if (existingIds.has(preset.id)) {
      skipped.push(preset.name);
      continue;
    }
    existing.push({
      id: preset.id,
      name: preset.name,
      description: preset.description,
      instructions: preset.instructions,
      trigger: 'schedule',
      scheduleMinutes: preset.scheduleMinutes,
      enabled,
      createdAt: now,
    });
    added.push(preset.name);
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(existing, null, 2), 'utf8');

  return {
    success: true,
    result: { added, skipped, totalAutomations: existing.length, storePath: file },
  };
};

export const projectBrainToolDefs: ToolDefinition[] = [
  projectsListDef,
  projectsStatusDef,
  projectsRegisterDef,
  projectsRunWorkflowDef,
  projectsBatchSweepDef,
  nuvuStationStatusDef,
  projectsSeedAutomationsDef,
];

export const projectBrainToolHandlers: Record<string, ToolHandler> = {
  projects_list: projectsListHandler,
  projects_status: projectsStatusHandler,
  projects_register: projectsRegisterHandler,
  projects_run_workflow: projectsRunWorkflowHandler,
  projects_batch_sweep: projectsBatchSweepHandler,
  nuvu_station_status: nuvuStationStatusHandler,
  projects_seed_automations: projectsSeedAutomationsHandler,
};
