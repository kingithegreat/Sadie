/**
 * ClipStudioCard — HomeBot's Viral Clip Studio card for Media Studio.
 *
 * Lets users load a local video (or fetch a trending URL when yt-dlp is
 * installed), scan for high-energy highlight windows, configure transformative
 * 9:16 / 16:9 framing, color grading, pace boost, hook banner & creator credit,
 * render verified MP4 shorts, and play or reveal exports in one click.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  CLIP_COLOR_GRADE_OPTIONS,
  CLIP_FRAMING_OPTIONS,
  CLIP_PACE_OPTIONS,
  type BatchClipRenderOptions,
  type BatchClipRenderResult,
  type ClipColorGrade,
  type ClipExportRecord,
  type ClipFramingMode,
  type ClipHighlight,
  type ClipRenderOptions,
  type ClipStudioStatus,
} from '../../shared/clip-studio';

export interface ClipStudioCardProps {
  compact?: boolean;
  initialSourcePath?: string;
}

function formatTimecode(sec: number): string {
  const whole = Math.max(0, Math.round(sec));
  const mins = Math.floor(whole / 60);
  const rem = whole % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function framingBadge(framing: ClipFramingMode): string {
  if (framing === 'blurred_backdrop_9x16') return '9:16 Blur';
  if (framing === 'center_punch_9x16') return '9:16 Punch';
  return '16:9 Wide';
}

export const ClipStudioCard: React.FC<ClipStudioCardProps> = ({
  compact = false,
  initialSourcePath = '',
}) => {
  const [status, setStatus] = useState<ClipStudioStatus | null>(null);
  const [sourcePath, setSourcePath] = useState<string>(initialSourcePath);
  const [trendingUrl, setTrendingUrl] = useState<string>('');
  const [highlights, setHighlights] = useState<ClipHighlight[]>([]);
  const [selectedHighlightId, setSelectedHighlightId] = useState<string | null>(null);

  const [title, setTitle] = useState<string>('');
  const [startSec, setStartSec] = useState<number>(0);
  const [durationSec, setDurationSec] = useState<number>(30);
  const [framing, setFraming] = useState<ClipFramingMode>('blurred_backdrop_9x16');
  const [colorGrade, setColorGrade] = useState<ClipColorGrade>('cinematic_punch');
  const [paceMultiplier, setPaceMultiplier] = useState<number>(1.04);
  const [dynamicZoom, setDynamicZoom] = useState<boolean>(true);
  const [normalizeAudio, setNormalizeAudio] = useState<boolean>(true);
  const [hookBannerText, setHookBannerText] = useState<string>('');
  const [creditText, setCreditText] = useState<string>('');

  const [recentClips, setRecentClips] = useState<ClipExportRecord[]>([]);
  const [busyAction, setBusyAction] = useState<
    'scan' | 'fetch' | 'render' | 'batch' | 'install_ytdlp' | null
  >(null);
  const [notice, setNotice] = useState<string>('');
  const [error, setError] = useState<string>('');

  const api = (window as any).electron;

  const refreshStatus = useCallback(async () => {
    try {
      const res = await api?.clipStudioStatus?.();
      if (res?.ok && res.status) {
        setStatus(res.status);
        setRecentClips(Array.isArray(res.status.recentClips) ? res.status.recentClips : []);
      } else if (res && typeof res.ffmpegReady === 'boolean') {
        setStatus(res as ClipStudioStatus);
        setRecentClips(Array.isArray(res.recentClips) ? res.recentClips : []);
      }
    } catch {
      /* ignore */
    }
  }, [api]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (initialSourcePath) {
      setSourcePath(initialSourcePath);
    }
  }, [initialSourcePath]);

  const handleFetchTrending = useCallback(async () => {
    const url = trendingUrl.trim();
    if (!url) {
      setError('Paste a video URL first.');
      return;
    }
    setBusyAction('fetch');
    setError('');
    setNotice('');
    try {
      const res = await api?.clipStudioFetchSource?.(url);
      if (res?.ok && res.sourcePath) {
        setSourcePath(res.sourcePath);
        if (!title && res.title) setTitle(res.title);
        setNotice(`Downloaded source clip: ${res.title || res.sourcePath}`);
        setTrendingUrl('');
      } else {
        setError(res?.error || 'Could not download source URL.');
      }
    } catch (err: any) {
      setError(err?.message || 'Could not download source URL.');
    } finally {
      setBusyAction(null);
    }
  }, [api, trendingUrl, title]);

  const handleScanHighlights = useCallback(async () => {
    const src = sourcePath.trim();
    if (!src) {
      setError('Enter a local video file path before scanning highlights.');
      return;
    }
    setBusyAction('scan');
    setError('');
    setNotice('');
    try {
      const res = await api?.clipStudioDetectHighlights?.({
        sourcePath: src,
        targetClipSec: Math.min(180, Math.max(5, Number(durationSec) || 30)),
        maxClips: 5,
      });
      if (res?.ok && Array.isArray(res.highlights)) {
        setHighlights(res.highlights);
        if (res.highlights.length > 0) {
          const top = res.highlights[0] as ClipHighlight;
          setSelectedHighlightId(top.id);
          setStartSec(top.startSec);
          setDurationSec(Math.min(180, Math.max(5, Math.round(top.durationSec))));
          setNotice(`Found ${res.highlights.length} high-energy highlight windows. Top moment loaded.`);
        } else {
          setNotice('No highlight windows detected for this file.');
        }
      } else {
        setError(res?.error || 'Highlight scan failed.');
      }
    } catch (err: any) {
      setError(err?.message || 'Highlight scan failed.');
    } finally {
      setBusyAction(null);
    }
  }, [api, sourcePath, durationSec]);

  const handleSelectHighlight = useCallback((hl: ClipHighlight) => {
    setSelectedHighlightId(hl.id);
    setStartSec(hl.startSec);
    setDurationSec(Math.min(180, Math.max(5, Math.round(hl.durationSec))));
    setNotice(`Selected ${formatTimecode(hl.startSec)}–${formatTimecode(hl.endSec)} (${hl.reason}).`);
    setError('');
  }, []);

  const handleRenderClip = useCallback(async () => {
    const src = sourcePath.trim();
    if (!src) {
      setError('Provide a local video path first.');
      return;
    }
    setBusyAction('render');
    setError('');
    setNotice('');
    try {
      const payload: ClipRenderOptions = {
        sourcePath: src,
        startSec: Math.max(0, Number(startSec) || 0),
        durationSec: Math.min(180, Math.max(5, Number(durationSec) || 30)),
        title: title.trim() || undefined,
        hookBannerText: hookBannerText.trim() || undefined,
        creditText: creditText.trim() || undefined,
        framing,
        colorGrade,
        paceMultiplier,
        dynamicZoom,
        normalizeAudio,
        encoder: 'auto',
      };
      const res = await api?.clipStudioRender?.(payload);
      if (res?.ok && res.clip) {
        const clip = res.clip as ClipExportRecord;
        setRecentClips((prev) => [clip, ...prev.filter((c) => c.id !== clip.id)].slice(0, 12));
        setNotice(
          `Rendered "${clip.title}" (${clip.width}x${clip.height}, ${clip.durationSec}s, ${formatBytes(clip.sizeBytes)}).`,
        );
        void refreshStatus();
      } else {
        setError(res?.error || 'Clip render failed.');
      }
    } catch (err: any) {
      setError(err?.message || 'Clip render failed.');
    } finally {
      setBusyAction(null);
    }
  }, [
    api,
    sourcePath,
    startSec,
    durationSec,
    title,
    hookBannerText,
    creditText,
    framing,
    colorGrade,
    paceMultiplier,
    dynamicZoom,
    normalizeAudio,
    refreshStatus,
  ]);

  const handleInstallYtDlp = useCallback(async () => {
    setBusyAction('install_ytdlp');
    setError('');
    setNotice('Downloading & verifying yt-dlp…');
    try {
      const res = await api?.clipStudioInstallYtDlp?.();
      if (res?.ok) {
        setNotice(
          `yt-dlp${res.version ? ` (${res.version})` : ''} installed and ready! You can now fetch trending video URLs.`,
        );
        void refreshStatus();
      } else {
        setNotice('');
        setError(res?.error || 'Could not install yt-dlp.');
      }
    } catch (err: any) {
      setNotice('');
      setError(err?.message || 'Could not install yt-dlp.');
    } finally {
      setBusyAction(null);
    }
  }, [api, refreshStatus]);

  const handleRenderBatch = useCallback(async () => {
    const src = sourcePath.trim();
    if (!src) {
      setError('Provide a local video path first.');
      return;
    }
    setBusyAction('batch');
    setError('');
    setNotice('Scanning top 3 viral highlights & rendering batch shorts sequentially…');
    try {
      const payload: BatchClipRenderOptions = {
        sourcePath: src,
        maxClips: 3,
        targetClipSec: Math.min(180, Math.max(5, Number(durationSec) || 30)),
        framing,
        colorGrade,
        paceMultiplier,
        dynamicZoom,
        normalizeAudio,
        hookBannerPrefix: hookBannerText.trim() || undefined,
        creditText: creditText.trim() || undefined,
        encoder: 'auto',
      };
      const res = await api?.clipStudioRenderBatch?.(payload);
      const batch: BatchClipRenderResult | null =
        res?.ok && Array.isArray(res.clips)
          ? {
              clips: res.clips,
              failedCount: Number(res.failedCount ?? 0),
              errors: Array.isArray(res.errors) ? res.errors : [],
            }
          : res?.ok && res.result && Array.isArray(res.result.clips)
            ? (res.result as BatchClipRenderResult)
            : null;

      if (batch) {
        if (batch.clips.length > 0) {
          setRecentClips((prev) => {
            const newIds = new Set(batch.clips.map((c) => c.id));
            return [...batch.clips, ...prev.filter((c) => !newIds.has(c.id))].slice(0, 12);
          });
          setNotice(
            `Batch complete: rendered ${batch.clips.length} verified short${batch.clips.length === 1 ? '' : 's'}${batch.failedCount > 0 ? ` (${batch.failedCount} failed)` : ''}.`,
          );
          if (batch.failedCount > 0 && batch.errors.length > 0) {
            setError(batch.errors.join(' · '));
          }
          void refreshStatus();
        } else {
          setNotice('');
          setError(
            batch.errors[0] || 'No highlights could be rendered from this video.',
          );
        }
      } else {
        setNotice('');
        setError(res?.error || 'Batch short render failed.');
      }
    } catch (err: any) {
      setNotice('');
      setError(err?.message || 'Batch short render failed.');
    } finally {
      setBusyAction(null);
    }
  }, [
    api,
    sourcePath,
    durationSec,
    framing,
    colorGrade,
    paceMultiplier,
    dynamicZoom,
    normalizeAudio,
    hookBannerText,
    creditText,
    refreshStatus,
  ]);

  const handleBrowseVideo = useCallback(async () => {
    if (typeof api?.pickVideoFile !== 'function') return;
    setError('');
    try {
      const res = await api.pickVideoFile();
      if (res?.ok && res.filePath) {
        setSourcePath(res.filePath);
        setNotice(`Selected source video: ${res.filePath}`);
      } else if (res && !res.cancelled && res.error) {
        setError(res.error);
      }
    } catch (err: any) {
      setError(err?.message || 'Could not pick video file.');
    }
  }, [api]);

  const handleOpenFile = useCallback(
    async (filePath: string) => {
      try {
        await api?.openFile?.(filePath);
      } catch {
        /* ignore */
      }
    },
    [api],
  );

  const handleRevealFolder = useCallback(
    async (filePath: string) => {
      try {
        await api?.showInFolder?.(filePath);
      } catch {
        /* ignore */
      }
    },
    [api],
  );

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '6px 9px',
    borderRadius: 6,
    border: '1px solid rgba(255, 255, 255, 0.14)',
    background: 'rgba(15, 23, 42, 0.65)',
    color: 'var(--text-primary, #f1f5f9)',
    fontSize: '0.76rem',
    boxSizing: 'border-box',
  };

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: '0.68rem',
    color: 'var(--text-muted, #94a3b8)',
    marginBottom: 3,
    fontWeight: 600,
  };

  const isVertical = framing !== 'landscape_16x9';

  return (
    <section
      aria-label="Viral Clip Studio"
      style={{
        marginTop: compact ? 8 : 12,
        padding: compact ? 10 : '14px 16px',
        background:
          'linear-gradient(135deg, rgba(139, 92, 246, 0.10), rgba(15, 23, 42, 0.58))',
        borderRadius: 10,
        border: '1px solid rgba(167, 139, 250, 0.28)',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: compact ? '0.84rem' : '0.94rem', fontWeight: 700 }}>
            🎬 Viral Clip Studio
          </span>
          <span
            style={{
              padding: '2px 7px',
              borderRadius: 999,
              fontSize: '0.65rem',
              fontWeight: 700,
              background: status?.ffmpegReady
                ? 'rgba(16, 185, 129, 0.18)'
                : 'rgba(239, 68, 68, 0.18)',
              color: status?.ffmpegReady ? '#34d399' : '#f87171',
              border: `1px solid ${status?.ffmpegReady ? 'rgba(52, 211, 153, 0.35)' : 'rgba(248, 113, 113, 0.35)'}`,
            }}
          >
            {status?.ffmpegReady ? '● FFmpeg Ready' : '○ FFmpeg Needed'}
          </span>
          <span
            style={{
              padding: '2px 7px',
              borderRadius: 999,
              fontSize: '0.65rem',
              fontWeight: 700,
              background: status?.ytDlpReady
                ? 'rgba(56, 189, 248, 0.16)'
                : 'rgba(148, 163, 184, 0.14)',
              color: status?.ytDlpReady ? '#38bdf8' : '#94a3b8',
              border: `1px solid ${status?.ytDlpReady ? 'rgba(56, 189, 248, 0.35)' : 'rgba(148, 163, 184, 0.25)'}`,
            }}
          >
            {status?.ytDlpReady ? '● yt-dlp Ready' : '○ Local Only'}
          </span>
          {!status?.ytDlpReady && (
            <button
              type="button"
              className="ms-btn"
              style={{ padding: '2px 8px', fontSize: '0.67rem', fontWeight: 600 }}
              disabled={busyAction !== null}
              onClick={() => void handleInstallYtDlp()}
              title="Download and verify official yt-dlp binary automatically"
            >
              {busyAction === 'install_ytdlp' ? 'Installing yt-dlp…' : '⬇ Install yt-dlp (1-Click)'}
            </button>
          )}
        </div>

        <button
          type="button"
          className="ms-btn"
          style={{ padding: '3px 8px', fontSize: '0.7rem' }}
          disabled={busyAction !== null}
          onClick={() => void refreshStatus()}
          title="Refresh Clip Studio status & exports"
        >
          ↻ Refresh
        </button>
      </div>

      {/* Source Video Path + Scan Highlights */}
      <div style={{ marginTop: 10 }}>
        <label style={labelStyle} htmlFor="clip-source-path">
          Local Video Source (inside your user folder)
        </label>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <input
            id="clip-source-path"
            type="text"
            value={sourcePath}
            onChange={(e) => setSourcePath(e.target.value)}
            placeholder="C:\Users\you\Videos\source-video.mp4"
            style={{ ...inputStyle, flex: '1 1 220px' }}
          />
          {typeof api?.pickVideoFile === 'function' && (
            <button
              type="button"
              className="ms-btn"
              style={{ padding: '5px 10px', fontSize: '0.74rem', whiteSpace: 'nowrap' }}
              disabled={busyAction !== null}
              onClick={() => void handleBrowseVideo()}
            >
              📂 Browse…
            </button>
          )}
          <button
            type="button"
            className="ms-btn"
            style={{ padding: '5px 11px', fontSize: '0.74rem', whiteSpace: 'nowrap' }}
            disabled={busyAction !== null || !sourcePath.trim()}
            onClick={() => void handleScanHighlights()}
          >
            {busyAction === 'scan' ? 'Scanning…' : '⚡ Scan Viral Highlights'}
          </button>
        </div>
      </div>

      {/* Trending URL ingest (when yt-dlp is ready) */}
      {status?.ytDlpReady && (
        <div style={{ marginTop: 8 }}>
          <label style={labelStyle} htmlFor="clip-trending-url">
            Or Fetch Trending Source URL (yt-dlp)
          </label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <input
              id="clip-trending-url"
              type="url"
              value={trendingUrl}
              onChange={(e) => setTrendingUrl(e.target.value)}
              placeholder="https://youtube.com/watch?v=..."
              style={{ ...inputStyle, flex: '1 1 220px' }}
            />
            <button
              type="button"
              className="ms-btn"
              style={{ padding: '5px 11px', fontSize: '0.74rem', whiteSpace: 'nowrap' }}
              disabled={busyAction !== null || !trendingUrl.trim()}
              onClick={() => void handleFetchTrending()}
            >
              {busyAction === 'fetch' ? 'Fetching…' : '⬇ Fetch MP4'}
            </button>
          </div>
        </div>
      )}

      {/* Auto-Detected Highlights */}
      {highlights.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={{ ...labelStyle, marginBottom: 5 }}>
            Detected High-Energy Moments (click to load start &amp; duration)
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {highlights.map((hl) => {
              const active = hl.id === selectedHighlightId;
              return (
                <button
                  key={hl.id}
                  type="button"
                  onClick={() => handleSelectHighlight(hl)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '6px 9px',
                    borderRadius: 7,
                    textAlign: 'left',
                    cursor: 'pointer',
                    background: active
                      ? 'rgba(139, 92, 246, 0.24)'
                      : 'rgba(15, 23, 42, 0.45)',
                    border: active
                      ? '1px solid rgba(167, 139, 250, 0.65)'
                      : '1px solid rgba(255, 255, 255, 0.09)',
                    color: 'var(--text-primary, #f1f5f9)',
                    fontSize: '0.74rem',
                  }}
                >
                  <span>
                    <strong>
                      {formatTimecode(hl.startSec)} – {formatTimecode(hl.endSec)}
                    </strong>{' '}
                    <span style={{ color: 'var(--text-muted, #94a3b8)' }}>
                      ({Math.round(hl.durationSec)}s · {hl.reason})
                    </span>
                  </span>
                  <span
                    style={{
                      padding: '1px 6px',
                      borderRadius: 999,
                      fontSize: '0.66rem',
                      fontWeight: 700,
                      background: 'rgba(245, 158, 11, 0.2)',
                      color: '#fbbf24',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Score {Math.round(hl.score)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Timing + Transformative Style Controls */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
          gap: 8,
          marginTop: 10,
        }}
      >
        <div>
          <label style={labelStyle} htmlFor="clip-start-sec">
            Start (sec)
          </label>
          <input
            id="clip-start-sec"
            type="number"
            min={0}
            step={0.5}
            value={startSec}
            onChange={(e) => setStartSec(Math.max(0, Number(e.target.value) || 0))}
            style={inputStyle}
          />
        </div>
        <div>
          <label style={labelStyle} htmlFor="clip-duration-sec">
            Duration (5–180s)
          </label>
          <input
            id="clip-duration-sec"
            type="number"
            min={5}
            max={180}
            step={1}
            value={durationSec}
            onChange={(e) => setDurationSec(Number(e.target.value) || 30)}
            style={inputStyle}
          />
        </div>
        <div>
          <label style={labelStyle} htmlFor="clip-framing">
            Framing
          </label>
          <select
            id="clip-framing"
            value={framing}
            onChange={(e) => setFraming(e.target.value as ClipFramingMode)}
            style={inputStyle}
          >
            {CLIP_FRAMING_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label style={labelStyle} htmlFor="clip-grade">
            Color Grade
          </label>
          <select
            id="clip-grade"
            value={colorGrade}
            onChange={(e) => setColorGrade(e.target.value as ClipColorGrade)}
            style={inputStyle}
          >
            {CLIP_COLOR_GRADE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Pace Boost + Toggles */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          marginTop: 9,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted, #94a3b8)', fontWeight: 600 }}>
            Pace Boost:
          </span>
          {CLIP_PACE_OPTIONS.map((p) => {
            const selected = Math.abs(paceMultiplier - p) < 0.001;
            return (
              <button
                key={p}
                type="button"
                className={`ms-btn ${selected ? 'ms-btn--primary' : ''}`}
                style={{ padding: '2px 8px', fontSize: '0.7rem' }}
                onClick={() => setPaceMultiplier(p)}
              >
                {p.toFixed(p === 1 ? 1 : 2)}x
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: '0.72rem' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={dynamicZoom}
              onChange={(e) => setDynamicZoom(e.target.checked)}
            />
            Dynamic Zoom
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={normalizeAudio}
              onChange={(e) => setNormalizeAudio(e.target.checked)}
            />
            -14 LUFS Master
          </label>
        </div>
      </div>

      {/* Title, Hook Banner, and Attribution Credit */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
          gap: 8,
          marginTop: 9,
        }}
      >
        <div>
          <label style={labelStyle} htmlFor="clip-title">
            Clip Title (optional)
          </label>
          <input
            id="clip-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Viral Hook #1"
            style={inputStyle}
          />
        </div>
        <div>
          <label style={labelStyle} htmlFor="clip-hook-banner">
            Hook Banner Text
          </label>
          <input
            id="clip-hook-banner"
            type="text"
            value={hookBannerText}
            onChange={(e) => setHookBannerText(e.target.value)}
            placeholder="WAIT FOR THE ENDING"
            style={inputStyle}
          />
        </div>
        <div>
          <label style={labelStyle} htmlFor="clip-credit-text">
            Attribution Credit
          </label>
          <input
            id="clip-credit-text"
            type="text"
            value={creditText}
            onChange={(e) => setCreditText(e.target.value)}
            placeholder="Source: @creator"
            style={inputStyle}
          />
        </div>
      </div>

      {/* Render Action */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 11, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="ms-btn ms-btn--primary"
          style={{ padding: '6px 14px', fontSize: '0.78rem', fontWeight: 700 }}
          disabled={busyAction !== null || !sourcePath.trim()}
          onClick={() => void handleRenderClip()}
        >
          {busyAction === 'render'
            ? 'Rendering & Verifying…'
            : isVertical
              ? '🚀 Render 9:16 Viral Short'
              : '🚀 Render 16:9 Remix Clip'}
        </button>
        <button
          type="button"
          className="ms-btn"
          style={{ padding: '6px 12px', fontSize: '0.76rem', fontWeight: 700 }}
          disabled={busyAction !== null || !sourcePath.trim()}
          onClick={() => void handleRenderBatch()}
          title="Auto-detect top 3 highlights and render all 3 shorts sequentially"
        >
          {busyAction === 'batch' ? 'Batch Rendering Top 3…' : '🎬 Batch Render Top 3 Shorts'}
        </button>
        {status?.exportsDir && (
          <span
            style={{
              fontSize: '0.68rem',
              color: 'var(--text-muted, #94a3b8)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={status.exportsDir}
          >
            {recentClips.length} export{recentClips.length === 1 ? '' : 's'} saved
          </span>
        )}
      </div>

      {notice && (
        <p style={{ fontSize: '0.72rem', color: '#34d399', margin: '7px 0 0' }}>{notice}</p>
      )}
      {error && (
        <p style={{ fontSize: '0.72rem', color: '#f87171', margin: '7px 0 0' }}>{error}</p>
      )}

      {/* Recent Rendered Clips */}
      {recentClips.length > 0 && (
        <div style={{ marginTop: 12, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 9 }}>
          <div style={{ ...labelStyle, marginBottom: 6 }}>Recent Rendered Clips</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {recentClips.slice(0, compact ? 4 : 8).map((clip) => (
              <div
                key={clip.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '6px 9px',
                  borderRadius: 7,
                  background: 'rgba(15, 23, 42, 0.5)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 180px' }}>
                  <div
                    style={{
                      fontSize: '0.76rem',
                      fontWeight: 600,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {clip.title}
                  </div>
                  <div style={{ fontSize: '0.67rem', color: 'var(--text-muted, #94a3b8)' }}>
                    {framingBadge(clip.framing)} · {clip.width}×{clip.height} · {clip.durationSec}s ·{' '}
                    {formatBytes(clip.sizeBytes)}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 5 }}>
                  <button
                    type="button"
                    className="ms-btn"
                    style={{ padding: '3px 8px', fontSize: '0.7rem' }}
                    onClick={() => void handleOpenFile(clip.outputPath)}
                  >
                    ▶ Play
                  </button>
                  <button
                    type="button"
                    className="ms-btn"
                    style={{ padding: '3px 8px', fontSize: '0.7rem' }}
                    onClick={() => void handleRevealFolder(clip.outputPath)}
                  >
                    📁 Folder
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};

export default ClipStudioCard;
