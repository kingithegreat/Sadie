/**
 * project-orchestrator.ts — Main-process Multi-Project Orchestration Engine.
 *
 * Reads and updates `aden-hub/projects.yaml` (single source of truth), probes
 * real local folder / Git / service health safely (within home boundary, env
 * scrubbed, bounded timeouts), and executes safe cross-project orchestration
 * actions (open workspace/folder/Drive/GitHub, start Nuvu Radio, validate hub).
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { shell } from 'electron';
import {
  ALLOWED_PROJECT_STATUSES,
  buildCrossProjectBrief,
  getNewZealandDateString,
  guardrailsForProject,
  recommendModeForProject,
  renderWaitingOnAdenMarkdown,
  resolveProjectByQuery,
  serializeProjectsYaml,
  type OrchestratedProject,
  type ProjectActionResult,
  type ProjectGitProbe,
  type ProjectOrchestratorAction,
  type ProjectOrchestratorSnapshot,
  type ProjectRecord,
  type ProjectServiceProbe,
  type ProjectStatus,
  type ProjectUpdatePatch,
} from '../shared/project-orchestrator';
import { parseProjectsYaml } from './project-dashboard/registry';
import { resolveWithinHome } from './utils/path-guard';
import { scrubChildProcessEnv } from './utils/untrusted-content';

/** Adapt the dashboard registry to the Hub's display/action fields. Never
 * serialize a partial parse over a damaged or newer registry. */
export function readHubProjects(raw: string): ProjectRecord[] {
  const { projects, fatal, errors } = parseProjectsYaml(raw);
  if (fatal) throw new Error(fatal);
  if (errors.length) {
    throw new Error('Invalid projects.yaml: ' + errors.map(e =>
      (e.id ?? 'entry ' + (e.index + 1)) + ': ' + e.errors.join(', ')).join(' | '));
  }
  return projects.map(p => ({
    id: p.id, name: p.name, status: p.status ?? 'waiting_on_aden',
    one_line_goal: p.one_line_goal ?? '', next_step: p.next_step ?? '',
    blocker: p.blocker ?? '', owner: p.owner ?? '',
    repo: p.repo ? 'https://github.com/' + p.repo : '',
    drive_doc: p.drive_doc ?? '', live_url: p.live_url ?? '',
    local_folder: p.local_folder ?? '', last_checked: p.last_checked ?? '',
    evidence: typeof p.evidence === 'string' ? [p.evidence] : p.evidence ?? [],
    plan_keywords: p.plan_keywords,
  }));
}

const execFileAsync = promisify(execFile);

/**
 * Locate Aden's canonical `aden-hub` directory without hardcoding usernames.
 */
export function resolveProjectsHubDir(overrideDir?: string): string {
  if (overrideDir && overrideDir.trim()) return path.resolve(overrideDir.trim());
  const fromEnv = (process.env.HOMEBOT_PROJECTS_HUB_DIR || '').trim();
  if (fromEnv) return path.resolve(fromEnv);

  const candidates = [
    path.join(os.homedir(), '.gemini', 'antigravity', 'scratch', 'aden-hub'),
    path.join(os.homedir(), 'aden-hub'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'HomeBot', 'aden-hub'),
    path.join(os.homedir(), '.config', 'HomeBot', 'aden-hub'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'projects.yaml'))) return dir;
  }
  return candidates[0];
}

function readSharedRules(hubDir: string): string[] {
  const rulesPath = path.join(hubDir, 'RULES.md');
  if (!fs.existsSync(rulesPath)) return [];
  try {
    const raw = fs.readFileSync(rulesPath, 'utf8');
    return raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^\d+\.\s+/.test(l))
      .map((l) => l.replace(/^\d+\.\s+/, '').replace(/\*\*/g, ''));
  } catch {
    return [];
  }
}

function isUsableLocalFolder(raw: string): boolean {
  const clean = (raw || '').trim();
  if (!clean || /^unknown\b/i.test(clean)) return false;
  const check = resolveWithinHome(clean);
  if ('error' in check) return false;
  try {
    return fs.existsSync(check.resolved) && fs.statSync(check.resolved).isDirectory();
  } catch {
    return false;
  }
}

