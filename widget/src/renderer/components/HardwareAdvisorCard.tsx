import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import type {
  HardwareRecommendations,
  HardwareSnapshot,
  HardwareTierId,
} from '../../shared/hardware-profile';

interface HardwareProfileReply {
  ok?: boolean;
  success?: boolean;
  snapshot?: HardwareSnapshot;
  recommendations?: HardwareRecommendations;
  data?: {
    snapshot?: HardwareSnapshot;
    recommendations?: HardwareRecommendations;
  };
  error?: string;
}

interface HardwareApplyReply {
  ok?: boolean;
  success?: boolean;
  applied?: boolean;
  patch?: Record<string, unknown>;
  error?: string;
}

interface HardwareBridge {
  hardwareProfile?: () => Promise<HardwareProfileReply>;
  hardwareApplyPreset?: () => Promise<HardwareApplyReply>;
  clipStudioInstallYtDlp?: () => Promise<{ ok?: boolean; path?: string; version?: string; error?: string }>;
}

function getHardwareBridge(): HardwareBridge | undefined {
  const win = window as unknown as {
    electronAPI?: HardwareBridge;
    electron?: HardwareBridge;
  };
  if (win.electronAPI?.hardwareProfile || win.electronAPI?.hardwareApplyPreset) {
    return win.electronAPI;
  }
  return win.electron;
}

function formatVram(vramMB: number | null): string {
  if (vramMB === null || !Number.isFinite(vramMB) || vramMB <= 0) {
    return 'Shared / CPU';
  }
  const gb = vramMB / 1024;
  return `${gb >= 10 ? gb.toFixed(0) : gb.toFixed(1)} GB VRAM`;
}

function getTierBadgeStyle(tier: HardwareTierId): CSSProperties {
  switch (tier) {
    case 'gpu-workstation-24gb':
      return {
        background: 'rgba(139, 92, 246, 0.18)',
        color: '#c4b5fd',
        border: '1px solid rgba(139, 92, 246, 0.42)',
      };
    case 'gpu-power-8gb':
      return {
        background: 'rgba(52, 211, 153, 0.16)',
        color: '#6ee7b7',
        border: '1px solid rgba(52, 211, 153, 0.38)',
      };
    case 'gpu-balanced-4gb':
      return {
        background: 'rgba(245, 158, 11, 0.18)',
        color: '#fcd34d',
        border: '1px solid rgba(245, 158, 11, 0.42)',
      };
    case 'cpu-light':
    default:
      return {
        background: 'rgba(124, 140, 255, 0.16)',
        color: '#bac3ff',
        border: '1px solid rgba(124, 140, 255, 0.36)',
      };
  }
}

function badgeStyle(ready: boolean, accent: 'emerald' | 'amber' | 'indigo' = 'emerald'): CSSProperties {
  if (!ready) {
    return {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 5,
      fontSize: 11.5,
      fontWeight: 500,
      padding: '3px 9px',
      borderRadius: 999,
      background: 'var(--bg-dark, #161a24)',
      color: 'var(--text-muted, #7a8499)',
      border: '1px solid var(--border-color, rgba(226, 232, 255, 0.1))',
    };
  }
  const tones = {
    emerald: {
      bg: 'rgba(52, 211, 153, 0.12)',
      fg: '#34d399',
      border: 'rgba(52, 211, 153, 0.34)',
    },
    amber: {
      bg: 'rgba(245, 158, 11, 0.14)',
      fg: '#fbbf24',
      border: 'rgba(245, 158, 11, 0.38)',
    },
    indigo: {
      bg: 'rgba(124, 140, 255, 0.15)',
      fg: '#a5b4fc',
      border: 'rgba(124, 140, 255, 0.36)',
    },
  }[accent];

  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    fontSize: 11.5,
    fontWeight: 600,
    padding: '3px 9px',
    borderRadius: 999,
    background: tones.bg,
    color: tones.fg,
    border: `1px solid ${tones.border}`,
  };
}

