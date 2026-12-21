import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ALLOWED_PROJECT_STATUSES,
  type OrchestratedProject,
  type ProjectOrchestratorAction,
  type ProjectOrchestratorSnapshot,
  type ProjectStatus,
} from '../../shared/project-orchestrator';
import { isAppMode, type AppMode } from '../../shared/modes';

interface ProjectOrchestratorCardProps {
  onModeChange: (mode: AppMode) => void;
}

const STATUS_LABELS: Record<ProjectStatus, string> = {
  active: 'Active',
  waiting_on_aden: 'Waiting on Aden',
  blocked: 'Blocked',
  paused: 'Paused',
  done: 'Done',
};

const STATUS_COLORS: Record<ProjectStatus, { bg: string; fg: string; border: string }> = {
  active: { bg: 'rgba(16, 185, 129, 0.16)', fg: '#6ee7b7', border: 'rgba(16, 185, 129, 0.35)' },
  waiting_on_aden: { bg: 'rgba(245, 158, 11, 0.16)', fg: '#fcd34d', border: 'rgba(245, 158, 11, 0.35)' },
  blocked: { bg: 'rgba(239, 68, 68, 0.16)', fg: '#fca5a5', border: 'rgba(239, 68, 68, 0.35)' },
  paused: { bg: 'rgba(148, 163, 184, 0.14)', fg: '#cbd5e1', border: 'rgba(148, 163, 184, 0.3)' },
  done: { bg: 'rgba(59, 130, 246, 0.16)', fg: '#93c5fd', border: 'rgba(59, 130, 246, 0.35)' },
};

const MODE_LABELS: Record<string, string> = {
  media: 'Media Studio',
  code: 'Code IDE',
  quiz: 'Quiz',
  chat: 'Chat',
  automation: 'Automations',
};

