import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildCrossProjectBrief,
  getNewZealandDateString,
  guardrailsForProject,
  recommendModeForProject,
  renderWaitingOnAdenMarkdown,
  resolveProjectByQuery,
  serializeProjectsYaml,
  type ProjectRecord,
} from '../../shared/project-orchestrator';
import {
  readHubProjects,
  addProjectRecord,
  dispatchProjectAction,
  getProjectOrchestratorSnapshot,
  updateProjectRecord,
} from '../project-orchestrator';
import { projectToolDefs, projectToolHandlers } from '../tools/projects';
import { detectToolCategories } from '../message-router';

describe('Multi-Project Orchestrator (shared pure logic)', () => {
  it('round-trips dashboard list syntax, repository shorthand and keyword lists', () => {
    const records = readHubProjects([
      '- id: widget', '  name: Widget', '  repo: example/widget',
      '  evidence: "PR #12"', '  plan_keywords: [Gizmo, Radio]',
    ].join('\n'));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      repo: 'https://github.com/example/widget', evidence: ['PR #12'], plan_keywords: ['Gizmo', 'Radio'],
    });
    expect(readHubProjects(serializeProjectsYaml(records))).toEqual(records);
  });

  it('resolves projects fuzzily by id, name, or keyword', () => {
    const sample: ProjectRecord[] = [
      {
        id: 'homebot',
        name: 'HomeBot (formerly Sadie)',
        one_line_goal: 'Local-first AI assistant',
        status: 'active',
        next_step: 'Ship orchestrator',
        blocker: '',
        owner: 'Aden',
        repo: 'https://github.com/adenkingi9-dev/Sadie',
        drive_doc: '',
        live_url: '',
        local_folder: '',
        last_checked: '2026-12-17',
        evidence: ['local:Sadie'],
      },
      {
        id: 'streetlight-radio',
        name: 'Nuvu Radio (Streetlight Radio)',
        one_line_goal: 'Live AI radio',
        status: 'active',
        next_step: 'Keep streaming',
        blocker: '',
        owner: 'Aden',
        repo: '',
        drive_doc: '',
        live_url: '',
        local_folder: '',
        last_checked: '2026-12-17',
        evidence: ['local:http://127.0.0.1:4320/api/health'],
      },
      {
        id: 'leila-and-flappy',
        name: 'Leila & Flappy (Kids Educational Series)',
        one_line_goal: 'Kids show',
        status: 'active',
        next_step: 'Produce S01E02',
        blocker: '',
        owner: 'Aden',
        repo: '',
        drive_doc: '',
        live_url: '',
        local_folder: '',
        last_checked: '2026-12-17',
        evidence: ['drive:02_Leila_and_Flappy'],
      },
      {
        id: 'ancient-pathways',
        name: 'Ancient Pathways (Story Videos)',
        one_line_goal: 'DO NOT TOUCH',
        status: 'waiting_on_aden',
        next_step: 'Leave untouched',
        blocker: 'Protected',
        owner: 'Aden',
        repo: '',
        drive_doc: '',
        live_url: '',
        local_folder: '',
        last_checked: '2026-12-17',
        evidence: ['protected'],
      },
    ];

    expect(resolveProjectByQuery(sample, 'sadie')?.id).toBe('homebot');
    expect(resolveProjectByQuery(sample, 'nuvu')?.id).toBe('streetlight-radio');
    expect(resolveProjectByQuery(sample, 'leila')?.id).toBe('leila-and-flappy');
    expect(resolveProjectByQuery(sample, 'ancient')?.id).toBe('ancient-pathways');
    expect(resolveProjectByQuery(sample, 'nonexistent-xyz')).toBeNull();
  });

  it('recommends appropriate HomeBot modes and surfaces RULES.md guardrails', () => {
    const base: ProjectRecord = {
      id: 'leila-and-flappy',
      name: 'Leila & Flappy',
      one_line_goal: '2D animated kids series',
      status: 'active',
      next_step: 'Make S01E02',
      blocker: '',
      owner: 'Aden',
      repo: '',
      drive_doc: '',
      live_url: '',
      local_folder: '',
      last_checked: '2026-12-17',
      evidence: [],
    };
    expect(recommendModeForProject(base)).toBe('media');
    expect(guardrailsForProject(base).some((g) => /MS-RIG-0/i.test(g))).toBe(true);

    const ancient: ProjectRecord = { ...base, id: 'ancient-pathways', name: 'Ancient Pathways' };
    expect(guardrailsForProject(ancient).some((g) => /NEVER move\/rename Drive Ancient_Pathways/i.test(g))).toBe(true);

    const codeProj: ProjectRecord = {
      ...base,
      id: 'businessflow',
      name: 'BusinessFlow',
      one_line_goal: 'SaaS CRM app',
      repo: 'https://github.com/adenkingi9-dev/BusinessFlow',
    };
    expect(recommendModeForProject(codeProj)).toBe('code');
  });

  it('formats NZ dates as YYYY-MM-DD and generates WAITING_ON_ADEN markdown', () => {
    expect(getNewZealandDateString(new Date('2026-12-17T02:00:00Z'))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const md = renderWaitingOnAdenMarkdown([
      {
        id: 'test-wait',
        name: 'Test Waiting',
        one_line_goal: 'Goal',
        status: 'waiting_on_aden',
        next_step: 'Confirm next step',
        blocker: 'Needs decision',
        owner: 'Aden',
        repo: '',
        drive_doc: '',
        live_url: '',
        local_folder: '',
        last_checked: '2026-12-17',
        evidence: ['checked'],
      },
    ]);
    expect(md).toContain('# Waiting on Aden');
    expect(md).toContain('## 1. Test Waiting (`test-wait`)');
    expect(md).toContain('Needs decision');
  });
});

