/**
 * NbaStudioCard — HomeBot's native Hardwood Breakdown NBA 3D Studio card.
 *
 * Lets Aden upload cut NBA video clips into episode clip slots, select his 3D
 * Blender studio or NBA arena set, toggle recurring 3D cameos (Curry, LeBron,
 * Barkley, Stephen A., Wemby), configure automatic kinetic headlines / graphic
 * symbols / badge style / channel watermark overlays, run single-clip Quick
 * Overlays, and launch full 3D episode renders directly from Media Studio.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  NBA_BADGE_STYLE_OPTIONS,
  NBA_CAMEO_OPTIONS,
  NBA_SET_OPTIONS,
  NBA_SHOW_BIBLE_PILL,
  NBA_SYMBOL_OPTIONS,
  getNbaSymbolEmoji,
  type NbaBadgeStyle,
  type NbaCameoId,
  type NbaClipSlot,
  type NbaEpisodeSummary,
  type NbaQuickOverlayResult,
  type NbaRenderResult,
  type NbaSetId,
  type NbaSlotOverlayOverride,
  type NbaStudioState,
  type NbaSymbolId,
} from '../../shared/nba-studio';

export interface NbaStudioCardProps {
  compact?: boolean;
}

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const NbaStudioCard: React.FC<NbaStudioCardProps> = ({ compact = false }) => {
  const [studioState, setStudioState] = useState<NbaStudioState | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string>('');
  const [selectedSet, setSelectedSet] = useState<NbaSetId>('home_studio');
  const [activeCameos, setActiveCameos] = useState<NbaCameoId[]>([
    'curry',
    'lebron',
    'barkley',
    'stephena',
  ]);
  const [watermark, setWatermark] = useState<string>('HARDWOOD BREAKDOWN');
  const [enableHeadlines, setEnableHeadlines] = useState<boolean>(true);
  const [enableSymbols, setEnableSymbols] = useState<boolean>(true);
  const [badgeStyle, setBadgeStyle] = useState<NbaBadgeStyle>('broadcast');
  const [slotOverrides, setSlotOverrides] = useState<Record<string, NbaSlotOverlayOverride>>({});
  const [editingSlotId, setEditingSlotId] = useState<string | null>(null);

  const [busySlotId, setBusySlotId] = useState<string | null>(null);
  const [overlayBusySlotId, setOverlayBusySlotId] = useState<string | null>(null);
  const [renderingEpisode, setRenderingEpisode] = useState<boolean>(false);
  const [studioApiBusy, setStudioApiBusy] = useState<boolean>(false);
  const [nlCommand, setNlCommand] = useState<string>('');

  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [lastRender, setLastRender] = useState<NbaRenderResult | null>(null);
  const [lastQuickOverlay, setLastQuickOverlay] = useState<{
    slotId: string;
    outputPath: string;
  } | null>(null);

  const api = (window as any).electron;

  const hydrateFromEpisode = useCallback((ep: NbaEpisodeSummary) => {
    setSelectedSet(ep.defaultSet || 'home_studio');
    setActiveCameos(
      ep.activeCameos && ep.activeCameos.length > 0
        ? ep.activeCameos
        : ['curry', 'lebron', 'barkley', 'stephena'],
    );
    setWatermark(ep.watermark || 'HARDWOOD BREAKDOWN');
    setSlotOverrides({});
    setEditingSlotId(null);
  }, []);

  const refreshState = useCallback(
    async (preserveSelection = true) => {
      setLoading(true);
      try {
        const res = await api?.nbaStudioState?.();
        if (res?.ok && res.state) {
          const next = res.state as NbaStudioState;
          setStudioState(next);
          if (next.episodes.length > 0) {
            const match = preserveSelection
              ? next.episodes.find((ep) => ep.episodeId === selectedEpisodeId)
              : undefined;
            const target = match ?? next.episodes[0];
            if (!match) {
              setSelectedEpisodeId(target.episodeId);
              hydrateFromEpisode(target);
            }
          }
          if (!next.available && next.error) {
            setErrorMessage(next.error);
          }
        } else {
          setErrorMessage(res?.error || 'Could not load Hardwood Breakdown NBA Studio.');
        }
      } catch (err: any) {
        setErrorMessage(err?.message || 'Could not load Hardwood Breakdown NBA Studio.');
      } finally {
        setLoading(false);
      }
    },
    [api, selectedEpisodeId, hydrateFromEpisode],
  );

  useEffect(() => {
    void refreshState(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentEpisode = useMemo<NbaEpisodeSummary | null>(() => {
    if (!studioState || studioState.episodes.length === 0) return null;
    return (
      studioState.episodes.find((ep) => ep.episodeId === selectedEpisodeId) ??
      studioState.episodes[0]
    );
  }, [studioState, selectedEpisodeId]);

  const rigsReadyCount = useMemo(
    () => (studioState?.rigs ?? []).filter((r) => r.present).length,
    [studioState],
  );
  const totalRigsCount = studioState?.rigs.length ?? 7;

  const cameoRigPresent = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const r of studioState?.rigs ?? []) {
      if (r.kind === 'cameo') map.set(r.id, r.present);
    }
    return map;
  }, [studioState]);

  const handleEpisodeChange = useCallback(
    (episodeId: string) => {
      setSelectedEpisodeId(episodeId);
      setErrorMessage('');
      setStatusMessage('');
      const found = studioState?.episodes.find((ep) => ep.episodeId === episodeId);
      if (found) hydrateFromEpisode(found);
    },
    [studioState, hydrateFromEpisode],
  );

  const toggleCameo = useCallback((id: NbaCameoId) => {
    setActiveCameos((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }, []);

  const updateSlotOverride = useCallback(
    (slotId: string, patch: Partial<NbaSlotOverlayOverride>) => {
      setSlotOverrides((prev) => ({
        ...prev,
        [slotId]: { ...(prev[slotId] ?? {}), ...patch },
      }));
    },
    [],
  );

  const handleUploadSlotClip = useCallback(
    async (slot: NbaClipSlot) => {
      if (!currentEpisode) return;
      if (typeof api?.pickVideoFile !== 'function') {
        setErrorMessage('Native video file picker is unavailable in this window.');
        return;
      }

      setBusySlotId(slot.slotId);
      setErrorMessage('');
      setStatusMessage('');
      try {
        const pick = await api.pickVideoFile();
        if (!pick || pick.cancelled || !pick.filePath) {
          if (pick && !pick.cancelled && pick.error) {
            setErrorMessage(pick.error);
          }
          return;
        }

        const assign = await api.nbaStudioAssignClip?.({
          episodeId: currentEpisode.episodeId,
          slotId: slot.slotId,
          sourceVideoPath: pick.filePath,
        });

        if (assign?.ok) {
          setStatusMessage(
            `Uploaded clip for "${slot.label}" (${formatBytes(assign.slot?.sizeBytes)}).`,
          );
          await refreshState(true);
        } else {
          setErrorMessage(assign?.error || `Could not assign clip to ${slot.slotId}.`);
        }
      } catch (err: any) {
        setErrorMessage(err?.message || 'Clip upload failed.');
      } finally {
        setBusySlotId(null);
      }
    },
    [api, currentEpisode, refreshState],
  );

  const handleRemoveSlotClip = useCallback(
    async (slot: NbaClipSlot) => {
      if (!currentEpisode) return;
      setBusySlotId(slot.slotId);
      setErrorMessage('');
      setStatusMessage('');
      try {
        const res = await api?.nbaStudioRemoveClip?.({
          episodeId: currentEpisode.episodeId,
          slotId: slot.slotId,
        });
        if (res?.ok) {
          setStatusMessage(`Removed clip for "${slot.label}".`);
          await refreshState(true);
        } else {
          setErrorMessage(res?.error || `Could not remove clip for ${slot.slotId}.`);
        }
      } catch (err: any) {
        setErrorMessage(err?.message || 'Could not remove clip.');
      } finally {
        setBusySlotId(null);
      }
    },
    [api, currentEpisode, refreshState],
  );

  const handleQuickOverlay = useCallback(
    async (slot: NbaClipSlot) => {
      if (!currentEpisode) return;
      if (!slot.uploaded) {
        setErrorMessage(`Upload a clip for "${slot.label}" before running Quick Overlay.`);
        return;
      }

      setOverlayBusySlotId(slot.slotId);
      setErrorMessage('');
      setStatusMessage(`Stamping kinetic overlay onto "${slot.label}"…`);
      try {
        const ov = slotOverrides[slot.slotId] ?? {};
        const res = (await api?.nbaStudioQuickOverlay?.({
          episodeId: currentEpisode.episodeId,
          slotId: slot.slotId,
          headline: ov.headline ?? slot.defaultOverlay.headline,
          subline: ov.subline ?? slot.defaultOverlay.subline,
          badge: ov.badge ?? slot.defaultOverlay.badge,
          symbol: ov.symbol ?? slot.defaultOverlay.symbol,
          watermark: watermark.trim() || currentEpisode.watermark,
          enableHeadlines,
          enableSymbols,
        })) as NbaQuickOverlayResult | undefined;

        if (res?.ok && res.outputPath) {
          setLastQuickOverlay({ slotId: slot.slotId, outputPath: res.outputPath });
          setStatusMessage(`Quick Overlay ready for "${slot.label}"!`);
          await refreshState(true);
        } else {
          setStatusMessage('');
          setErrorMessage(res?.error || 'Quick overlay render failed.');
        }
      } catch (err: any) {
        setStatusMessage('');
        setErrorMessage(err?.message || 'Quick overlay render failed.');
      } finally {
        setOverlayBusySlotId(null);
      }
    },
    [
      api,
      currentEpisode,
      slotOverrides,
      watermark,
      enableHeadlines,
      enableSymbols,
      refreshState,
    ],
  );

  const handleRenderEpisode = useCallback(async () => {
    if (!currentEpisode) return;
    setRenderingEpisode(true);
    setErrorMessage('');
    setLastRender(null);
    setStatusMessage(
      `Rendering 3D Episode "${currentEpisode.title}" on ${selectedSet.replace(/_/g, ' ')}…`,
    );
    try {
      const res = (await api?.nbaStudioRenderEpisode?.({
        episodeId: currentEpisode.episodeId,
        setId: selectedSet,
        cameos: activeCameos,
        watermark: watermark.trim() || currentEpisode.watermark,
        enableHeadlines,
        enableSymbols,
        badgeStyle,
        slotOverrides,
        renderShorts: true,
      })) as NbaRenderResult | undefined;

      if (res?.ok) {
        setLastRender(res);
        setStatusMessage(
          res.outputPath
            ? `3D Episode rendered successfully!`
            : '3D Episode producer finished successfully!',
        );
        await refreshState(true);
      } else {
        setStatusMessage('');
        setErrorMessage(res?.error || '3D Episode render failed.');
      }
    } catch (err: any) {
      setStatusMessage('');
      setErrorMessage(err?.message || '3D Episode render failed.');
    } finally {
      setRenderingEpisode(false);
    }
  }, [
    api,
    currentEpisode,
    selectedSet,
    activeCameos,
    watermark,
    enableHeadlines,
    enableSymbols,
    badgeStyle,
    slotOverrides,
    refreshState,
  ]);

  const handleOpenOutputFolder = useCallback(async () => {
    setErrorMessage('');
    try {
      const res = await api?.nbaStudioOpenOutputFolder?.();
      if (!res?.ok && res?.error) {
        setErrorMessage(res.error);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Could not open output folder.');
    }
  }, [api]);

  const handleGenerateTodayLiveShow = useCallback(async () => {
    setStudioApiBusy(true);
    setErrorMessage('');
    setStatusMessage("Fetching live NBA slate & generating today's Hardwood Breakdown show…");
    try {
      const res = await api?.nbaStudioGenerateToday?.({
        intensity: 'youtube',
        allowFixtureFallback: true,
      });
      if (res?.ok) {
        setStatusMessage(res.summary || `Generated live NBA episode (${res.episodeId || 'ready'})!`);
        await refreshState(true);
      } else {
        setStatusMessage('');
        setErrorMessage(res?.error || "Could not generate today's NBA show. Is start_studio.bat running?");
      }
    } catch (err: any) {
      setStatusMessage('');
      setErrorMessage(err?.message || "Failed to generate today's NBA show.");
    } finally {
      setStudioApiBusy(false);
    }
  }, [api, refreshState]);

  const handleOpenFullDashboard = useCallback(async () => {
    setErrorMessage('');
    try {
      const res = await api?.nbaStudioOpenDashboard?.();
      if (res?.ok) {
        setStatusMessage(`Opened Full NBA Studio Dashboard (${res.url || 'http://127.0.0.1:8787'}).`);
      } else if (res?.error) {
        setErrorMessage(res.error);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Could not open Full Studio Dashboard.');
    }
  }, [api]);

  const handleRunStudioCommand = useCallback(
    async (cmdText: string) => {
      const cleaned = cmdText.trim();
      if (!cleaned) return;
      setStudioApiBusy(true);
      setErrorMessage('');
      setStatusMessage(`Running Studio command: "${cleaned}"…`);
      try {
        const res = await api?.nbaStudioCommand?.(cleaned, {
          episodeId: currentEpisode?.episodeId,
        });
        if (res?.ok) {
          setStatusMessage(res.summary || `Studio command "${cleaned}" completed.`);
          await refreshState(true);
        } else {
          setStatusMessage('');
          setErrorMessage(res?.error || `Studio command failed: "${cleaned}"`);
        }
      } catch (err: any) {
        setStatusMessage('');
        setErrorMessage(err?.message || 'Studio command request failed.');
      } finally {
        setStudioApiBusy(false);
      }
    },
    [api, currentEpisode, refreshState],
  );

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

  const handleRevealFile = useCallback(
    async (filePath: string) => {
      try {
        await api?.showInFolder?.(filePath);
      } catch {
        /* ignore */
      }
    },
    [api],
  );

  const isAnyBusy = renderingEpisode || studioApiBusy || busySlotId !== null || overlayBusySlotId !== null;

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '6px 9px',
    borderRadius: 6,
    border: '1px solid rgba(251, 146, 60, 0.24)',
    background: 'rgba(15, 23, 42, 0.72)',
    color: 'var(--text-primary, #f8fafc)',
    fontSize: '0.75rem',
    boxSizing: 'border-box',
  };

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: '0.67rem',
    color: '#fdba74',
    marginBottom: 3,
    fontWeight: 700,
    letterSpacing: '0.03em',
    textTransform: 'uppercase',
  };

  return (
    <section
      aria-label="Hardwood Breakdown NBA 3D Studio"
      style={{
        marginTop: compact ? 8 : 12,
        padding: compact ? 10 : '15px 16px',
        background:
          'linear-gradient(140deg, rgba(234, 88, 12, 0.14) 0%, rgba(15, 23, 42, 0.82) 55%, rgba(245, 158, 11, 0.10) 100%)',
        borderRadius: 12,
        border: '1px solid rgba(251, 146, 60, 0.36)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.22)',
      }}
    >
      {/* Header Row */}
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
          <span
            style={{
              fontSize: compact ? '0.88rem' : '0.98rem',
              fontWeight: 800,
              letterSpacing: '0.01em',
              color: '#fff7ed',
            }}
          >
            🏀 Hardwood Breakdown · NBA 3D Studio
          </span>
          {/* Show Bible Pill */}
          <span
            title={currentEpisode?.showNarrative || NBA_SHOW_BIBLE_PILL}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 9px',
              borderRadius: 999,
              fontSize: '0.66rem',
              fontWeight: 800,
              background:
                'linear-gradient(90deg, rgba(245, 158, 11, 0.24), rgba(234, 88, 12, 0.26))',
              color: '#fde68a',
              border: '1px solid rgba(251, 191, 36, 0.48)',
            }}
          >
            {studioState?.showBiblePill || NBA_SHOW_BIBLE_PILL}
          </span>
          {/* 3D Rigs Status Badge */}
          <span
            style={{
              padding: '2px 7px',
              borderRadius: 999,
              fontSize: '0.64rem',
              fontWeight: 700,
              background:
                rigsReadyCount === totalRigsCount
                  ? 'rgba(16, 185, 129, 0.18)'
                  : 'rgba(245, 158, 11, 0.16)',
              color: rigsReadyCount === totalRigsCount ? '#34d399' : '#fbbf24',
              border: `1px solid ${rigsReadyCount === totalRigsCount ? 'rgba(52, 211, 153, 0.35)' : 'rgba(251, 191, 36, 0.35)'}`,
            }}
          >
            ● {rigsReadyCount}/{totalRigsCount} 3D Rigs
          </span>
        </div>

        <button
          type="button"
          className="ms-btn"
          style={{ padding: '3px 9px', fontSize: '0.7rem' }}
          disabled={loading || isAnyBusy}
          onClick={() => void refreshState(true)}
          title="Rescan episodes, uploaded clips, and 3D rigs"
        >
          {loading ? 'Loading…' : '↻ Refresh'}
        </button>
      </div>

      {/* Episode Selector + 3D Studio / Stadium Set */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 10,
          marginTop: 12,
        }}
      >
        <div>
          <label style={labelStyle} htmlFor="nba-episode-select">
            Episode Manifest
          </label>
          <select
            id="nba-episode-select"
            value={currentEpisode?.episodeId || ''}
            onChange={(e) => handleEpisodeChange(e.target.value)}
            disabled={isAnyBusy || !studioState?.episodes.length}
            style={inputStyle}
          >
            {studioState?.episodes.length ? (
              studioState.episodes.map((ep) => (
                <option key={ep.episodeId} value={ep.episodeId}>
                  {ep.shortId.toUpperCase()} {ep.weekLabel ? `(${ep.weekLabel})` : ''} — {ep.title}
                </option>
              ))
            ) : (
              <option value="">No episodes found in episodes/*.json</option>
            )}
          </select>
        </div>

        <div>
          <label style={labelStyle} htmlFor="nba-set-select">
            3D Broadcast Set / NBA Stadium
          </label>
          <select
            id="nba-set-select"
            value={selectedSet}
            onChange={(e) => setSelectedSet(e.target.value as NbaSetId)}
            disabled={isAnyBusy}
            style={inputStyle}
          >
            {NBA_SET_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label} — {opt.subtitle}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Recurring 3D Cameo Toggle Chips */}
      <div style={{ marginTop: 11 }}>
        <div style={labelStyle}>Recurring 3D Cameos (Toggle Active Roster)</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {NBA_CAMEO_OPTIONS.map((cameo) => {
            const active = activeCameos.includes(cameo.id);
            const hasRig = cameoRigPresent.get(cameo.id) !== false;
            return (
              <button
                key={cameo.id}
                type="button"
                disabled={isAnyBusy}
                onClick={() => toggleCameo(cameo.id)}
                title={
                  hasRig
                    ? `${cameo.label} 3D rig ready (${cameo.rigFile})`
                    : `${cameo.rigFile} not found in rigs_3d/`
                }
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '4px 10px',
                  borderRadius: 999,
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  cursor: isAnyBusy ? 'not-allowed' : 'pointer',
                  transition: 'all 120ms ease',
                  background: active
                    ? 'linear-gradient(135deg, rgba(234, 88, 12, 0.34), rgba(245, 158, 11, 0.28))'
                    : 'rgba(15, 23, 42, 0.52)',
                  color: active ? '#fff7ed' : '#94a3b8',
                  border: active
                    ? '1px solid rgba(251, 146, 60, 0.75)'
                    : '1px solid rgba(148, 163, 184, 0.24)',
                }}
              >
                <span>{cameo.emoji}</span>
                <span>{cameo.label}</span>
                <span
                  style={{
                    fontSize: '0.58rem',
                    color: active ? '#34d399' : '#64748b',
                  }}
                >
                  {active ? 'ON' : 'OFF'}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Automatic Overlay Configuration Bar */}
      <div
        style={{
          marginTop: 11,
          padding: '9px 11px',
          borderRadius: 8,
          background: 'rgba(15, 23, 42, 0.56)',
          border: '1px solid rgba(255, 255, 255, 0.09)',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: 10,
          alignItems: 'end',
        }}
      >
        <div>
          <label style={labelStyle} htmlFor="nba-watermark-input">
            Channel Watermark
          </label>
          <input
            id="nba-watermark-input"
            type="text"
            value={watermark}
            onChange={(e) => setWatermark(e.target.value)}
            placeholder="HARDWOOD BREAKDOWN"
            disabled={isAnyBusy}
            style={inputStyle}
          />
        </div>

        <div>
          <label style={labelStyle} htmlFor="nba-badge-style">
            Badge Style
          </label>
          <select
            id="nba-badge-style"
            value={badgeStyle}
            onChange={(e) => setBadgeStyle(e.target.value as NbaBadgeStyle)}
            disabled={isAnyBusy}
            style={inputStyle}
          >
            {NBA_BADGE_STYLE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            paddingBottom: 4,
            fontSize: '0.73rem',
            color: '#f1f5f9',
          }}
        >
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={enableHeadlines}
              disabled={isAnyBusy}
              onChange={(e) => setEnableHeadlines(e.target.checked)}
            />
            Kinetic Headlines
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={enableSymbols}
              disabled={isAnyBusy}
              onChange={(e) => setEnableSymbols(e.target.checked)}
            />
            Graphic Symbols
          </label>
        </div>
      </div>

      {/* Clip Upload Slots List */}
      {currentEpisode && (
        <div style={{ marginTop: 12 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              marginBottom: 6,
            }}
          >
            <span style={labelStyle}>
              NBA Clip Upload Slots ({currentEpisode.uploadedCount} / {currentEpisode.totalSlots}{' '}
              Uploaded)
            </span>
            <span style={{ fontSize: '0.67rem', color: '#94a3b8' }}>
              Keep cuts 4–7s · saved to {currentEpisode.shortId}_clips/
            </span>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
              maxHeight: compact ? 280 : 380,
              overflowY: 'auto',
              paddingRight: 2,
            }}
          >
            {currentEpisode.clipSlots.map((slot) => {
              const override = slotOverrides[slot.slotId] ?? {};
              const activeHeadline = override.headline ?? slot.defaultOverlay.headline;
              const activeSubline = override.subline ?? slot.defaultOverlay.subline;
              const activeBadge = override.badge ?? slot.defaultOverlay.badge;
              const activeSymbol = override.symbol ?? slot.defaultOverlay.symbol;
              const isEditing = editingSlotId === slot.slotId;
              const slotBusy = busySlotId === slot.slotId;
              const overlayBusy = overlayBusySlotId === slot.slotId;

              return (
                <div
                  key={slot.slotId}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: slot.uploaded
                      ? 'rgba(16, 185, 129, 0.08)'
                      : 'rgba(15, 23, 42, 0.52)',
                    border: slot.uploaded
                      ? '1px solid rgba(52, 211, 153, 0.34)'
                      : '1px solid rgba(255, 255, 255, 0.09)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#f8fafc' }}>
                          {slot.label}
                        </span>
                        <code
                          style={{
                            fontSize: '0.64rem',
                            padding: '1px 5px',
                            borderRadius: 4,
                            background: 'rgba(255, 255, 255, 0.07)',
                            color: '#cbd5e1',
                          }}
                        >
                          {slot.slotId}.mp4
                        </code>
                        <span
                          style={{
                            padding: '1px 7px',
                            borderRadius: 999,
                            fontSize: '0.62rem',
                            fontWeight: 700,
                            background: slot.uploaded
                              ? 'rgba(16, 185, 129, 0.22)'
                              : 'rgba(245, 158, 11, 0.16)',
                            color: slot.uploaded ? '#34d399' : '#fbbf24',
                          }}
                        >
                          {slot.uploaded
                            ? `✓ Uploaded (${formatBytes(slot.sizeBytes)})`
                            : '○ Clip Needed'}
                        </span>
                      </div>

                      {slot.needed && (
                        <div
                          style={{
                            fontSize: '0.7rem',
                            color: '#cbd5e1',
                            marginTop: 3,
                            lineHeight: 1.35,
                          }}
                        >
                          Cut: {slot.needed}
                        </div>
                      )}

                      {/* Auto-overlay preview tag */}
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          flexWrap: 'wrap',
                          marginTop: 4,
                          fontSize: '0.66rem',
                          color: '#fdba74',
                        }}
                      >
                        {enableSymbols && <span>{getNbaSymbolEmoji(activeSymbol)}</span>}
                        {activeBadge && (
                          <span
                            style={{
                              padding: '0 5px',
                              borderRadius: 4,
                              background: 'rgba(234, 88, 12, 0.28)',
                              color: '#fed7aa',
                              fontWeight: 700,
                            }}
                          >
                            {activeBadge}
                          </span>
                        )}
                        {enableHeadlines && activeHeadline && (
                          <span style={{ color: '#e2e8f0', fontWeight: 600 }}>
                            {activeHeadline}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Slot Action Buttons */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className={`ms-btn ${slot.uploaded ? '' : 'ms-btn--primary'}`}
                        style={{ padding: '4px 9px', fontSize: '0.7rem', fontWeight: 700 }}
                        disabled={isAnyBusy}
                        onClick={() => void handleUploadSlotClip(slot)}
                      >
                        {slotBusy
                          ? 'Uploading…'
                          : slot.uploaded
                            ? '↻ Replace Clip'
                            : '📂 Upload Clip'}
                      </button>

                      <button
                        type="button"
                        className="ms-btn"
                        style={{ padding: '4px 9px', fontSize: '0.7rem' }}
                        disabled={isAnyBusy || !slot.uploaded}
                        onClick={() => void handleQuickOverlay(slot)}
                        title={
                          slot.uploaded
                            ? 'Stamp kinetic text, graphic symbol, badge & watermark onto this clip now'
                            : 'Upload a clip first to test Quick Overlay'
                        }
                      >
                        {overlayBusy ? 'Stamping…' : '✨ Quick Overlay'}
                      </button>

                      <button
                        type="button"
                        className="ms-btn"
                        style={{ padding: '4px 7px', fontSize: '0.68rem' }}
                        disabled={isAnyBusy}
                        onClick={() => setEditingSlotId(isEditing ? null : slot.slotId)}
                        title="Customize overlay text & symbol for this slot"
                      >
                        {isEditing ? 'Done' : '✎ Text'}
                      </button>

                      {slot.uploaded && (
                        <button
                          type="button"
                          className="ms-btn"
                          style={{ padding: '4px 7px', fontSize: '0.68rem', color: '#fca5a5' }}
                          disabled={isAnyBusy}
                          onClick={() => void handleRemoveSlotClip(slot)}
                          title="Remove uploaded clip from this slot"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Expandable Per-Slot Overlay Editor */}
                  {isEditing && (
                    <div
                      style={{
                        marginTop: 8,
                        paddingTop: 8,
                        borderTop: '1px solid rgba(255, 255, 255, 0.08)',
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                        gap: 7,
                      }}
                    >
                      <div>
                        <label style={labelStyle}>Headline</label>
                        <input
                          type="text"
                          value={activeHeadline}
                          onChange={(e) =>
                            updateSlotOverride(slot.slotId, { headline: e.target.value })
                          }
                          style={inputStyle}
                        />
                      </div>
                      <div>
                        <label style={labelStyle}>Subline</label>
                        <input
                          type="text"
                          value={activeSubline}
                          onChange={(e) =>
                            updateSlotOverride(slot.slotId, { subline: e.target.value })
                          }
                          style={inputStyle}
                        />
                      </div>
                      <div>
                        <label style={labelStyle}>Badge</label>
                        <input
                          type="text"
                          value={activeBadge}
                          onChange={(e) =>
                            updateSlotOverride(slot.slotId, { badge: e.target.value })
                          }
                          style={inputStyle}
                        />
                      </div>
                      <div>
                        <label style={labelStyle}>Graphic Symbol</label>
                        <select
                          value={activeSymbol}
                          onChange={(e) =>
                            updateSlotOverride(slot.slotId, {
                              symbol: e.target.value as NbaSymbolId,
                            })
                          }
                          style={inputStyle}
                        >
                          {NBA_SYMBOL_OPTIONS.map((sym) => (
                            <option key={sym.id} value={sym.id}>
                              {sym.emoji} {sym.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Primary Action Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginTop: 13,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="ms-btn ms-btn--primary"
            style={{
              padding: '7px 14px',
              fontSize: '0.8rem',
              fontWeight: 800,
              background: 'linear-gradient(135deg, #f97316, #eab308)',
              borderColor: '#fde047',
              color: '#0f172a',
            }}
            disabled={isAnyBusy}
            onClick={() => void handleGenerateTodayLiveShow()}
          >
            {studioApiBusy ? '🏀 Generating Live Show…' : "🏀 Generate Today's Show (Live NBA)"}
          </button>

          <button
            type="button"
            className="ms-btn ms-btn--primary"
            style={{
              padding: '7px 16px',
              fontSize: '0.8rem',
              fontWeight: 800,
              background: 'linear-gradient(135deg, #ea580c, #d97706)',
              borderColor: '#fb923c',
              color: '#fff',
            }}
            disabled={isAnyBusy || !currentEpisode}
            onClick={() => void handleRenderEpisode()}
          >
            {renderingEpisode ? '🎬 Rendering 3D Episode…' : '🎬 Render 3D Episode'}
          </button>

          <button
            type="button"
            className="ms-btn"
            style={{ padding: '7px 12px', fontSize: '0.75rem', fontWeight: 700 }}
            onClick={() => void handleOpenFullDashboard()}
          >
            🌐 Open Full Studio Dashboard (localhost:8787)
          </button>

          <button
            type="button"
            className="ms-btn"
            style={{ padding: '7px 12px', fontSize: '0.75rem', fontWeight: 600 }}
            onClick={() => void handleOpenOutputFolder()}
          >
            📁 Open Output Folder
          </button>
        </div>

        {/* FastAPI Studio Natural-Language Command Bar */}
        <div
          style={{
            width: '100%',
            display: 'flex',
            gap: 6,
            marginTop: 6,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <input
            type="text"
            value={nlCommand}
            onChange={(e) => setNlCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && nlCommand.trim() && !isAnyBusy) {
                void handleRunStudioCommand(nlCommand);
              }
            }}
            placeholder='Ask NBA Studio: "Regenerate the opening joke", "Create five Shorts", "Show me outstanding copyright issues"'
            style={{ ...inputStyle, flex: 1, minWidth: 220 }}
          />
          <button
            type="button"
            className="ms-btn"
            style={{ padding: '6px 12px', fontSize: '0.74rem', fontWeight: 700 }}
            disabled={isAnyBusy || !nlCommand.trim()}
            onClick={() => void handleRunStudioCommand(nlCommand)}
          >
            🤖 Run Studio Command
          </button>
        </div>

        <span style={{ fontSize: '0.68rem', color: '#94a3b8' }}>
          {studioState?.producerReady
            ? '● Producer Script Ready'
            : '○ Waiting for produce_episode.py'}{' '}
          ·{' '}
          {studioState?.overlayEngineReady
            ? '● Overlay Engine Ready'
            : '○ Waiting for overlay_engine.py'}
        </span>
      </div>

      {/* Live Status / Quick Overlay / Error Banners */}
      {statusMessage && (
        <div
          role="status"
          style={{
            marginTop: 9,
            padding: '7px 10px',
            borderRadius: 7,
            background: 'rgba(16, 185, 129, 0.14)',
            border: '1px solid rgba(52, 211, 153, 0.35)',
            color: '#6ee7b7',
            fontSize: '0.73rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <span>{statusMessage}</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {lastRender?.outputPath && (
              <>
                <button
                  type="button"
                  className="ms-btn"
                  style={{ padding: '2px 8px', fontSize: '0.68rem' }}
                  onClick={() => void handleOpenFile(lastRender.outputPath!)}
                >
                  ▶ Play Episode
                </button>
                <button
                  type="button"
                  className="ms-btn"
                  style={{ padding: '2px 8px', fontSize: '0.68rem' }}
                  onClick={() => void handleRevealFile(lastRender.outputPath!)}
                >
                  📂 Reveal
                </button>
              </>
            )}
            {lastRender?.shortPath && (
              <button
                type="button"
                className="ms-btn"
                style={{ padding: '2px 8px', fontSize: '0.68rem' }}
                onClick={() => void handleOpenFile(lastRender.shortPath!)}
              >
                📱 Play Short
              </button>
            )}
            {lastQuickOverlay?.outputPath && (
              <>
                <button
                  type="button"
                  className="ms-btn"
                  style={{ padding: '2px 8px', fontSize: '0.68rem' }}
                  onClick={() => void handleOpenFile(lastQuickOverlay.outputPath)}
                >
                  ▶ Play Overlay
                </button>
                <button
                  type="button"
                  className="ms-btn"
                  style={{ padding: '2px 8px', fontSize: '0.68rem' }}
                  onClick={() => void handleRevealFile(lastQuickOverlay.outputPath)}
                >
                  📂 Reveal
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          style={{
            marginTop: 9,
            padding: '7px 10px',
            borderRadius: 7,
            background: 'rgba(239, 68, 68, 0.15)',
            border: '1px solid rgba(248, 113, 113, 0.38)',
            color: '#fca5a5',
            fontSize: '0.73rem',
          }}
        >
          {errorMessage}
        </div>
      )}

      {/* Rendered Outputs Quick List */}
      {studioState && studioState.renderedOutputs.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={labelStyle}>Recent NBA Studio Exports ({studioState.renderedOutputs.length})</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {studioState.renderedOutputs.slice(0, 5).map((item) => (
              <div
                key={item.path}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '5px 8px',
                  borderRadius: 6,
                  background: 'rgba(15, 23, 42, 0.48)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  fontSize: '0.71rem',
                }}
              >
                <span
                  style={{
                    color: '#e2e8f0',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  🎞️ {item.name}{' '}
                  <span style={{ color: '#94a3b8' }}>({formatBytes(item.sizeBytes)})</span>
                </span>
                <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="ms-btn"
                    style={{ padding: '2px 7px', fontSize: '0.66rem' }}
                    onClick={() => void handleOpenFile(item.path)}
                  >
                    ▶ Play
                  </button>
                  <button
                    type="button"
                    className="ms-btn"
                    style={{ padding: '2px 7px', fontSize: '0.66rem' }}
                    onClick={() => void handleRevealFile(item.path)}
                  >
                    📂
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

export default NbaStudioCard;