async function probeGitRepo(folderPath: string): Promise<ProjectGitProbe> {
  if (!fs.existsSync(path.join(folderPath, '.git'))) {
    return { isRepo: false };
  }
  const env = scrubChildProcessEnv(process.env);
  try {
    const [branchRes, statusRes, logRes] = await Promise.all([
      execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: folderPath, env, timeout: 3000, windowsHide: true }),
      execFileAsync('git', ['status', '--porcelain'], { cwd: folderPath, env, timeout: 3000, windowsHide: true }),
      execFileAsync('git', ['log', '-1', '--format=%h|%s|%cs'], { cwd: folderPath, env, timeout: 3000, windowsHide: true }),
    ]);
    const branch = branchRes.stdout.trim() || 'HEAD';
    const dirtyLines = statusRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const [hash, subject, date] = logRes.stdout.trim().split('|');
    return {
      isRepo: true,
      branch,
      dirtyCount: dirtyLines.length,
      lastCommitHash: hash || undefined,
      lastCommitSubject: subject || undefined,
      lastCommitDate: date || undefined,
    };
  } catch {
    return { isRepo: true };
  }
}

function probeLocalHttpHealth(urlString: string, timeoutMs = 1500): Promise<ProjectServiceProbe> {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(urlString);
      if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
        resolve({ url: urlString, reachable: false });
        return;
      }
      const req = http.get(
        {
          hostname: '127.0.0.1',
          port: parsed.port || 80,
          path: parsed.pathname + parsed.search,
          timeout: timeoutMs,
        },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (body.length < 4096) body += chunk;
          });
          res.on('end', () => {
            const ok = !!res.statusCode && res.statusCode >= 200 && res.statusCode < 300;
            let summary: string | undefined;
            try {
              const parsedJson = JSON.parse(body);
              if (parsedJson?.station) {
                summary = `${parsedJson.station} (${parsedJson.tracks ?? 0} tracks, ${parsedJson.channels ?? 0} channels)`;
              }
            } catch {
              // Plain-text health endpoint.
            }
            resolve({ url: urlString, reachable: ok, summary });
          });
        },
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({ url: urlString, reachable: false });
      });
      req.on('error', () => resolve({ url: urlString, reachable: false }));
    } catch {
      resolve({ url: urlString, reachable: false });
    }
  });
}

function extractLocalServiceUrl(project: ProjectRecord): string | null {
  for (const ev of project.evidence) {
    const match = ev.match(/^local:(http:\/\/(?:127\.0\.0\.1|localhost):\d+\S*)$/i);
    if (match) return match[1];
  }
  return null;
}

/**
 * Load all projects from `aden-hub/projects.yaml` and enrich with live local
 * folder, Git, and loopback service health telemetry.
 */
export async function getProjectOrchestratorSnapshot(
  opts?: { hubDir?: string; probeHealth?: boolean },
): Promise<ProjectOrchestratorSnapshot> {
  const hubDir = resolveProjectsHubDir(opts?.hubDir);
  const projectsFile = path.join(hubDir, 'projects.yaml');
  const sharedRules = readSharedRules(hubDir);
  const records = fs.existsSync(projectsFile)
    ? readHubProjects(fs.readFileSync(projectsFile, 'utf8'))
    : [];
  const shouldProbe = opts?.probeHealth !== false;

  const projects: OrchestratedProject[] = await Promise.all(
    records.map(async (rec): Promise<OrchestratedProject> => {
      const localExists = isUsableLocalFolder(rec.local_folder);
      const git: ProjectGitProbe = shouldProbe && localExists
        ? await probeGitRepo(rec.local_folder)
        : { isRepo: localExists && fs.existsSync(path.join(rec.local_folder, '.git')) };

      const serviceUrl = extractLocalServiceUrl(rec);
      const service = shouldProbe && serviceUrl
        ? await probeLocalHttpHealth(serviceUrl)
        : undefined;

      return {
        ...rec,
        localExists,
        git,
        service,
        recommendedMode: recommendModeForProject(rec),
        guardrails: guardrailsForProject(rec),
      };
    }),
  );

  const summary = {
    total: projects.length,
    active: projects.filter((p) => p.status === 'active').length,
    waitingOnAden: projects.filter((p) => p.status === 'waiting_on_aden').length,
    blocked: projects.filter((p) => p.status === 'blocked').length,
    paused: projects.filter((p) => p.status === 'paused').length,
    done: projects.filter((p) => p.status === 'done').length,
    localFoldersFound: projects.filter((p) => p.localExists).length,
    dirtyRepos: projects.filter((p) => p.git.isRepo && (p.git.dirtyCount ?? 0) > 0).length,
    liveServicesUp: projects.filter((p) => p.service?.reachable).length,
  };

  return {
    hubDir,
    projectsFile,
    rulesLoaded: sharedRules.length > 0,
    generatedAtNz: getNewZealandDateString(),
    summary,
    projects,
    sharedRules,
  };
}

