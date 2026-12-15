import React, { useCallback, useEffect, useState } from 'react';

interface ProjectStatusItem {
  id: string;
  name: string;
  description?: string;
  repo: string | null;
  liveUrl: string | null;
  adminUrl: string | null;
  tags?: string[];
  localPath: string | null;
  clonedLocally?: boolean;
  workflows: string[];
  http?: { ok: boolean; status: number | null; latencyMs: number; error?: string } | null;
  git?: { branch: string; dirtyCount: number; lastCommit: string } | null;
  github?: { openPrs: number; lastCi: string | null } | null;
}

interface NuvuStatus {
  liveUrl: string;
  adminUrl: string;
  online: boolean;
  error: string | null;
  mode: string | null;
  currentTrack: { title: string; artist: string | null; genre: string | null; explicit: boolean } | null;
  upNextCount: number;
  localRepoPath: string | null;
  auditorReady: { localRepoFound: boolean; ffmpeg: boolean; fpcalc: boolean; supabaseServiceKeyInEnv: boolean };
}

export const ProjectsHubPanel: React.FC<{ onAutomationsSeeded?: () => void }> = ({ onAutomationsSeeded }) => {
  const [projects, setProjects] = useState<ProjectStatusItem[]>([]);
  const [nuvu, setNuvu] = useState<NuvuStatus | null>(null);
  const [tag, setTag] = useState<string>('active');
  const [loading, setLoading] = useState(false);
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [output, setOutput] = useState<{ title: string; ok: boolean; text: string } | null>(null);
  const [seedMsg, setSeedMsg] = useState<string | null>(null);

  const api = (window as any).electron;

  const refresh = useCallback(async (withHealth = true) => {
    if (!api?.listProjects) return;
    setLoading(true);
    try {
      const [listRes, nuvuRes] = await Promise.all([
        withHealth && api.getProjectsStatus
          ? api.getProjectsStatus({ tag: tag === 'all' ? undefined : tag, include_github: true })
          : api.listProjects({ tag: tag === 'all' ? undefined : tag }),
        api.getNuvuStatus ? api.getNuvuStatus() : Promise.resolve(null),
      ]);
      if (listRes?.success && Array.isArray(listRes.result?.projects)) {
        setProjects(listRes.result.projects);
      }
      if (nuvuRes?.success && nuvuRes.result) {
        setNuvu(nuvuRes.result);
      }
    } finally {
      setLoading(false);
    }
  }, [api, tag]);

  useEffect(() => { void refresh(true); }, [refresh]);

  async function runWorkflow(projectId: string, workflow: string) {
    if (!api?.runProjectWorkflow) return;
    const key = `${projectId}:${workflow}`;
    setRunningKey(key);
    setOutput(null);
    try {
      const res = await api.runProjectWorkflow({ project_id: projectId, workflow });
      const text = [res?.result?.stdout, res?.result?.stderr, res?.error].filter(Boolean).join('\n') || (res?.success ? 'Done.' : 'Failed.');
      setOutput({ title: `${projectId} → ${workflow}`, ok: Boolean(res?.success), text });
      void refresh(true);
    } finally {
      setRunningKey(null);
    }
  }

  async function installPresets() {
    if (!api?.seedProjectAutomations) return;
    setSeedMsg(null);
    const res = await api.seedProjectAutomations({ enabled: true });
    if (res?.success) {
      const added = res.result?.added?.length ?? 0;
      const skipped = res.result?.skipped?.length ?? 0;
      setSeedMsg(added > 0 ? `Installed ${added} scheduled automation(s) (${skipped} already present).` : 'All Project Brain automations are already installed.');
      onAutomationsSeeded?.();
    } else {
      setSeedMsg(res?.error || 'Could not install automation presets.');
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '8px 0' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {['active', 'all', 'web', 'music', 'game', 'ai'].map(t => (
            <button
              key={t}
              type="button"
              className={tag === t ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setTag(t)}
              style={{ textTransform: 'capitalize', padding: '5px 12px', fontSize: 12 }}
            >
              {t}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn-primary" onClick={installPresets} style={{ fontSize: 12 }}>
            ⚡ Install Scheduled Automations
          </button>
          <button type="button" className="btn-secondary" onClick={() => void refresh(true)} disabled={loading} style={{ fontSize: 12 }}>
            {loading ? 'Checking…' : '↻ Check All'}
          </button>
        </div>
      </div>

      {seedMsg && (
        <div style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(139,92,255,0.16)', border: '1px solid rgba(139,92,255,0.4)', fontSize: 13 }}>
          {seedMsg}
        </div>
      )}

      {nuvu && (
        <div style={{ padding: 14, borderRadius: 12, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(200,255,61,0.3)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <strong>📻 Nuvu Radio Live</strong>{' '}
              <span style={{ fontSize: 12, opacity: 0.85 }}>
                {nuvu.online ? '🟢 Online' : `🔴 Offline (${nuvu.error || 'unreachable'})`}
                {nuvu.mode ? ` · ${nuvu.mode}` : ''}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="btn-secondary" style={{ fontSize: 12 }} onClick={() => api?.openExternalUrl?.(nuvu.liveUrl)}>Open Live</button>
              <button type="button" className="btn-secondary" style={{ fontSize: 12 }} onClick={() => api?.openExternalUrl?.(nuvu.adminUrl)}>Open Admin</button>
              <button
                type="button"
                className="btn-primary"
                style={{ fontSize: 12 }}
                disabled={runningKey === 'nuvu-radio:auditor-hls'}
                onClick={() => void runWorkflow('nuvu-radio', 'auditor-hls')}
              >
                {runningKey === 'nuvu-radio:auditor-hls' ? 'Running Auditor…' : '▶ Run Auditor + HLS'}
              </button>
            </div>
          </div>
          <div style={{ fontSize: 13, opacity: 0.9 }}>
            {nuvu.currentTrack
              ? `Now playing: "${nuvu.currentTrack.title}" by ${nuvu.currentTrack.artist || 'Unknown'} (${nuvu.currentTrack.genre || 'Music'}) · ${nuvu.upNextCount} up next`
              : 'No track currently airing (build schedule in /admin).'}
          </div>
          <div style={{ fontSize: 12, opacity: 0.75 }}>
            Auditor readiness: Repo {nuvu.auditorReady.localRepoFound ? '✓' : '✗'} · ffmpeg {nuvu.auditorReady.ffmpeg ? '✓' : '✗'} · fpcalc {nuvu.auditorReady.fpcalc ? '✓' : '✗'} · Service key {nuvu.auditorReady.supabaseServiceKeyInEnv ? '✓' : '✗'}
          </div>
        </div>
      )}

      {output && (
        <div style={{ padding: 12, borderRadius: 10, background: 'rgba(0,0,0,0.35)', border: `1px solid ${output.ok ? 'rgba(34,197,94,0.45)' : 'rgba(239,68,68,0.5)'}` }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 12 }}>
            <strong>{output.ok ? '✓' : '✕'} {output.title}</strong>
            <button type="button" className="btn-secondary" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setOutput(null)}>Dismiss</button>
          </div>
          <pre style={{ margin: 0, maxHeight: 200, overflow: 'auto', fontSize: 12, whiteSpace: 'pre-wrap' }}>{output.text}</pre>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: 12 }}>
        {projects.map(p => (
          <div key={p.id} style={{ padding: 14, borderRadius: 12, background: 'rgba(255,255,255,0.035)', border: '1px solid rgba(255,255,255,0.1)', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <strong>{p.name}</strong>
              {p.http ? (
                <span style={{ fontSize: 11, opacity: 0.9 }}>{p.http.ok ? `🟢 ${p.http.status} (${p.http.latencyMs}ms)` : `🔴 ${p.http.status || 'down'}`}</span>
              ) : null}
            </div>
            <div style={{ fontSize: 12, opacity: 0.78 }}>
              {p.git ? `Branch: ${p.git.branch}${p.git.dirtyCount ? ` · ${p.git.dirtyCount} uncommitted` : ' · clean'}` : (p.localPath ? `Local: ${p.localPath}` : 'Not cloned locally')}
              {p.github ? ` · ${p.github.openPrs} open PR(s)${p.github.lastCi ? ` · CI: ${p.github.lastCi}` : ''}` : ''}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {p.workflows.map(wf => {
                const key = `${p.id}:${wf}`;
                return (
                  <button
                    key={wf}
                    type="button"
                    className="btn-secondary"
                    style={{ fontSize: 11, padding: '4px 9px' }}
                    disabled={runningKey === key || !p.localPath}
                    onClick={() => void runWorkflow(p.id, wf)}
                    title={p.localPath ? `Run ${wf} in ${p.localPath}` : 'Clone locally to run workflows'}
                  >
                    {runningKey === key ? '…' : wf}
                  </button>
                );
              })}
              {p.liveUrl && (
                <button type="button" className="btn-secondary" style={{ fontSize: 11, padding: '4px 9px' }} onClick={() => api?.openExternalUrl?.(p.liveUrl)}>
                  Live ↗
                </button>
              )}
              {p.repo && (
                <button type="button" className="btn-secondary" style={{ fontSize: 11, padding: '4px 9px' }} onClick={() => api?.openExternalUrl?.(`https://github.com/${p.repo}`)}>
                  GitHub ↗
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
