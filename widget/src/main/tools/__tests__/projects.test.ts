import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import {
  ALLOWED_BINS,
  BUILTIN_AUTOMATION_PRESETS,
  loadProjectRegistry,
  projectsBatchSweepHandler,
  projectsListHandler,
  projectsRegisterHandler,
  projectsRunWorkflowHandler,
  projectsSeedAutomationsHandler,
  projectsStatusHandler,
  resolveLocalProjectPath,
  saveUserProjectOverride,
} from '../projects';

const ctx = { executionId: 'test-exec-real' };

describe('HomeBot Project Brain — real-world end-to-end actions', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.homedir(), '.homebot-projects-e2e-'));
  const prevProjectsFile = process.env.HOMEBOT_PROJECTS_FILE;
  const origTemp = process.env.TEMP;
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/api/now-playing') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ station: { mode: 'supabase' }, current: { title: 'Real Track', artist: { name: 'Streetlight' }, genre: 'Hip-hop' }, next: [] }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(() => {
    process.env.HOMEBOT_PROJECTS_FILE = path.join(tmpDir, 'projects.json');
    process.env.TEMP = tmpDir;
    if (fs.existsSync(process.env.HOMEBOT_PROJECTS_FILE)) fs.unlinkSync(process.env.HOMEBOT_PROJECTS_FILE);
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (prevProjectsFile === undefined) delete process.env.HOMEBOT_PROJECTS_FILE;
    else process.env.HOMEBOT_PROJECTS_FILE = prevProjectsFile;
    if (origTemp === undefined) delete process.env.TEMP;
    else process.env.TEMP = origTemp;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('loads bundled registry with nuvu-radio, homebot, and comand', () => {
    const reg = loadProjectRegistry();
    const ids = reg.projects.map(p => p.id);
    expect(ids).toContain('nuvu-radio');
    expect(ids).toContain('homebot');
    expect(ids).toContain('comand');
  });

  test('projects_list filters by tag', async () => {
    const res = await projectsListHandler({ tag: 'music' }, ctx);
    expect(res.success).toBe(true);
    expect(res.result.projects.map((p: any) => p.id)).toEqual(['nuvu-radio']);
  });

  test('projects_register blocks paths outside home directory and persists valid local repos', async () => {
    const bad = await projectsRegisterHandler({ id: 'bad', name: 'Bad', local_path: '/etc' }, ctx);
    expect(bad.success).toBe(false);
    expect(bad.error).toMatch(/home directory/i);

    const repoDir = path.join(tmpDir, 'custom-app');
    fs.mkdirSync(repoDir, { recursive: true });
    const ok = await projectsRegisterHandler({
      id: 'custom-app',
      name: 'Custom App',
      local_path: repoDir,
      live_url: baseUrl,
      tags: ['active'],
    }, ctx);
    expect(ok.success).toBe(true);

    const reg = loadProjectRegistry();
    const found = reg.projects.find(p => p.id === 'custom-app');
    expect(found?.name).toBe('Custom App');
    expect(resolveLocalProjectPath(found!, reg.defaultSearchRoots)).toBe(repoDir);
  });

  test('real-world git repo + live HTTP server: projects_status and projects_run_workflow execute actual git/node commands', async () => {
    const repoDir = path.join(tmpDir, 'real-repo');
    fs.mkdirSync(repoDir, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@nuvu.local'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Real Repo\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: repoDir });
    // Create an uncommitted file to verify dirty-tree detection
    fs.writeFileSync(path.join(repoDir, 'dirty.txt'), 'uncommitted change\n');

    saveUserProjectOverride({
      id: 'real-repo',
      name: 'Real Repo',
      localPath: repoDir,
      liveUrl: baseUrl,
      tags: ['real-e2e'],
      workflows: {
        status: { bin: 'git', args: ['status', '--short'] },
        check: { bin: 'node', args: ['-e', 'console.log("workflow-ok:" + process.cwd())'] },
        blocked: { bin: 'bash', args: ['-c', 'echo nope'] },
      },
    });

    // 1. Real projects_status against real git repo + real HTTP server
    const st = await projectsStatusHandler({ project_id: 'real-repo', include_github: false }, ctx);
    expect(st.success).toBe(true);
    const proj = st.result.projects[0];
    expect(proj.http.ok).toBe(true);
    expect(proj.http.status).toBe(200);
    expect(proj.git.branch).toBe('main');
    expect(proj.git.dirtyCount).toBe(1);
    expect(proj.git.lastCommit).toContain('Initial commit');

    // 2. Real whitelisted workflow execution (node)
    const run = await projectsRunWorkflowHandler({ project_id: 'real-repo', workflow: 'check' }, ctx);
    expect(run.success).toBe(true);
    expect(run.result.exitCode).toBe(0);
    expect(run.result.stdout).toContain('workflow-ok:');

    // 3. Disallowed shell binary is blocked even if manually added to config
    const blocked = await projectsRunWorkflowHandler({ project_id: 'real-repo', workflow: 'blocked' }, ctx);
    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/not in the allowed/i);

    // 4. Real batch health sweep across tag
    const sweep = await projectsBatchSweepHandler({ preset: 'health_sweep', tag: 'real-e2e' }, ctx);
    expect(sweep.success).toBe(true);
    expect(sweep.result.checked).toBe(1);
    expect(sweep.result.projects[0].http.ok).toBe(true);
  });

  test('ALLOWED_BINS excludes raw shells', () => {
    expect(ALLOWED_BINS.has('bash')).toBe(false);
    expect(ALLOWED_BINS.has('sh')).toBe(false);
    expect(ALLOWED_BINS.has('cmd')).toBe(false);
    expect(ALLOWED_BINS.has('powershell')).toBe(false);
  });

  test('projects_seed_automations persists real Automation Center JSON idempotently', async () => {
    const first = await projectsSeedAutomationsHandler({ enabled: true }, ctx);
    expect(first.success).toBe(true);
    expect(first.result.added.length).toBe(BUILTIN_AUTOMATION_PRESETS.length);
    const onDisk = JSON.parse(fs.readFileSync(first.result.storePath, 'utf8'));
    expect(onDisk.length).toBe(BUILTIN_AUTOMATION_PRESETS.length);
    expect(onDisk.every((a: any) => a.trigger === 'schedule' && a.enabled === true)).toBe(true);

    const second = await projectsSeedAutomationsHandler({ enabled: true }, ctx);
    expect(second.success).toBe(true);
    expect(second.result.added.length).toBe(0);
    expect(second.result.skipped.length).toBe(BUILTIN_AUTOMATION_PRESETS.length);
  });
});