const ProjectOrchestratorCard: React.FC<ProjectOrchestratorCardProps> = ({ onModeChange }) => {
  const [snapshot, setSnapshot] = useState<ProjectOrchestratorSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | ProjectStatus>('all');
  const [search, setSearch] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [briefing, setBriefing] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingNextStepId, setEditingNextStepId] = useState<string | null>(null);
  const [editingNextStepValue, setEditingNextStepValue] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Add project form fields
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [newGoal, setNewGoal] = useState('');
  const [newStatus, setNewStatus] = useState<ProjectStatus>('active');
  const [newNextStep, setNewNextStep] = useState('');
  const [newLocalFolder, setNewLocalFolder] = useState('');
  const [newDriveDoc, setNewDriveDoc] = useState('');

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 4500);
  }, []);

  const loadSnapshot = useCallback(async (probeHealth = true) => {
    const api = (window as any).electron;
    if (!api?.projectsSnapshot) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api.projectsSnapshot({ probeHealth });
      if (res?.ok && res.snapshot) {
        setSnapshot(res.snapshot);
      } else {
        setError(res?.error || 'Could not load aden-hub/projects.yaml');
      }
    } catch (err: any) {
      setError(err?.message || 'Could not load project hub');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSnapshot(true);
  }, [loadSnapshot]);

  const filteredProjects = useMemo(() => {
    if (!snapshot) return [];
    const q = search.trim().toLowerCase();
    return snapshot.projects.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.one_line_goal.toLowerCase().includes(q) ||
        p.next_step.toLowerCase().includes(q) ||
        p.blocker.toLowerCase().includes(q)
      );
    });
  }, [snapshot, statusFilter, search]);

  const handleStatusChange = async (project: OrchestratedProject, nextStatus: ProjectStatus) => {
    const api = (window as any).electron;
    if (!api?.projectsUpdate) return;
    setBusyId(project.id);
    try {
      const res = await api.projectsUpdate({ query: project.id, patch: { status: nextStatus } });
      if (res?.ok) {
        showToast(`${project.name} → ${STATUS_LABELS[nextStatus]} (WAITING_ON_ADEN.md synced)`);
        await loadSnapshot(true);
      } else {
        showToast(`Update failed: ${res?.error || 'unknown error'}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveNextStep = async (project: OrchestratedProject) => {
    const api = (window as any).electron;
    if (!api?.projectsUpdate) return;
    setBusyId(project.id);
    try {
      const res = await api.projectsUpdate({
        query: project.id,
        patch: { next_step: editingNextStepValue.trim() },
      });
      if (res?.ok) {
        setEditingNextStepId(null);
        showToast(`Saved next step for ${project.name}`);
        await loadSnapshot(true);
      } else {
        showToast(`Save failed: ${res?.error || 'unknown error'}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDispatch = async (action: ProjectOrchestratorAction, project?: OrchestratedProject) => {
    const api = (window as any).electron;
    if (!api?.projectsDispatch) return;
    setBusyId(project?.id || action);
    try {
      const res = await api.projectsDispatch({ action, project: project?.id });
      if (res?.ok) {
        if (action === 'open_workspace' && res.mode && isAppMode(res.mode)) {
          onModeChange(res.mode);
          return;
        }
        showToast(res.message || `Completed ${action}`);
        if (action === 'start_radio' || action === 'validate_hub') {
          await loadSnapshot(true);
        }
      } else {
        showToast(res?.error || res?.message || `Action ${action} failed`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleGenerateBriefing = async () => {
    const api = (window as any).electron;
    if (!api?.projectsBriefing) return;
    setBusyId('briefing');
    try {
      const res = await api.projectsBriefing();
      if (res?.ok && res.briefing) {
        setBriefing(res.briefing);
        if (res.snapshot) setSnapshot(res.snapshot);
      } else {
        showToast(res?.error || 'Could not generate briefing');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyBriefing = async () => {
    if (!briefing) return;
    const api = (window as any).electron;
    if (api?.writeClipboard) {
      await api.writeClipboard(briefing);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(briefing);
    }
    showToast('Executive briefing copied to clipboard');
  };

  const handleAddProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const api = (window as any).electron;
    if (!api?.projectsAdd || !newId.trim() || !newName.trim()) return;
    setBusyId('add-project');
    try {
      const res = await api.projectsAdd({
        id: newId.trim(),
        name: newName.trim(),
        one_line_goal: newGoal.trim() || undefined,
        status: newStatus,
        next_step: newNextStep.trim() || undefined,
        local_folder: newLocalFolder.trim() || undefined,
        drive_doc: newDriveDoc.trim() || undefined,
      });
      if (res?.ok) {
        setNewId('');
        setNewName('');
        setNewGoal('');
        setNewNextStep('');
        setNewLocalFolder('');
        setNewDriveDoc('');
        setShowAddForm(false);
        showToast(`Added ${res.project?.name || newName} to aden-hub/projects.yaml`);
        await loadSnapshot(true);
      } else {
        showToast(`Add failed: ${res?.error || 'unknown error'}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  if (!((window as any).electron?.projectsSnapshot)) {
    return null;
  }

  return (
    <section
      data-testid="project-orchestrator-hub"
      style={{
        marginTop: '14px',
        padding: '14px 16px',
        borderRadius: '12px',
        background: 'rgba(15, 23, 42, 0.72)',
        border: '1px solid rgba(148, 163, 184, 0.2)',
        color: '#e2e8f0',
      }}
    >
      {/* Header Row */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          marginBottom: '10px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '15px', fontWeight: 700, color: '#f8fafc' }}>
              🧭 Project Orchestrator Hub
            </span>
            {snapshot && (
              <span
                style={{
                  fontSize: '11px',
                  padding: '2px 7px',
                  borderRadius: '999px',
                  background: 'rgba(56, 189, 248, 0.14)',
                  color: '#7dd3fc',
                  border: '1px solid rgba(56, 189, 248, 0.3)',
                }}
              >
                NZ {snapshot.generatedAtNz} · {snapshot.summary.total} projects
              </span>
            )}
          </div>
          <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '2px' }}>
            Synced live with <code>aden-hub/projects.yaml</code> · local folders, Git repos, Google Drive &amp; live services
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
          <button
            type="button"
            onClick={() => loadSnapshot(true)}
            disabled={loading}
            style={btnStyle('ghost')}
          >
            {loading ? 'Scanning…' : '↻ Refresh'}
          </button>
          <button
            type="button"
            onClick={handleGenerateBriefing}
            disabled={busyId === 'briefing'}
            style={btnStyle('accent')}
          >
            📋 Briefing
          </button>
          <button
            type="button"
            onClick={() => handleDispatch('validate_hub')}
            disabled={busyId === 'validate_hub'}
            style={btnStyle('ghost')}
          >
            ✓ Validate Hub
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            style={btnStyle('ghost')}
          >
            {showAddForm ? '× Close' : '+ Add Project'}
          </button>
        </div>
      </div>

      {/* Telemetry Strip */}
      {snapshot && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '10px', fontSize: '12px' }}>
          <span style={statChip('#6ee7b7')}>Active: {snapshot.summary.active}</span>
          <span style={statChip('#fcd34d')}>Waiting on Aden: {snapshot.summary.waitingOnAden}</span>
          <span style={statChip('#fca5a5')}>Blocked: {snapshot.summary.blocked}</span>
          <span style={statChip('#cbd5e1')}>Paused: {snapshot.summary.paused}</span>
          <span style={statChip('#7dd3fc')}>Local Folders: {snapshot.summary.localFoldersFound}</span>
          <span style={statChip('#c4b5fd')}>Dirty Repos: {snapshot.summary.dirtyRepos}</span>
          <span style={statChip(snapshot.summary.liveServicesUp > 0 ? '#4ade80' : '#94a3b8')}>
            Live Services: {snapshot.summary.liveServicesUp}
          </span>
        </div>
      )}

      {toast && (
        <div
          role="status"
          style={{
            marginBottom: '10px',
            padding: '8px 10px',
            borderRadius: '8px',
            background: 'rgba(14, 165, 233, 0.16)',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            color: '#e0f2fe',
            fontSize: '12px',
          }}
        >
          {toast}
        </div>
      )}

      {error && (
        <div
          role="alert"
          style={{
            marginBottom: '10px',
            padding: '8px 10px',
            borderRadius: '8px',
            background: 'rgba(239, 68, 68, 0.16)',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            color: '#fecaca',
            fontSize: '12px',
          }}
        >
          {error}
        </div>
      )}

      {/* Executive Briefing Box */}
      {briefing && (
        <div
          style={{
            marginBottom: '12px',
            padding: '10px 12px',
            borderRadius: '10px',
            background: 'rgba(2, 6, 23, 0.85)',
            border: '1px solid rgba(56, 189, 248, 0.3)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <strong style={{ fontSize: '12px', color: '#7dd3fc' }}>Cross-Project Standup Briefing</strong>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button type="button" onClick={handleCopyBriefing} style={btnStyle('ghost')}>
                Copy
              </button>
              <button type="button" onClick={() => setBriefing(null)} style={btnStyle('ghost')}>
                Hide
              </button>
            </div>
          </div>
          <pre
            style={{
              margin: 0,
              whiteSpace: 'pre-wrap',
              fontSize: '11.5px',
              lineHeight: 1.45,
              maxHeight: '220px',
              overflowY: 'auto',
              color: '#cbd5e1',
            }}
          >
            {briefing}
          </pre>
        </div>
      )}

      {/* Add Project Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddProject}
          style={{
            marginBottom: '12px',
            padding: '10px 12px',
            borderRadius: '10px',
            background: 'rgba(30, 41, 59, 0.72)',
            border: '1px solid rgba(148, 163, 184, 0.25)',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
            gap: '8px',
          }}
        >
          <input
            placeholder="Slug ID (e.g. my-app)"
            value={newId}
            onChange={(e) => setNewId(e.target.value)}
            required
            style={inputStyle}
          />
          <input
            placeholder="Project Name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            required
            style={inputStyle}
          />
          <select
            value={newStatus}
            onChange={(e) => setNewStatus(e.target.value as ProjectStatus)}
            style={inputStyle}
          >
            {ALLOWED_PROJECT_STATUSES.map((st) => (
              <option key={st} value={st}>
                {STATUS_LABELS[st]}
              </option>
            ))}
          </select>
          <input
            placeholder="One-line goal"
            value={newGoal}
            onChange={(e) => setNewGoal(e.target.value)}
            style={inputStyle}
          />
          <input
            placeholder="Next concrete step"
            value={newNextStep}
            onChange={(e) => setNewNextStep(e.target.value)}
            style={inputStyle}
          />
          <input
            placeholder="Local folder path (optional)"
            value={newLocalFolder}
            onChange={(e) => setNewLocalFolder(e.target.value)}
            style={inputStyle}
          />
          <input
            placeholder="Google Drive URL (optional)"
            value={newDriveDoc}
            onChange={(e) => setNewDriveDoc(e.target.value)}
            style={inputStyle}
          />
          <button type="submit" disabled={busyId === 'add-project'} style={btnStyle('accent')}>
            Save Project
          </button>
        </form>
      )}

      {/* Search & Status Filter Pills */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginBottom: '10px' }}>
        <input
          type="search"
          placeholder="Filter projects, blockers, next steps…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ ...inputStyle, minWidth: '210px', flex: '1 1 210px' }}
        />
        {(['all', ...ALLOWED_PROJECT_STATUSES] as const).map((st) => {
          const active = statusFilter === st;
          return (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              style={{
                padding: '4px 9px',
                borderRadius: '999px',
                fontSize: '11.5px',
                cursor: 'pointer',
                border: active ? '1px solid #38bdf8' : '1px solid rgba(148, 163, 184, 0.25)',
                background: active ? 'rgba(56, 189, 248, 0.2)' : 'rgba(15, 23, 42, 0.5)',
                color: active ? '#e0f2fe' : '#cbd5e1',
              }}
            >
              {st === 'all' ? 'All' : STATUS_LABELS[st]}
            </button>
          );
        })}
      </div>

      {/* Project Cards */}
      {loading && !snapshot ? (
        <div style={{ fontSize: '12px', color: '#94a3b8', padding: '12px 0' }}>
          Scanning aden-hub, local Git repos, and live services…
        </div>
      ) : filteredProjects.length === 0 ? (
        <div style={{ fontSize: '12px', color: '#94a3b8', padding: '12px 0' }}>
          No projects match the current filter.
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
            gap: '10px',
            maxHeight: '420px',
            overflowY: 'auto',
            paddingRight: '4px',
          }}
        >
          {filteredProjects.map((project) => {
            const stStyle = STATUS_COLORS[project.status];
            const isEditing = editingNextStepId === project.id;
            const isBusy = busyId === project.id;
            const hasDrive = /^https?:\/\//i.test(project.drive_doc);
            const hasRepo = /^https?:\/\//i.test(project.repo);
            const hasLive = /^https?:\/\//i.test(project.live_url);

            return (
              <div
                key={project.id}
                style={{
                  padding: '10px 12px',
                  borderRadius: '10px',
                  background: 'rgba(30, 41, 59, 0.58)',
                  border: '1px solid rgba(148, 163, 184, 0.18)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '7px',
                }}
              >
                {/* Title + Status Selector */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '13px', fontWeight: 700, color: '#f8fafc', lineHeight: 1.25 }}>
                      {project.name}
                    </div>
                    <div style={{ fontSize: '11px', color: '#94a3b8' }}>
                      <code>{project.id}</code> · checked {project.last_checked}
                    </div>
                  </div>
                  <select
                    aria-label={`Status for ${project.name}`}
                    value={project.status}
                    disabled={isBusy}
                    onChange={(e) => handleStatusChange(project, e.target.value as ProjectStatus)}
                    style={{
                      fontSize: '11px',
                      fontWeight: 600,
                      padding: '3px 6px',
                      borderRadius: '6px',
                      background: stStyle.bg,
                      color: stStyle.fg,
                      border: `1px solid ${stStyle.border}`,
                      cursor: 'pointer',
                    }}
                  >
                    {ALLOWED_PROJECT_STATUSES.map((st) => (
                      <option key={st} value={st} style={{ background: '#0f172a', color: '#e2e8f0' }}>
                        {STATUS_LABELS[st]}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Goal */}
                <div style={{ fontSize: '11.5px', color: '#cbd5e1', lineHeight: 1.35 }}>
                  {project.one_line_goal}
                </div>

                {/* Live Telemetry Badges */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', fontSize: '10.5px' }}>
                  {project.localExists && (
                    <span style={miniChip('rgba(16, 185, 129, 0.14)', '#6ee7b7')}>📁 Local</span>
                  )}
                  {project.git.isRepo && (
                    <span
                      style={miniChip(
                        (project.git.dirtyCount ?? 0) > 0
                          ? 'rgba(245, 158, 11, 0.16)'
                          : 'rgba(56, 189, 248, 0.14)',
                        (project.git.dirtyCount ?? 0) > 0 ? '#fcd34d' : '#7dd3fc',
                      )}
                    >
                      ⎇ {project.git.branch || 'git'}
                      {(project.git.dirtyCount ?? 0) > 0 ? ` · ${project.git.dirtyCount} dirty` : ' · clean'}
                    </span>
                  )}
                  {project.service && (
                    <span
                      style={miniChip(
                        project.service.reachable ? 'rgba(34, 197, 94, 0.2)' : 'rgba(239, 68, 68, 0.16)',
                        project.service.reachable ? '#4ade80' : '#fca5a5',
                      )}
                    >
                      {project.service.reachable ? '● LIVE' : '○ Offline'}
                    </span>
                  )}
                  {project.guardrails.slice(0, 1).map((_g, i) => (
                    <span
                      key={i}
                      title={project.guardrails.join(' | ')}
                      style={miniChip('rgba(244, 63, 94, 0.16)', '#fda4af')}
                    >
                      🛡 Guardrail
                    </span>
                  ))}
                </div>

                {/* Blocker */}
                {project.blocker && (
                  <div
                    style={{
                      fontSize: '11px',
                      padding: '5px 7px',
                      borderRadius: '6px',
                      background: 'rgba(245, 158, 11, 0.12)',
                      border: '1px solid rgba(245, 158, 11, 0.25)',
                      color: '#fde68a',
                    }}
                  >
                    <strong>Blocker:</strong> {project.blocker}
                  </div>
                )}

                {/* Next Step (inline editable) */}
                <div style={{ fontSize: '11.5px', color: '#e2e8f0' }}>
                  {isEditing ? (
                    <div style={{ display: 'flex', gap: '4px' }}>
                      <input
                        value={editingNextStepValue}
                        onChange={(e) => setEditingNextStepValue(e.target.value)}
                        style={{ ...inputStyle, flex: 1, fontSize: '11.5px', padding: '4px 6px' }}
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveNextStep(project)}
                        disabled={isBusy}
                        style={btnStyle('accent')}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingNextStepId(null)}
                        style={btnStyle('ghost')}
                      >
                        ×
                      </button>
                    </div>
                  ) : (
                    <div
                      onClick={() => {
                        setEditingNextStepId(project.id);
                        setEditingNextStepValue(project.next_step);
                      }}
                      title="Click to edit next step"
                      style={{ cursor: 'pointer', lineHeight: 1.35 }}
                    >
                      <span style={{ color: '#94a3b8' }}>Next:</span> {project.next_step}{' '}
                      <span style={{ color: '#64748b', fontSize: '10px' }}>✎</span>
                    </div>
                  )}
                </div>

                {/* Action Row */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: 'auto', paddingTop: '4px' }}>
                  <button
                    type="button"
                    onClick={() => handleDispatch('open_workspace', project)}
                    disabled={isBusy}
                    style={actionBtnStyle(true)}
                  >
                    ▶ {MODE_LABELS[project.recommendedMode] || 'Workspace'}
                  </button>
                  {(project.id === 'nuvu-radio' || project.id.includes('radio')) && (
                    <button
                      type="button"
                      onClick={() => handleDispatch('start_radio', project)}
                      disabled={isBusy}
                      style={actionBtnStyle(false)}
                    >
                      📻 {project.service?.reachable ? 'Radio Live' : 'Start Radio'}
                    </button>
                  )}
                  {project.localExists && (
                    <button
                      type="button"
                      onClick={() => handleDispatch('open_folder', project)}
                      disabled={isBusy}
                      style={actionBtnStyle(false)}
                    >
                      📁 Folder
                    </button>
                  )}
                  {hasDrive && (
                    <button
                      type="button"
                      onClick={() => handleDispatch('open_drive', project)}
                      disabled={isBusy}
                      style={actionBtnStyle(false)}
                    >
                      ☁ Drive
                    </button>
                  )}
                  {hasRepo && (
                    <button
                      type="button"
                      onClick={() => handleDispatch('open_repo', project)}
                      disabled={isBusy}
                      style={actionBtnStyle(false)}
                    >
                      GitHub
                    </button>
                  )}
                  {hasLive && (
                    <button
                      type="button"
                      onClick={() => handleDispatch('open_live', project)}
                      disabled={isBusy}
                      style={actionBtnStyle(false)}
                    >
                      🌐 Live
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};

function btnStyle(variant: 'accent' | 'ghost'): React.CSSProperties {
  return {
    padding: '5px 10px',
    borderRadius: '7px',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
    border: variant === 'accent' ? '1px solid rgba(56, 189, 248, 0.5)' : '1px solid rgba(148, 163, 184, 0.28)',
    background: variant === 'accent' ? 'rgba(14, 165, 233, 0.24)' : 'rgba(15, 23, 42, 0.6)',
    color: variant === 'accent' ? '#e0f2fe' : '#cbd5e1',
  };
}

function actionBtnStyle(primary: boolean): React.CSSProperties {
  return {
    padding: '3px 8px',
    borderRadius: '6px',
    fontSize: '11px',
    fontWeight: 600,
    cursor: 'pointer',
    border: primary ? '1px solid rgba(56, 189, 248, 0.45)' : '1px solid rgba(148, 163, 184, 0.25)',
    background: primary ? 'rgba(14, 165, 233, 0.2)' : 'rgba(15, 23, 42, 0.5)',
    color: primary ? '#bae6fd' : '#cbd5e1',
  };
}

function statChip(color: string): React.CSSProperties {
  return {
    padding: '2px 8px',
    borderRadius: '6px',
    background: 'rgba(15, 23, 42, 0.65)',
    border: '1px solid rgba(148, 163, 184, 0.16)',
    color,
    fontWeight: 600,
  };
}

function miniChip(bg: string, fg: string): React.CSSProperties {
  return {
    padding: '2px 6px',
    borderRadius: '5px',
    background: bg,
    color: fg,
    fontWeight: 600,
  };
}

const inputStyle: React.CSSProperties = {
  padding: '6px 9px',
  borderRadius: '7px',
  border: '1px solid rgba(148, 163, 184, 0.28)',
  background: 'rgba(2, 6, 23, 0.65)',
  color: '#f8fafc',
  fontSize: '12px',
};

export default ProjectOrchestratorCard;