const recTileStyle: CSSProperties = {
  background: 'var(--bg-dark, #161a24)',
  border: '1px solid var(--border-color, rgba(226, 232, 255, 0.1))',
  borderRadius: 10,
  padding: '10px 12px',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const specTileStyle: CSSProperties = {
  background: 'var(--bg-darker, #11141c)',
  border: '1px solid var(--border-light, rgba(226, 232, 255, 0.07))',
  borderRadius: 9,
  padding: '7px 10px',
  minWidth: 0,
};

/**
 * Compact Hardware & Smart Engine Advisor card for Settings and Media Studio.
 * Read-only hardware detection + one-click optimal defaults preset.
 */
export default function HardwareAdvisorCard() {
  const [snapshot, setSnapshot] = useState<HardwareSnapshot | null>(null);
  const [recommendations, setRecommendations] = useState<HardwareRecommendations | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [installingYtDlp, setInstallingYtDlp] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    const bridge = getHardwareBridge();
    if (!bridge?.hardwareProfile) {
      // Hardware detection bridge is optional in test/stripped builds — stay quiet instead of showing a red alert.
      setError('');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const reply = await bridge.hardwareProfile();
      const snap = reply?.snapshot ?? reply?.data?.snapshot;
      const recs = reply?.recommendations ?? reply?.data?.recommendations;
      if (snap && recs && reply?.ok !== false && reply?.success !== false) {
        setSnapshot(snap);
        setRecommendations(recs);
      } else {
        setError(reply?.error || 'Could not detect hardware capabilities.');
      }
    } catch {
      setError('Could not inspect local hardware right now. Try refreshing.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const applyPreset = async () => {
    const bridge = getHardwareBridge();
    if (!bridge?.hardwareApplyPreset) {
      setError('Applying optimal hardware defaults is not wired in this build yet.');
      return;
    }
    setApplying(true);
    setError('');
    setNotice('');
    try {
      const reply = await bridge.hardwareApplyPreset();
      if (reply && (reply.ok || reply.success || reply.applied)) {
        setNotice(
          `Applied ${recommendations?.tierLabel ?? 'optimal'} defaults. You can still switch any local or cloud engine anytime.`,
        );
      } else {
        setError(reply?.error || 'Could not apply optimal defaults.');
      }
    } catch {
      setError('Could not save optimal hardware defaults. Try again.');
    } finally {
      setApplying(false);
    }
  };

  const installYtDlp = async () => {
    const bridge = getHardwareBridge();
    if (!bridge?.clipStudioInstallYtDlp) {
      setError('One-click yt-dlp installation is not wired in this build.');
      return;
    }
    setInstallingYtDlp(true);
    setError('');
    setNotice('Downloading official yt-dlp binary into HomeBot data folder…');
    try {
      const reply = await bridge.clipStudioInstallYtDlp();
      if (reply?.ok) {
        setNotice(
          `yt-dlp ${reply.version ? `(${reply.version}) ` : ''}installed cleanly — trending URL fetching is now unlocked.`,
        );
        await load();
      } else {
        setNotice('');
        setError(reply?.error || 'Could not install yt-dlp.');
      }
    } catch {
      setNotice('');
      setError('Could not install yt-dlp right now. Check your internet connection and try again.');
    } finally {
      setInstallingYtDlp(false);
    }
  };

  return (
    <section
      className="cnx-card hardware-advisor-card"
      aria-label="Hardware and engine advisor"
      style={{
        background: 'var(--bg-medium, #1c212e)',
        border: '1px solid var(--border-color, rgba(226, 232, 255, 0.1))',
        borderRadius: 12,
        padding: '14px 16px',
      }}
    >
      <div
        className="cnx-card-head"
        style={{
          cursor: 'default',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="cnx-name" style={{ color: 'var(--text-primary, #f2f4fa)' }}>
            Hardware &amp; Engine Advisor
          </span>
          {recommendations && (
            <span
              style={{
                ...getTierBadgeStyle(recommendations.tier),
                fontSize: 11.5,
                fontWeight: 600,
                padding: '2px 9px',
                borderRadius: 999,
                whiteSpace: 'nowrap',
              }}
            >
              {recommendations.tierLabel}
            </span>
          )}
        </div>
        <button
          type="button"
          className="button"
          disabled={loading || applying}
          onClick={() => void load()}
          style={{ fontSize: 12, padding: '4px 10px' }}
        >
          {loading ? 'Scanning…' : 'Refresh'}
        </button>
      </div>

      {recommendations && (
        <p
          className="cnx-reach"
          style={{ color: 'var(--text-secondary, #adb6c9)', marginTop: 8 }}
        >
          {recommendations.summary}
        </p>
      )}

      {error && (
        <p className="cnx-notice cnx-notice-error" role="alert" style={{ marginTop: 8 }}>
          {error}
        </p>
      )}
      {notice && (
        <p className="cnx-notice" role="status" style={{ marginTop: 8 }}>
          {notice}
        </p>
      )}

      {loading && !snapshot && (
        <p className="cnx-cost-note" style={{ marginTop: 10 }}>
          Detecting CPU, RAM, GPU/VRAM, FFmpeg/NVENC, yt-dlp, and Ollama…
        </p>
      )}

      {snapshot && recommendations && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
          {/* Hardware specs strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 8,
            }}
          >
            <div style={specTileStyle}>
              <div style={{ fontSize: 11, color: 'var(--text-muted, #7a8499)' }}>GPU &amp; VRAM</div>
              <div
                style={{
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: 'var(--text-primary, #f2f4fa)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={snapshot.gpu.name}
              >
                {snapshot.gpu.name}
              </div>
              <div style={{ fontSize: 11.5, color: '#fcd34d' }}>
                {formatVram(snapshot.gpu.vramMB)}
              </div>
            </div>

            <div style={specTileStyle}>
              <div style={{ fontSize: 11, color: 'var(--text-muted, #7a8499)' }}>CPU</div>
              <div
                style={{
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: 'var(--text-primary, #f2f4fa)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={snapshot.cpuModel}
              >
                {snapshot.cpuModel}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary, #adb6c9)' }}>
                {snapshot.cpuCores} logical cores
              </div>
            </div>

            <div style={specTileStyle}>
              <div style={{ fontSize: 11, color: 'var(--text-muted, #7a8499)' }}>Memory &amp; Disk</div>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary, #f2f4fa)' }}>
                {snapshot.totalRamGB.toFixed(1)} GB RAM
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary, #adb6c9)' }}>
                {snapshot.freeRamGB.toFixed(1)} GB free
                {snapshot.freeDiskGB !== null ? ` · ${snapshot.freeDiskGB.toFixed(0)} GB disk` : ''}
              </div>
            </div>
          </div>

          {/* Engine readiness badges */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }} aria-label="Engine readiness">
            <span style={badgeStyle(snapshot.gpu.nvencSupported, 'amber')}>
              {snapshot.gpu.nvencSupported ? '⚡ NVENC Ready' : 'NVENC Off (CPU)'}
            </span>
            <span style={badgeStyle(snapshot.ffmpegReady, 'emerald')}>
              {snapshot.ffmpegReady ? '✓ FFmpeg Ready' : 'FFmpeg Missing'}
            </span>
            <span style={badgeStyle(snapshot.ytDlpReady, 'emerald')}>
              {snapshot.ytDlpReady ? '✓ yt-dlp Ready' : 'yt-dlp Missing'}
            </span>
            {!snapshot.ytDlpReady && getHardwareBridge()?.clipStudioInstallYtDlp && (
              <button
                type="button"
                className="button"
                disabled={loading || applying || installingYtDlp}
                onClick={() => void installYtDlp()}
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  padding: '2px 10px',
                  borderRadius: 999,
                  border: '1px solid rgba(52, 211, 153, 0.42)',
                  background: 'rgba(16, 185, 129, 0.16)',
                  color: '#6ee7b7',
                  cursor: installingYtDlp ? 'wait' : 'pointer',
                }}
              >
                {installingYtDlp ? 'Installing yt-dlp…' : '⬇ Install yt-dlp'}
              </button>
            )}
            <span style={badgeStyle(snapshot.sdCppReady, 'indigo')}>
              {snapshot.sdCppReady ? '✓ SD.cpp Local' : 'SD.cpp Not Installed'}
            </span>
            <span style={badgeStyle(snapshot.ollamaReachable, 'indigo')}>
              {snapshot.ollamaReachable
                ? `✓ Ollama (${snapshot.ollamaModelCount} ${snapshot.ollamaModelCount === 1 ? 'model' : 'models'})`
                : 'Ollama Offline'}
            </span>
          </div>

          {/* Tailored recommendations 2x2 grid */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: 8,
            }}
          >
            <div style={recTileStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12.5, color: 'var(--text-primary, #f2f4fa)' }}>Chat</strong>
                <span style={{ fontSize: 11, color: '#a5b4fc', fontWeight: 600 }}>
                  {recommendations.chat.localRecommended} / {recommendations.chat.cloudRecommended}
                </span>
              </div>
              <span style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--text-secondary, #adb6c9)' }}>
                {recommendations.chat.note}
              </span>
            </div>

            <div style={recTileStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12.5, color: 'var(--text-primary, #f2f4fa)' }}>Video</strong>
                <span
                  style={{
                    fontSize: 11,
                    color: recommendations.videoEncoder.recommended === 'nvenc' ? '#fcd34d' : '#a5b4fc',
                    fontWeight: 600,
                  }}
                >
                  {recommendations.videoEncoder.recommended === 'nvenc' ? 'NVIDIA NVENC' : 'CPU (libx264)'}
                </span>
              </div>
              <span style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--text-secondary, #adb6c9)' }}>
                {recommendations.videoEncoder.reason}
              </span>
            </div>

            <div style={recTileStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12.5, color: 'var(--text-primary, #f2f4fa)' }}>Images</strong>
                <span style={{ fontSize: 11, color: '#a5b4fc', fontWeight: 600 }}>
                  {recommendations.imageGen.recommended === 'sd-cpp'
                    ? `Local SD (≤${recommendations.imageGen.maxLocalDim}px)`
                    : recommendations.imageGen.recommended === 'cloud'
                      ? `Cloud · Local ≤${recommendations.imageGen.maxLocalDim}px`
                      : `Horde · Local ≤${recommendations.imageGen.maxLocalDim}px`}
                </span>
              </div>
              <span style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--text-secondary, #adb6c9)' }}>
                {recommendations.imageGen.note}
              </span>
            </div>

            <div style={recTileStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12.5, color: 'var(--text-primary, #f2f4fa)' }}>Music</strong>
                <span style={{ fontSize: 11, color: '#6ee7b7', fontWeight: 600 }}>
                  {recommendations.musicGen.recommended === 'musicgen-small'
                    ? 'MusicGen-Small'
                    : 'Built-in Composer'}
                </span>
              </div>
              <span style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--text-secondary, #adb6c9)' }}>
                {recommendations.musicGen.note}
              </span>
            </div>
          </div>

          {/* Footer actions */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
              paddingTop: 4,
            }}
          >
            <span className="cnx-cost-note" style={{ margin: 0 }}>
              All local and cloud engines remain unlocked — this only sets smart defaults.
            </span>
            <button
              type="button"
              className="button button-primary"
              disabled={loading || applying}
              onClick={() => void applyPreset()}
              style={{ fontSize: 12.5, padding: '6px 14px', borderRadius: 8 }}
            >
              {applying ? 'Applying…' : 'Apply Optimal Defaults'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