describe('Multi-Project Orchestrator (main-process IO & tools)', () => {
  let tmpHub: string;
  let localProjDir: string;

  beforeEach(() => {
    tmpHub = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-projects-hub-'));
    localProjDir = tmpHub;
    fs.writeFileSync(
      path.join(tmpHub, 'RULES.md'),
      '# Rules\n\n1. **No paid APIs or spend** without Aden OK.\n2. **Never touch Ancient_Pathways.**\n',
      'utf8',
    );
    const seed: ProjectRecord[] = [
      {
        id: 'alpha-app',
        name: 'Alpha App',
        one_line_goal: 'Test local app',
        status: 'active',
        next_step: 'Ship v1',
        blocker: '',
        owner: 'Aden',
        repo: 'https://github.com/example/alpha',
        drive_doc: 'https://drive.google.com/drive/folders/123',
        live_url: '',
        local_folder: localProjDir,
        last_checked: '2026-12-16',
        evidence: ['seed'],
      },
      {
        id: 'beta-wait',
        name: 'Beta Decision',
        one_line_goal: 'Waiting item',
        status: 'waiting_on_aden',
        next_step: 'Pick launch date',
        blocker: 'Awaiting Aden',
        owner: 'Aden',
        repo: '',
        drive_doc: '',
        live_url: '',
        local_folder: '',
        last_checked: '2026-12-16',
        evidence: ['seed'],
      },
    ];
    fs.writeFileSync(path.join(tmpHub, 'projects.yaml'), serializeProjectsYaml(seed), 'utf8');
  });

  afterEach(() => {
    fs.rmSync(tmpHub, { recursive: true, force: true });
  });

  it.each(['projects: broken', 'projects:\n  - id: alpha\n    name: Alpha\n    future_field: important',
    'projects:\n  - id: alpha\n    name: One\n  - id: alpha\n    name: Two'])(
    'preserves both files when the registry cannot be fully read (%s)', raw => {
      const registry = path.join(tmpHub, 'projects.yaml');
      const waiting = path.join(tmpHub, 'WAITING_ON_ADEN.md');
      fs.writeFileSync(registry, raw);
      fs.writeFileSync(waiting, 'untouched');
      expect(() => addProjectRecord({ id: 'new', name: 'New' }, { hubDir: tmpHub })).toThrow(/projects.yaml/);
      expect(fs.readFileSync(registry, 'utf8')).toBe(raw);
      expect(fs.readFileSync(waiting, 'utf8')).toBe('untouched');
    });

  it('snapshots hub, updates a project atomically, regenerates WAITING_ON_ADEN.md, and adds a new project', async () => {
    const snap = await getProjectOrchestratorSnapshot({ hubDir: tmpHub, probeHealth: false });
    expect(snap.summary.total).toBe(2);
    expect(snap.summary.active).toBe(1);
    expect(snap.summary.waitingOnAden).toBe(1);
    expect(snap.rulesLoaded).toBe(true);
    expect(snap.sharedRules.length).toBe(2);

    const brief = buildCrossProjectBrief(snap);
    expect(brief).toContain('Alpha App');
    expect(brief).toContain('Beta Decision');

    const upd = updateProjectRecord(
      'alpha',
      { status: 'blocked', blocker: 'Waiting on API key', add_evidence: 'verified:2026-12-17' },
      { hubDir: tmpHub },
    );
    expect(upd.ok).toBe(true);
    if (upd.ok) {
      expect(upd.project.status).toBe('blocked');
      expect(upd.project.evidence).toContain('verified:2026-12-17');
      expect(upd.project.last_checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }

    const badStatus = updateProjectRecord('alpha', { status: 'invalid' as any }, { hubDir: tmpHub });
    expect(badStatus.ok).toBe(false);

    const added = addProjectRecord(
      { id: 'Gamma Tool!', name: 'Gamma Tool', status: 'waiting_on_aden', next_step: 'Test it' },
      { hubDir: tmpHub },
    );
    expect(added.ok).toBe(true);
    if (added.ok) {
      expect(added.project.id).toBe('gamma-tool');
    }

    const dup = addProjectRecord({ id: 'gamma-tool', name: 'Duplicate' }, { hubDir: tmpHub });
    expect(dup.ok).toBe(false);

    const waitingMd = fs.readFileSync(path.join(tmpHub, 'WAITING_ON_ADEN.md'), 'utf8');
    expect(waitingMd).toContain('Gamma Tool');
    expect(waitingMd).toContain('Beta Decision');

    const dispatchRes = await dispatchProjectAction('open_workspace', 'alpha', { hubDir: tmpHub });
    expect(dispatchRes.ok).toBe(true);
    expect(dispatchRes.mode).toBe('code');
  });

  it('registers all 6 project tools under category "projects" and routes project queries to them', () => {
    expect(projectToolDefs.length).toBe(6);
    for (const def of projectToolDefs) {
      expect(def.category).toBe('projects');
      expect(def.requiresConfirmation).toBe(['projects_update', 'projects_add', 'projects_dispatch'].includes(def.name));
      expect(typeof projectToolHandlers[def.name]).toBe('function');
    }

    expect(detectToolCategories('orchestrate all my projects')).toContain('projects');
    expect(detectToolCategories('what is waiting on Aden right now?')).toContain('projects');
    expect(detectToolCategories('give me a standup briefing across aden-hub')).toContain('projects');
  });
});
