/** @jest-environment node */
/**
 * Project Dashboard parser unit tests. All fixtures are synthetic
 * (fixtures/project-dashboard/*) — no real plan doc content is committed.
 */
import * as fs from 'fs';
import * as path from 'path';
import { parseYamlSubset, YamlError } from '../project-dashboard/yamlSubset';
import { parseProjectsYaml, parseWaitingMarkdown, normaliseRepo } from '../project-dashboard/registry';
import { parsePlanDoc, recentPlanRows, matchRowToProject, findDate, cleanPlanText } from '../project-dashboard/planParser';
import { parseRepo, parseRepoList, parseCommit, parsePulls, summariseCi, normaliseToken } from '../project-dashboard/github';
import { parsePorcelainV2, localGitStatus } from '../project-dashboard/gitStatus';
import { deriveStatus, lastActivity } from '../project-dashboard/statusRules';
import type { ProjectConfig, RepoSummary } from '../project-dashboard/types';

const fx = (n: string) => fs.readFileSync(path.join(__dirname, 'fixtures', 'project-dashboard', n), 'utf8');

describe('YAML subset parser', () => {
  it('parses mappings, lists, flow lists, quotes, block scalars and comments', () => {
    const v = parseYamlSubset([
      'a: 1 # comment',
      'b: "x: y # not a comment"',
      "c: 'it''s'",
      'd: [one, "two", three]',
      'e:',
      '  - p',
      '  - q',
      'f: |',
      '  line1',
      '  line2',
      'g: >',
      '  folded',
      '  text',
      'h: ~',
      'i: true',
      'nested:',
      '  k: v',
    ].join('\n'));
    expect(v).toEqual({
      a: '1', b: 'x: y # not a comment', c: "it's", d: ['one', 'two', 'three'], e: ['p', 'q'],
      f: 'line1\nline2', g: 'folded text', h: null, i: true, nested: { k: 'v' },
    });
  });

  it('accepts a sequence at the same indent as its key', () => {
    expect(parseYamlSubset('projects:\n- id: a\n  name: A\n- id: b\n  name: B\n')).toEqual({ projects: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] });
  });

  it.each([
    ['tabs', 'a:\n\tb: 1', /tabs/],
    ['anchors', 'a: &x 1', /anchors/],
    ['flow maps', 'a: {b: 1}', /flow mappings/],
    ['duplicate keys', 'a: 1\na: 2', /duplicate key/],
    ['bad indentation', 'a: 1\n   b: 2', /indentation/],
    ['unterminated quotes', 'a: "oops', /unterminated/],
    ['multiple documents', 'a: 1\n---\nb: 2', /multiple documents/],
  ])('rejects %s with a line number', (_n, src, re) => {
    expect(() => parseYamlSubset(src)).toThrow(YamlError);
    expect(() => parseYamlSubset(src)).toThrow(re);
  });

  it('rejects oversized input', () => {
    expect(() => parseYamlSubset('a: b\n'.repeat(10), 10)).toThrow(/larger than/);
  });
});

describe('aden-hub projects.yaml validation', () => {
  const res = parseProjectsYaml(fx('projects.yaml'));

  it('keeps valid entries with normalised fields', () => {
    expect(res.fatal).toBeUndefined();
    const wf = res.projects.find(p => p.id === 'widget-factory')!;
    expect(wf).toMatchObject({
      name: 'Widget Factory', one_line_goal: 'Build widgets: fast', status: 'active', repo: 'example/widget-factory',
      live_url: 'https://widget.example.com', local_folder: 'C:\\code\\widget-factory', last_checked: '2026-12-10',
      evidence: ['PR #12 green', 'screenshot: home.png'],
    });
    expect(wf.configErrors).toBeUndefined();
    expect(res.projects.find(p => p.id === 'gizmo-radio')).toMatchObject({ status: 'waiting_on_aden', plan_keywords: ['Gizmo', 'Radio'] });
  });

  it('reports bad entries without crashing and drops only the bad fields', () => {
    expect(res.errors.map(e => e.index)).toEqual([2, 3, 4]);
    expect(res.errors[0].errors.join()).toMatch(/id "bad entry!"/);
    expect(res.errors[1].errors).toContain('missing id');
    const sp = res.projects.find(p => p.id === 'sprocket')!;
    expect(sp.status).toBeUndefined();
    expect(sp.repo).toBeUndefined();
    expect(sp.live_url).toBeUndefined();
    expect(sp.blocker).toBe('Stripe account verification');
    expect(sp.configErrors!.join('\n')).toMatch(/status "maybe"/);
    expect(sp.configErrors!.join('\n')).toMatch(/unknown field "colour"/);
    expect(res.projects.map(p => p.id)).toEqual(['widget-factory', 'gizmo-radio', 'sprocket']);
  });

  it('flags duplicate ids and accepts a top-level list', () => {
    const r = parseProjectsYaml('- id: a\n  name: A\n- id: a\n  name: Again\n');
    expect(r.projects).toHaveLength(1);
    expect(r.errors[0].errors.join()).toMatch(/duplicate id/);
  });

  it.each([
    ['invalid YAML', 'projects:\n  - id: a\n\tname: x', /not valid YAML/],
    ['wrong shape', 'name: just a map', /must be a list/],
    ['empty file', '', /must be a list/],
  ])('returns a fatal message for %s', (_n, src, re) => {
    const r = parseProjectsYaml(src);
    expect(r.projects).toEqual([]);
    expect(r.fatal).toMatch(re);
  });

  it('normalises repo references', () => {
    expect(normaliseRepo('https://github.com/a/b.git')).toBe('a/b');
    expect(normaliseRepo('a/b')).toBe('a/b');
    expect(normaliseRepo('nope')).toBeUndefined();
  });
});

