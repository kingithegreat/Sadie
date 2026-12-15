/** @jest-environment jsdom */
/**
 * Project Dashboard (renderer). Synthetic snapshot; no real data, no secrets.
 */
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ProjectDashboard, formatNz, relativeDays } from '../components/ProjectDashboard';
import type { DashboardSettings, DashboardSnapshot } from '../../shared/project-dashboard-types';

const SETTINGS: DashboardSettings = {
  projects: [{ id: 'widget', name: 'Widget Factory', repo: 'example/widget' }],
  github: { owner: 'example', credentialName: 'GitHub' },
  drive: { credentialName: 'Google Drive', planDocName: 'Plan' },
  hub: { repo: 'example/aden-hub', enabled: true },
  staleDays: 14, ollamaSummaries: false, ollamaModel: 'llama3.2',
};

const SNAP: DashboardSnapshot = {
  refreshedAt: '2026-12-15T00:30:00.000Z',
  projectSource: 'in-app',
  projectSourceDetail: 'In-app settings (aden-hub not found)',
  sources: [
    { id: 'hub', ok: false, badge: 'aden-hub not found', detail: 'example/aden-hub not found. Using in-app settings.' },
    { id: 'github', ok: true, mode: 'unauthenticated', badge: 'GitHub token missing', detail: 'No token. Reading public data only (60 requests/hour); private repos are hidden.' },
    { id: 'drive', ok: false, badge: 'Google sign-in missing', detail: 'add a credential' },
  ],
  waiting: [
    { kind: 'draft_pr', projectId: 'widget', projectName: 'Widget Factory', text: 'example/widget#12 Settings page — CI success', url: 'https://github.com/example/widget/pull/12', source: 'github' },
    { kind: 'plan_blocked', text: 'Checkout blocked by Stripe verification', source: 'drive' },
  ],
  cards: [{
    id: 'widget', name: 'Widget Factory', goal: 'Build widgets', status: 'waiting_on_aden', statusReasons: ['1 draft PR awaiting review'],
    lastActivity: '2026-12-14T00:00:00Z', nextStep: 'Ship settings', blocker: undefined,
    repo: { fullName: 'example/widget', url: 'https://github.com/example/widget', private: false, archived: false, defaultBranch: 'main', headSha: 'abcdef1234567890', openIssues: 2,
      lastCommit: { sha: 'abcdef1234567890', message: 'feat: settings', date: '2026-12-14T00:00:00Z', author: 'kc' }, ci: { state: 'success', detail: '6 passed' },
      openPulls: [{ number: 12, title: 'Settings page', url: 'https://github.com/example/widget/pull/12', draft: true, ci: { state: 'success', detail: '6 passed' } }] },
    planRows: [{ kind: 'NOW', text: 'Widget Factory: finish settings', via: 'section', sectionDate: '2026-12-10' }],
    local: { folder: '/code/widget', branch: 'main', ahead: 1, behind: 0, changed: 2, untracked: 1 },
    live: { url: 'https://widget.example.com', up: true, status: 200, ms: 120 },
    links: { repo: 'https://github.com/example/widget', prs: 'https://github.com/example/widget/pulls', site: 'https://widget.example.com' },
    configErrors: ['unknown field "colour" (ignored)'],
  }],
  otherRepos: [{ fullName: 'example/side', url: 'https://github.com/example/side', private: true, archived: false, defaultBranch: 'main', openIssues: 1, openPulls: [], pushedAt: '2026-12-13T00:00:00Z', shallow: true }],
  registryErrors: [{ index: 2, id: 'bad', errors: ['missing name'] }],
};

function setup(over: Record<string, jest.Mock> = {}) {
  const api = {
    projectDashboardGet: jest.fn().mockResolvedValue({ success: true, settings: SETTINGS, snapshot: SNAP }),
    projectDashboardRefresh: jest.fn().mockResolvedValue({ success: true, snapshot: { ...SNAP, refreshedAt: '2026-12-15T02:00:00.000Z' } }),
    projectDashboardSaveSettings: jest.fn().mockImplementation(async (s: DashboardSettings) => ({ success: true, settings: s })),
    openExternalUrl: jest.fn(),
    ...over,
  };
  (window as any).electron = api;
  return api;
}