function writeProjectsAtomically(hubDir: string, projects: ProjectRecord[]): void {
  const yaml = serializeProjectsYaml(projects);
  readHubProjects(yaml); // Reject invalid edits before touching either file.
  fs.mkdirSync(hubDir, { recursive: true });
  const projectsPath = path.join(hubDir, 'projects.yaml');
  const tmpProjects = `${projectsPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpProjects, yaml, 'utf8');
  fs.renameSync(tmpProjects, projectsPath);

  const waitingPath = path.join(hubDir, 'WAITING_ON_ADEN.md');
  const tmpWaiting = `${waitingPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpWaiting, renderWaitingOnAdenMarkdown(projects), 'utf8');
  fs.renameSync(tmpWaiting, waitingPath);
}

/**
 * Update an existing project in `projects.yaml`, stamp today's NZ date, and
 * automatically keep `WAITING_ON_ADEN.md` in sync.
 */
export function updateProjectRecord(
  query: string,
  patch: ProjectUpdatePatch,
  opts?: { hubDir?: string },
): { ok: true; project: ProjectRecord } | { ok: false; error: string } {
  const hubDir = resolveProjectsHubDir(opts?.hubDir);
  const projectsFile = path.join(hubDir, 'projects.yaml');
  if (!fs.existsSync(projectsFile)) {
    return { ok: false, error: `projects.yaml not found at ${projectsFile}` };
  }
  const projects = readHubProjects(fs.readFileSync(projectsFile, 'utf8'));
  const target = resolveProjectByQuery(projects, query);
  if (!target) {
    return { ok: false, error: `No project matched "${query}".` };
  }

  if (patch.status !== undefined && !(ALLOWED_PROJECT_STATUSES as readonly string[]).includes(patch.status)) {
    return { ok: false, error: `Invalid status "${patch.status}". Allowed: ${ALLOWED_PROJECT_STATUSES.join(', ')}` };
  }

  if (typeof patch.name === 'string' && patch.name.trim()) target.name = patch.name.trim();
  if (typeof patch.one_line_goal === 'string' && patch.one_line_goal.trim()) target.one_line_goal = patch.one_line_goal.trim();
  if (patch.status) target.status = patch.status as ProjectStatus;
  if (typeof patch.next_step === 'string') target.next_step = patch.next_step.trim();
  if (typeof patch.blocker === 'string') target.blocker = patch.blocker.trim();
  if (typeof patch.owner === 'string' && patch.owner.trim()) target.owner = patch.owner.trim();
  if (typeof patch.repo === 'string') target.repo = patch.repo.trim();
  if (typeof patch.drive_doc === 'string') target.drive_doc = patch.drive_doc.trim();
  if (typeof patch.live_url === 'string') target.live_url = patch.live_url.trim();
  if (typeof patch.local_folder === 'string') target.local_folder = patch.local_folder.trim();
  if (Array.isArray(patch.evidence) && patch.evidence.length > 0) {
    target.evidence = patch.evidence.map((e) => String(e).trim()).filter(Boolean);
  }
  if (typeof patch.add_evidence === 'string' && patch.add_evidence.trim()) {
    const cleanEv = patch.add_evidence.trim();
    if (!target.evidence.includes(cleanEv)) {
      target.evidence = target.evidence.filter((e) => e !== 'unknown - Aden to confirm');
      target.evidence.push(cleanEv);
    }
  }
  target.last_checked = getNewZealandDateString();

  writeProjectsAtomically(hubDir, projects);
  return { ok: true, project: target };
}

/**
 * Add a brand-new project to `aden-hub/projects.yaml` and regenerate `WAITING_ON_ADEN.md`.
 */