describe('WAITING_ON_ADEN.md', () => {
  it('keeps open bullets with their heading and skips done/struck/code items', () => {
    expect(parseWaitingMarkdown(fx('WAITING_ON_ADEN.md'))).toEqual([
      { text: 'Approve the station name', project: 'Gizmo Radio' },
      { text: 'Sign in to Google in HomeBot so the Current Plan can be read', project: 'General' },
      { text: 'Create the aden-hub repo', project: 'General' },
    ]);
  });
});

describe('Current Plan parser', () => {
  const rows = parsePlanDoc(fx('plan-doc.txt'));
  const find = (kind: string, re: RegExp) => rows.find(r => r.kind === kind && re.test(r.text));

  it('reads section headers with owners and skips checked items', () => {
    expect(find('NOW', /finish the settings page/)).toMatchObject({ owner: 'Commit Cat', via: 'section', sectionDate: '2026-12-10' });
    expect(find('NOW', /deploy preview/)).toBeDefined();
    expect(rows.some(r => /logo/.test(r.text))).toBe(false);
    expect(find('NEXT', /onboarding copy/)).toBeDefined();
    expect(find('NEXT', /price table/)).toMatchObject({ owner: 'Anchor Hawk' });
  });

  it('reads BLOCKED rows with their blocker', () => {
    expect(find('BLOCKED', /checkout/)).toMatchObject({ blocker: 'Stripe account verification' });
    expect(find('BLOCKED', /full render/)).toMatchObject({ blocker: 'rig proof passes' });
  });

  it('reads table rows using the header columns', () => {
    expect(find('NOW', /stream health/)).toMatchObject({ owner: 'Loop Lead', via: 'table' });
    expect(find('NOW', /stream health/)!.blocker).toBeUndefined();
    expect(find('BLOCKED', /domain transfer/)).toMatchObject({ owner: 'Aden', blocker: 'registrar lock' });
    expect(find('WAITING', /Approve the Gizmo Radio name/)).toMatchObject({ owner: 'Aden' });
  });

  it('reads inline labels and "Waiting on Aden" lists, ending at the next paragraph', () => {
    expect(find('NOW', /hands-on smoke test/)).toMatchObject({ owner: 'Aden', via: 'inline', sectionDate: '2026-12-10' });
    expect(find('NEXT', /playlist API/)).toMatchObject({ owner: 'Commit Cat' });
    expect(find('WAITING', /decide on the theme/)).toMatchObject({ owner: 'Aden' });
    expect(find('WAITING', /Publish local-only/)).toBeDefined();
    expect(rows.some(r => /plain paragraph/.test(r.text))).toBe(false);
    expect(find('WAITING', /rights call/)).toMatchObject({ sectionDate: '2026-12-02' });
    expect(find('NEXT', /rebase the Sprocket Shop/)).toBeDefined();
  });

  it('dates rows so history can be dropped', () => {
    expect(find('NEXT', /ancient task/)).toMatchObject({ sectionDate: '2026-09-01' });
    const recent = recentPlanRows(rows, new Date('2026-12-15T00:00:00Z'), 30);
    expect(recent.some(r => /ancient/.test(r.text))).toBe(false);
    expect(recent.some(r => /stream health/.test(r.text))).toBe(true);
  });

  it('never throws on junk and cleans export noise', () => {
    expect(parsePlanDoc('')).toEqual([]);
    expect(() => parsePlanDoc('|||\n\t\t\n### \n- \nNOW\n\n| NOW |')).not.toThrow();
    expect(cleanPlanText('**P0** \\#512 \\- done')).toBe('P0 #512 - done');
    expect(findDate('8 Dec 2026')).toBe('2026-12-08');
    expect(findDate('2026-10-31 NZDT')).toBe('2026-10-31');
  });

  it('matches rows to projects by name, repo and keywords', () => {
    const projects = [
      { id: 'wf', name: 'Widget Factory' },
      { id: 'gr', name: 'Gizmo Radio', plan_keywords: ['Gizmo'] },
      { id: 'ss', name: 'Sprocket Shop', repo: 'example/sprocket' },
    ];
    expect(matchRowToProject(find('NOW', /stream health/)!, projects)).toBe('gr');
    expect(matchRowToProject(find('BLOCKED', /checkout/)!, projects)).toBe('ss');
    expect(matchRowToProject({ kind: 'NOW', text: 'unrelated', via: 'section' }, projects)).toBeUndefined();
  });
});