describe('ProjectDashboard', () => {
  it('opens instantly from the cache with NZ time, badges, waiting list and cards', async () => {
    setup();
    await act(async () => { render(<ProjectDashboard />); });
    expect(screen.getByText(/Last refreshed 15 Dec 2026, 1:30 pm NZDT · cached/)).toBeInTheDocument();
    expect(screen.getByTestId('pd-project-source')).toHaveTextContent('Projects: in-app settings');
    expect(screen.getByText(/GitHub token missing/)).toBeInTheDocument();
    expect(screen.getByText(/Google sign-in missing/)).toBeInTheDocument();
    expect(screen.getByText(/aden-hub not found/)).toBeInTheDocument();
    const waiting = screen.getByRole('region', { name: 'Waiting on you' });
    expect(within(waiting).getByText(/example\/widget#12 Settings page/)).toBeInTheDocument();
    expect(within(waiting).getByText('Plan: blocked')).toBeInTheDocument();
    const card = screen.getByTestId('pd-card-widget');
    expect(within(card).getByText('Waiting on Aden')).toHaveAttribute('title', expect.stringMatching(/1 draft PR awaiting review[\s\S]*Rule: Waiting on Aden =/));
    expect(within(card).getByText('main · 2 changed · 1 untracked · ↑1 ↓0')).toBeInTheDocument();
    expect(within(card).getByText(/1 registry problem/)).toBeInTheDocument();
    expect(screen.getByText(/entry 3 \(bad\)/)).toBeInTheDocument();
  });

  it('every button, input and field label has a hover tooltip', async () => {
    setup();
    await act(async () => { render(<ProjectDashboard />); });
    fireEvent.click(screen.getByRole('button', { name: /Settings/ }));
    const untitled = [...document.querySelectorAll('button, input, dt, th, .pd-badge, .pd-pill')].filter(el => !el.getAttribute('title') && !el.closest('[title]'));
    expect(untitled.map(el => el.outerHTML.slice(0, 80))).toEqual([]);
    for (const b of screen.getAllByRole('button')) {
      if (b.getAttribute('aria-label') === 'Dismiss error') continue;
      expect(b).toHaveAttribute('title');
    }
  });

  it('Refresh calls the main process and shows the new time', async () => {
    const api = setup();
    await act(async () => { render(<ProjectDashboard />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Refresh/ })); });
    expect(api.projectDashboardRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Last refreshed 15 Dec 2026, 3:00 pm NZDT$/)).toBeInTheDocument();
  });

  it('shows a refresh error without losing the cached view', async () => {
    setup({ projectDashboardRefresh: jest.fn().mockResolvedValue({ success: false, error: 'boom' }) });
    await act(async () => { render(<ProjectDashboard />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Refresh/ })); });
    expect(screen.getByRole('alert')).toHaveTextContent('boom');
    expect(screen.getByTestId('pd-card-widget')).toBeInTheDocument();
  });

  it('settings: add, edit and remove projects, then save', async () => {
    const api = setup();
    await act(async () => { render(<ProjectDashboard />); });
    fireEvent.click(screen.getByRole('button', { name: /Settings/ }));
    fireEvent.click(screen.getByRole('button', { name: '+ Add project' }));
    fireEvent.change(screen.getByLabelText('Name for project 2'), { target: { value: 'Gizmo Radio' } });
    fireEvent.change(screen.getByLabelText('GitHub repo for project 2'), { target: { value: 'example/gizmo' } });
    fireEvent.change(screen.getByLabelText('Plan keywords for project 2'), { target: { value: 'Gizmo, Radio' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save settings' })); });
    const saved = api.projectDashboardSaveSettings.mock.calls[0][0] as DashboardSettings;
    expect(saved.projects).toEqual([{ id: '', name: 'Gizmo Radio', repo: 'example/gizmo', plan_keywords: ['Gizmo', 'Radio'] }]);
    expect(screen.queryByRole('region', { name: 'Project Dashboard settings' })).not.toBeInTheDocument();
  });

  it('opens links externally', async () => {
    const api = setup();
    await act(async () => { render(<ProjectDashboard />); });
    fireEvent.click(within(screen.getByTestId('pd-card-widget')).getByRole('button', { name: 'Repo' }));
    expect(api.openExternalUrl).toHaveBeenCalledWith('https://github.com/example/widget');
    expect(within(screen.getByTestId('pd-card-widget')).getByRole('button', { name: 'Doc' })).toBeDisabled();
  });

  it('first run: no cache yet', async () => {
    setup({ projectDashboardGet: jest.fn().mockResolvedValue({ success: true, settings: SETTINGS, snapshot: null }) });
    await act(async () => { render(<ProjectDashboard />); });
    expect(screen.getByText('Never refreshed — press Refresh')).toBeInTheDocument();
  });

  it('formats NZ time and relative days', () => {
    expect(formatNz('2026-07-01T00:00:00Z')).toBe('1 Jul 2026, 12:00 pm NZST');
    expect(formatNz(undefined)).toBe('—');
    expect(relativeDays('2026-12-10T00:00:00Z', Date.parse('2026-12-15T00:00:00Z'))).toBe('5 days ago');
    expect(relativeDays(undefined)).toBe('no activity found');
  });
});
