/** @jest-environment node */
/**
 * OPTIONAL live, read-only GitHub refresh. Skipped unless
 * DASHBOARD_LIVE_GITHUB_TOKEN is set in the environment (never in a file):
 *
 *   DASHBOARD_LIVE_GITHUB_TOKEN="$(gh auth token)" npx jest --config=jest.config.ts \
 *     --runInBand --testPathPattern=project-dashboard.github-live
 *
 * Only GET requests to api.github.com are made. The test prints counts and
 * repo names only and asserts the token never appears in the snapshot.
 */
import { refreshDashboard } from '../project-dashboard/refresh';
import { defaultSettings } from '../project-dashboard/settings';
import { defaultHttp, type HttpGet } from '../project-dashboard/http';

const token = process.env.DASHBOARD_LIVE_GITHUB_TOKEN;
const maybe = token ? describe : describe.skip;

maybe('Project Dashboard — live read-only GitHub refresh', () => {
  jest.setTimeout(180_000);
  it('reads kingithegreat repos and aden-hub without leaking the token', async () => {
    const methods = new Set<string>();
    const hosts = new Set<string>();
    const http: HttpGet = async (url, init) => {
      methods.add(init?.method ?? 'GET');
      hosts.add(new URL(url).host);
      return defaultHttp(url, init);
    };
    const settings = { ...defaultSettings(), projects: defaultSettings().projects.map(p => ({ ...p, live_url: undefined })) };
    const { snapshot } = await refreshDashboard({ settings, http, githubTokenOverride: token, git: async () => { throw new Error('no local folders'); } });
    const ser = JSON.stringify(snapshot);
    expect(ser).not.toContain(token!);
    expect([...methods]).toEqual(['GET']);
    expect([...hosts]).toEqual(['api.github.com']);
    const gh = snapshot.sources.find(s => s.id === 'github')!;
    const hub = snapshot.sources.find(s => s.id === 'hub');
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({
      projectSource: snapshot.projectSource,
      projectSourceDetail: snapshot.projectSourceDetail,
      hub: hub && { ok: hub.ok, badge: hub.badge },
      github: { ok: gh.ok, mode: gh.mode, badge: gh.badge, detail: gh.detail },
      cards: snapshot.cards.map(c => ({ id: c.id, status: c.status, reasons: c.statusReasons, head: c.repo?.headSha?.slice(0, 7), ci: c.repo?.ci?.state, prs: c.repo?.openPulls.map(p => `#${p.number}${p.draft ? 'd' : ''}:${p.ci?.state ?? '?'}`), issues: c.repo?.openIssues })),
      waiting: snapshot.waiting.map(w => `${w.kind}: ${w.text.slice(0, 80)}`),
      otherRepos: snapshot.otherRepos.length,
      privateVisible: snapshot.otherRepos.filter(r => r.private).length,
    }, null, 2));
    expect(gh.mode).toBe('authenticated');
    expect(snapshot.cards.find(c => c.id === 'sadie')?.repo?.headSha).toMatch(/^[0-9a-f]{40}$/);
  });
});