describe('GitHub response parsers', () => {
  it('parses repos, commits and pulls defensively', () => {
    expect(parseRepoList([{ full_name: 'o/a', html_url: 'https://github.com/o/a', default_branch: 'dev', open_issues_count: 4, private: true, pushed_at: '2026-12-01T00:00:00Z' }, { nope: 1 }, null]))
      .toEqual([{ fullName: 'o/a', url: 'https://github.com/o/a', private: true, archived: false, defaultBranch: 'dev', pushedAt: '2026-12-01T00:00:00Z', openIssues: 4, openPulls: [], shallow: true }]);
    expect(parseRepoList({})).toEqual([]);
    expect(parseRepo({})).toBeUndefined();
    expect(parseCommit({ sha: 'abc', html_url: 'u', author: { login: 'kc' }, commit: { message: 'feat: x\n\nbody', committer: { date: '2026-12-14T01:00:00Z' } } }))
      .toEqual({ sha: 'abc', message: 'feat: x', date: '2026-12-14T01:00:00Z', author: 'kc', url: 'u' });
    expect(parsePulls([{ number: 5, title: 'T', html_url: 'u', draft: true, user: { login: 'x' }, head: { sha: 'h' }, updated_at: 'd' }, { title: 'no number' }]))
      .toEqual([{ number: 5, title: 'T', url: 'u', draft: true, author: 'x', updatedAt: 'd', headSha: 'h' }]);
  });

  it('summarises CI: failure > pending > success > none', () => {
    const run = (status: string, conclusion: string | null) => ({ status, conclusion });
    expect(summariseCi({ check_runs: [run('completed', 'success'), run('completed', 'skipped')] })).toEqual({ state: 'success', detail: '2 passed' });
    expect(summariseCi({ check_runs: [run('completed', 'success'), run('in_progress', null)] }).state).toBe('pending');
    expect(summariseCi({ check_runs: [run('completed', 'failure'), run('queued', null)] })).toEqual({ state: 'failure', detail: '0 passed, 1 failed, 1 running' });
    expect(summariseCi({ check_runs: [] }, { statuses: [{ state: 'error' }] }).state).toBe('failure');
    expect(summariseCi({}, {}).state).toBe('none');
  });

  it('normalises stored token values', () => {
    expect(normaliseToken('Bearer dummy-abc')).toBe('dummy-abc');
    expect(normaliseToken('token dummy-abc ')).toBe('dummy-abc');
    expect(normaliseToken('  ')).toBeUndefined();
  });
});

