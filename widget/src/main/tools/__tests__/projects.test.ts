import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ALLOWED_BINS,
  BUILTIN_AUTOMATION_PRESETS,
  loadProjectRegistry,
  projectsListHandler,
  projectsRegisterHandler,
  projectsRunWorkflowHandler,
  projectsSeedAutomationsHandler,
  resolveLocalProjectPath,
} from '../projects';

const ctx = { executionId: 'test-exec-1' };

describe('HomeBot Project Brain tools', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.homedir(), '.homebot-projects-test-'));
  const prevProjectsFile = process.env.HOMEBOT_PROJECTS_FILE;
  const origTemp = process.env.TEMP;

  beforeEach(() => {
    process.env.HOMEBOT_PROJECTS_FILE = path.join(tmpDir, 'projects.json');
    process.env.TEMP = tmpDir;
    if (fs.existsSync(process.env.HOMEBOT_PROJECTS_FILE)) fs.unlinkSync(process.env.HOMEBOT_PROJECTS_FILE);
  });

  afterAll(() => {
    if (prevProjectsFile === undefined) delete process.env.HOMEBOT_PROJECTS_FILE;
    else process.env.HOMEBOT_PROJECTS_FILE = prevProjectsFile;
    if (origTemp === undefined) delete process.env.TEMP;
    else process.env.TEMP = origTemp;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('loads bundled registry with nuvu-radio and homebot', () => {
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

  test('projects_register persists user override inside home directory and rejects outside-home paths', async () => {
    const bad = await projectsRegisterHandler({ id: 'bad', name: 'Bad', local_path: '/etc' }, ctx);
    expect(bad.success).toBe(false);
    expect(bad.error).toMatch(/home directory/i);

    const repoDir = path.join(tmpDir, 'custom-app');
    fs.mkdirSync(repoDir, { recursive: true });
    const ok = await projectsRegisterHandler({
      id: 'custom-app',
      name: 'Custom App',
      local_path: repoDir,
      live_url: 'https://example.com',
      tags: ['active'],
    }, ctx);
    expect(ok.success).toBe(true);

    const reg = loadProjectRegistry();
    const found = reg.projects.find(p => p.id === 'custom-app');
    expect(found?.name).toBe('Custom App');
    expect(resolveLocalProjectPath(found!, reg.defaultSearchRoots)).toBe(repoDir);
  });

  test('projects_run_workflow rejects unknown projects and unknown workflows', async () => {
    const missingProj = await projectsRunWorkflowHandler({ project_id: 'nope', workflow: 'test' }, ctx);
    expect(missingProj.success).toBe(false);

    const missingWf = await projectsRunWorkflowHandler({ project_id: 'nuvu-radio', workflow: 'rm-rf' }, ctx);
    expect(missingWf.success).toBe(false);
    expect(missingWf.error).toMatch(/Unknown workflow/i);
  });

  test('ALLOWED_BINS excludes raw shells', () => {
    expect(ALLOWED_BINS.has('bash')).toBe(false);
    expect(ALLOWED_BINS.has('sh')).toBe(false);
    expect(ALLOWED_BINS.has('cmd')).toBe(false);
    expect(ALLOWED_BINS.has('powershell')).toBe(false);
    expect(ALLOWED_BINS.has('git')).toBe(true);
    expect(ALLOWED_BINS.has('node')).toBe(true);
  });

  test('projects_seed_automations is idempotent and seeds all built-in presets', async () => {
    const first = await projectsSeedAutomationsHandler({ enabled: true }, ctx);
    expect(first.success).toBe(true);
    expect(first.result.added.length).toBe(BUILTIN_AUTOMATION_PRESETS.length);
    expect(first.result.skipped.length).toBe(0);

    const second = await projectsSeedAutomationsHandler({ enabled: true }, ctx);
    expect(second.success).toBe(true);
    expect(second.result.added.length).toBe(0);
    expect(second.result.skipped.length).toBe(BUILTIN_AUTOMATION_PRESETS.length);
  });
});