export function addProjectRecord(
  input: Partial<ProjectRecord> & { id: string; name: string },
  opts?: { hubDir?: string },
): { ok: true; project: ProjectRecord } | { ok: false; error: string } {
  const cleanId = String(input.id || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleanId) return { ok: false, error: 'Project id is required (lowercase letters, digits, hyphens).' };
  if (!input.name?.trim()) return { ok: false, error: 'Project name is required.' };

  const hubDir = resolveProjectsHubDir(opts?.hubDir);
  const projectsFile = path.join(hubDir, 'projects.yaml');
  const projects = fs.existsSync(projectsFile)
    ? readHubProjects(fs.readFileSync(projectsFile, 'utf8'))
    : [];

  if (projects.some((p) => p.id.toLowerCase() === cleanId)) {
    return { ok: false, error: `Project "${cleanId}" already exists. Use projects_update instead.` };
  }

  const status: ProjectStatus =
    input.status && (ALLOWED_PROJECT_STATUSES as readonly string[]).includes(input.status)
      ? input.status
      : 'active';

  const evidence = Array.isArray(input.evidence) && input.evidence.length > 0
    ? input.evidence.map((e) => String(e).trim()).filter(Boolean)
    : ['Added by Aden via HomeBot Project Orchestrator'];

  const record: ProjectRecord = {
    id: cleanId,
    name: input.name.trim(),
    one_line_goal: (input.one_line_goal || 'unknown - Aden to confirm').trim(),
    status,
    next_step: (input.next_step || 'unknown - Aden to confirm').trim(),
    blocker: (input.blocker || '').trim(),
    owner: (input.owner || 'Aden').trim(),
    repo: (input.repo || '').trim(),
    drive_doc: (input.drive_doc || '').trim(),
    live_url: (input.live_url || '').trim(),
    local_folder: (input.local_folder || '').trim(),
    last_checked: getNewZealandDateString(),
    evidence,
  };

  projects.push(record);
  writeProjectsAtomically(hubDir, projects);
  return { ok: true, project: record };
}

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Execute a safe cross-project orchestration action (open folder/URL, start Nuvu
 * Radio, route to the project's HomeBot workspace mode, or validate `aden-hub`).
 */
export async function dispatchProjectAction(
  action: ProjectOrchestratorAction,
  projectQuery?: string,
  opts?: { hubDir?: string },
): Promise<ProjectActionResult> {
  const hubDir = resolveProjectsHubDir(opts?.hubDir);

  if (action === 'validate_hub') {
    if (!fs.existsSync(path.join(hubDir, 'projects.yaml'))) {
      return { ok: false, action, message: 'Missing projects.yaml', error: 'Registry not found' };
    }
    const snap = await getProjectOrchestratorSnapshot({ hubDir, probeHealth: false });
    return {
      ok: true,
      action,
      message: `Validated ${snap.summary.total} projects (${snap.summary.waitingOnAden} waiting on Aden).`,
    };
  }

  const snap = await getProjectOrchestratorSnapshot({ hubDir, probeHealth: false });
  const project = projectQuery ? resolveProjectByQuery(snap.projects, projectQuery) : null;
  if (!project) {
    return { ok: false, action, message: `Project "${projectQuery || ''}" not found.`, error: 'Project not found' };
  }

  if (action === 'open_folder') {
    const check = resolveWithinHome(project.local_folder);
    if ('error' in check || !fs.existsSync(check.resolved)) {
      return {
        ok: false,
        action,
        projectId: project.id,
        message: `Local folder is not available for ${project.name}.`,
        error: 'error' in check ? check.error : 'Folder does not exist on this PC',
      };
    }
    const errMsg = await shell.openPath(check.resolved);
    if (errMsg) {
      return { ok: false, action, projectId: project.id, message: `Could not open folder: ${errMsg}`, error: errMsg };
    }
    return { ok: true, action, projectId: project.id, target: check.resolved, message: `Opened ${project.name} folder.` };
  }

  if (action === 'open_drive' || action === 'open_repo' || action === 'open_live') {
    const url =
      action === 'open_drive' ? project.drive_doc
        : action === 'open_repo' ? project.repo
          : project.live_url;
    if (!isSafeHttpsUrl(url)) {
      return {
        ok: false,
        action,
        projectId: project.id,
        message: `No valid URL configured for ${action} on ${project.name}.`,
        error: 'Missing or invalid URL',
      };
    }
    await shell.openExternal(url);
    return { ok: true, action, projectId: project.id, target: url, message: `Opened ${url}` };
  }

  if (action === 'start_radio') {
    try {
      const { startRadioStation } = await import('./radio-station');
      const status = await startRadioStation();
      return {
        ok: status.running,
        action,
        projectId: project.id,
        target: status.url || undefined,
        message: status.running
          ? `${status.stationName || 'Nuvu Radio'} is LIVE at ${status.url}.`
          : status.error || 'Could not start radio server.',
        ...(status.running ? {} : { error: status.error || 'Radio failed to start' }),
      };
    } catch (err: any) {
      return { ok: false, action, projectId: project.id, message: 'Could not start Nuvu Radio.', error: err?.message };
    }
  }

  if (action === 'open_workspace') {
    return {
      ok: true,
      action,
      projectId: project.id,
      mode: project.recommendedMode,
      target: project.localExists ? project.local_folder : project.drive_doc || project.repo,
      message: `Routing ${project.name} to HomeBot ${project.recommendedMode} workspace.`,
    };
  }

  return { ok: false, action, projectId: project.id, message: `Unsupported action: ${action}`, error: 'Unsupported action' };
}

export async function generateCrossProjectBriefing(opts?: { hubDir?: string }): Promise<{
  snapshot: ProjectOrchestratorSnapshot;
  briefing: string;
}> {
  const snapshot = await getProjectOrchestratorSnapshot({ hubDir: opts?.hubDir, probeHealth: true });
  return { snapshot, briefing: buildCrossProjectBrief(snapshot) };
}