describe('git status --porcelain=v2 parser', () => {
  it('reads branch, upstream, ahead/behind, changes and untracked', () => {
    const out = [
      '# branch.oid 0123', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -3',
      '1 .M N... 100644 100644 100644 a b src/x.ts', '2 R. N... 100644 100644 100644 a b R100 new.ts\told.ts', 'u UU N... 1 2 3 4 a b c conflict.ts',
      '? notes.txt', '? tmp/',
    ].join('\n');
    expect(parsePorcelainV2('/r', out)).toEqual({ folder: '/r', branch: 'main', upstream: 'origin/main', ahead: 2, behind: 3, changed: 3, untracked: 2 });
    expect(parsePorcelainV2('/r', '# branch.head (detached)\n').branch).toBe('detached HEAD');
  });

  it('turns git failures into a readable error', async () => {
    const enoent = Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' });
    await expect(localGitStatus('/x', async () => { throw enoent; })).resolves.toMatchObject({ error: 'folder or git not found' });
    await expect(localGitStatus('/x', async () => { throw new Error('fatal: not a git repository'); })).resolves.toMatchObject({ error: 'not a git repository' });
    const ok = await localGitStatus('/x', async (args) => (args[0] === 'status' ? '# branch.head dev\n' : '2026-12-14T10:00:00+13:00\n'));
    expect(ok).toMatchObject({ branch: 'dev', lastCommitDate: '2026-12-14T10:00:00+13:00' });
  });
});

describe('status rules', () => {
  const now = new Date('2026-12-15T00:00:00Z');
  const base: ProjectConfig = { id: 'p', name: 'P' };
  const repo = (over: Partial<RepoSummary> = {}): RepoSummary => ({
    fullName: 'o/p', url: 'u', private: false, archived: false, defaultBranch: 'main', openIssues: 0, openPulls: [],
    lastCommit: { sha: 's', message: 'm', date: '2026-12-14T00:00:00Z' }, ci: { state: 'success' }, ...over,
  });
  const run = (over: Partial<Parameters<typeof deriveStatus>[0]>) => deriveStatus({ project: base, planRows: [], hubWaiting: 0, now, staleDays: 14, ...over });

  it('registry done/paused win', () => {
    expect(run({ project: { ...base, status: 'done' }, repo: repo({ ci: { state: 'failure' } }) }).status).toBe('done');
    expect(run({ project: { ...base, status: 'paused' } }).status).toBe('paused');
  });
  it('blocked: registry, BLOCKED row, failing CI, site down', () => {
    expect(run({ project: { ...base, status: 'blocked', blocker: 'x' } }).reasons[0]).toMatch(/registry: blocked — x/);
    expect(run({ repo: repo(), planRows: [{ kind: 'BLOCKED', text: 't', via: 'section' }] }).status).toBe('blocked');
    expect(run({ repo: repo({ ci: { state: 'failure' } }) }).reasons).toEqual(['CI failing on main']);
    expect(run({ repo: repo(), live: { url: 'u', up: false, error: 'HTTP 503' } }).reasons).toEqual(['site down (HTTP 503)']);
  });
  it('blocked outranks waiting', () => {
    expect(run({ project: { ...base, status: 'waiting_on_aden' }, repo: repo({ ci: { state: 'failure' } }) }).status).toBe('blocked');
  });
  it('waiting: registry, hub items, Aden-owned rows, draft PRs', () => {
    expect(run({ project: { ...base, status: 'waiting_on_aden' } }).status).toBe('waiting_on_aden');
    expect(run({ hubWaiting: 2 }).reasons).toEqual(['2 items in WAITING_ON_ADEN.md']);
    expect(run({ planRows: [{ kind: 'NOW', text: 't', owner: 'Aden', via: 'table' }] }).status).toBe('waiting_on_aden');
    expect(run({ repo: repo({ openPulls: [{ number: 1, title: 't', url: 'u', draft: true }] }) }).reasons).toEqual(['1 draft PR awaiting review']);
  });
  it('stale vs on track by last activity', () => {
    expect(run({ repo: repo() }).status).toBe('on_track');
    expect(run({ repo: repo({ lastCommit: { sha: 's', message: 'm', date: '2026-11-01T00:00:00Z' }, pushedAt: '2026-11-01T00:00:00Z' }) })).toEqual({ status: 'stale', reasons: ['no activity for 44 days (limit 14)'] });
    expect(run({}).reasons).toEqual(['no activity found in any source']);
    expect(run({ repo: { ...repo({ lastCommit: undefined }), error: 'not found' } }).reasons).toEqual(['no activity found — repo unreadable (not found)']);
    // Uncommitted local changes count as activity today.
    expect(run({ repo: repo({ lastCommit: undefined }), local: { folder: 'f', ahead: 0, behind: 0, changed: 1, untracked: 0 } }).status).toBe('on_track');
    expect(lastActivity({ planRows: [{ kind: 'NOW', text: 't', via: 'section', sectionDate: '2026-12-10' }], now })).toBe('2026-12-10T12:00:00.000Z');
  });
});
