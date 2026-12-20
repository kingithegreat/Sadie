/**
 * Shared, Electron-free types and pure FFmpeg filter / highlight helpers
 * for HomeBot's Viral Clip Studio.
 */

export type ClipFramingMode =
  | 'blurred_backdrop_9x16'
  | 'center_punch_9x16'
  | 'landscape_16x9';

export type ClipColorGrade =
  | 'cinematic_punch'
  | 'warm_amber'
  | 'high_contrast'
  | 'natural';

export interface ClipHighlight {
  id: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  score: number;
  reason: string;
}

export interface ClipRenderOptions {
  sourcePath: string;
  startSec: number;
  durationSec: number;
  title?: string;
  hookBannerText?: string;
  creditText?: string;
  framing?: ClipFramingMode;
  colorGrade?: ClipColorGrade;
  paceMultiplier?: number;
  dynamicZoom?: boolean;
  normalizeAudio?: boolean;
  commentaryAudioPath?: string;
  encoder?: 'auto' | 'nvenc' | 'cpu';
}

export interface BatchClipRenderOptions {
  sourcePath: string;
  maxClips?: number;
  targetClipSec?: number;
  framing?: ClipFramingMode;
  colorGrade?: ClipColorGrade;
  paceMultiplier?: number;
  dynamicZoom?: boolean;
  normalizeAudio?: boolean;
  hookBannerPrefix?: string;
  creditText?: string;
  encoder?: 'auto' | 'nvenc' | 'cpu';
}

export interface BatchClipRenderResult {
  clips: ClipExportRecord[];
  failedCount: number;
  errors: string[];
}

export interface ClipExportRecord {
  id: string;
  title: string;
  outputPath: string;
  sourcePath: string;
  durationSec: number;
  width: number;
  height: number;
  sizeBytes: number;
  framing: ClipFramingMode;
  createdAt: string;
}

export interface ClipStudioStatus {
  ffmpegReady: boolean;
  ytDlpReady: boolean;
  exportsDir: string;
  clipCount: number;
  recentClips: ClipExportRecord[];
}

export const CLIP_FRAMING_OPTIONS: ReadonlyArray<{
  id: ClipFramingMode;
  label: string;
  width: number;
  height: number;
}> = [
  { id: 'blurred_backdrop_9x16', label: 'Blurred Backdrop 9:16', width: 1080, height: 1920 },
  { id: 'center_punch_9x16', label: 'Center Punch 9:16', width: 1080, height: 1920 },
  { id: 'landscape_16x9', label: 'Widescreen 16:9', width: 1920, height: 1080 },
];

export const CLIP_COLOR_GRADE_OPTIONS: ReadonlyArray<{
  id: ClipColorGrade;
  label: string;
}> = [
  { id: 'cinematic_punch', label: 'Cinematic Punch' },
  { id: 'warm_amber', label: 'Warm Amber' },
  { id: 'high_contrast', label: 'High Contrast' },
  { id: 'natural', label: 'Natural' },
];

export const CLIP_PACE_OPTIONS = [1.0, 1.04, 1.08] as const;

export function getClipDimensions(framing: ClipFramingMode): { width: number; height: number } {
  if (framing === 'landscape_16x9') return { width: 1920, height: 1080 };
  return { width: 1080, height: 1920 };
}

export function clampPaceMultiplier(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1.0;
  return Math.round(Math.min(1.15, Math.max(1.0, value)) * 1000) / 1000;
}

/**
 * Escapes user-supplied text for safe embedding inside single-quoted
 * FFmpeg `drawtext=expansion=none:text='...'` expressions.
 */
export function escapeDrawtext(text: string): string {
  return String(text ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, '\u2019');
}

function colorGradeFilterFor(grade: ClipColorGrade): string | null {
  switch (grade) {
    case 'cinematic_punch':
      return 'eq=contrast=1.12:saturation=1.18:brightness=0.01,unsharp=5:5:0.5:5:5:0.0';
    case 'warm_amber':
      return 'eq=contrast=1.08:saturation=1.15:brightness=0.01,colorbalance=rs=0.08:gs=0.02:bs=-0.07';
    case 'high_contrast':
      return 'eq=contrast=1.22:saturation=1.10:brightness=-0.02,unsharp=5:5:0.7:5:5:0.0';
    case 'natural':
    default:
      return null;
  }
}

/**
 * Builds the transformative FFmpeg video filter graph (producing `[vout]`)
 * and audio tempo filter string for a clip render.
 */
export function buildClipFilterGraph(opts: {
  fontOption?: string;
  framing: ClipFramingMode;
  colorGrade: ClipColorGrade;
  paceMultiplier: number;
  dynamicZoom: boolean;
  hookBannerText?: string;
  creditText?: string;
  durationSec: number;
}): { videoFilter: string; audioTempoFilter: string } {
  const pace = clampPaceMultiplier(opts.paceMultiplier);
  const { width, height } = getClipDimensions(opts.framing);
  const safeDuration = Math.max(1, Number.isFinite(opts.durationSec) ? opts.durationSec : 15);
  const effectiveDuration = Math.max(1, safeDuration / pace);

  const preSteps: string[] = [];
  if (pace > 1.0005) {
    preSteps.push(`setpts=PTS/${pace.toFixed(3)}`);
  }

  const postSteps: string[] = [];

  if (opts.dynamicZoom) {
    // Subtle 4% progressive push-in across the clip without dropping video fps.
    const durStr = effectiveDuration.toFixed(2);
    postSteps.push(
      `scale=w='trunc(${width}*(1+0.04*min(t/${durStr},1))/2)*2':h='trunc(${height}*(1+0.04*min(t/${durStr},1))/2)*2':eval=frame`,
      `crop=${width}:${height}:(iw-${width})/2:(ih-${height})/2`,
    );
  }

  const gradeFilter = colorGradeFilterFor(opts.colorGrade);
  if (gradeFilter) {
    postSteps.push(gradeFilter);
  }

  const hookText = opts.hookBannerText ? escapeDrawtext(opts.hookBannerText) : '';
  if (hookText) {
    const isVertical = opts.framing !== 'landscape_16x9';
    const fontSize = isVertical ? 44 : 40;
    const yPos = isVertical ? 150 : 64;
    postSteps.push(
      `drawtext=expansion=none:text='${hookText}'${opts.fontOption ?? ''}:fontcolor=white:fontsize=${fontSize}:x=(w-text_w)/2:y=${yPos}:box=1:boxcolor=black@0.68:boxborderw=18:shadowcolor=black@0.6:shadowx=2:shadowy=2`,
    );
  }

  const creditText = opts.creditText ? escapeDrawtext(opts.creditText) : '';
  if (creditText) {
    const isVertical = opts.framing !== 'landscape_16x9';
    const fontSize = isVertical ? 26 : 24;
    const yMargin = isVertical ? 170 : 64;
    postSteps.push(
      `drawtext=expansion=none:text='${creditText}'${opts.fontOption ?? ''}:fontcolor=white@0.92:fontsize=${fontSize}:x=w-text_w-40:y=h-text_h-${yMargin}:box=1:boxcolor=black@0.52:boxborderw=10`,
    );
  }

  postSteps.push('setsar=1', 'format=yuv420p');

  let videoFilter: string;

  if (opts.framing === 'blurred_backdrop_9x16') {
    const preChain = preSteps.length > 0 ? `${preSteps.join(',')},` : '';
    const postChain = postSteps.join(',');
    videoFilter = [
      `[0:v]${preChain}split=2[bg_in][fg_in]`,
      `[bg_in]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},boxblur=24:4,eq=brightness=-0.08[bg]`,
      `[fg_in]scale=${width}:${height}:force_original_aspect_ratio=decrease[fg]`,
      `[bg][fg]overlay=(W-w)/2:(H-h)/2:shortest=1,${postChain}[vout]`,
    ].join(';');
  } else if (opts.framing === 'center_punch_9x16') {
    const steps = [
      ...preSteps,
      `scale=${width}:${height}:force_original_aspect_ratio=increase`,
      `crop=${width}:${height}`,
      ...postSteps,
    ];
    videoFilter = `[0:v]${steps.join(',')}[vout]`;
  } else {
    const steps = [
      ...preSteps,
      `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`,
      ...postSteps,
    ];
    videoFilter = `[0:v]${steps.join(',')}[vout]`;
  }

  const audioTempoFilter = pace > 1.0005 ? `atempo=${pace.toFixed(3)}` : '';

  return { videoFilter, audioTempoFilter };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Deterministically picks the highest-energy non-overlapping highlight windows.
 * Always produces well-spaced candidate windows even when scene changes or RMS
 * peaks are sparse or absent.
 */
export function pickHighlightWindows(params: {
  totalDurationSec: number;
  sceneTimestamps: number[];
  rmsPeaks: Array<{ sec: number; db: number }>;
  targetClipSec?: number;
  maxClips?: number;
}): ClipHighlight[] {
  const total = params.totalDurationSec;
  if (!Number.isFinite(total) || total <= 0) return [];

  const requestedLen = params.targetClipSec ?? 30;
  const clipLen = round2(
    Math.min(total, Math.max(Math.min(5, total), Math.min(180, requestedLen))),
  );
  const maxClips = Math.max(1, Math.min(12, Math.floor(params.maxClips ?? 5)));
  const maxStart = Math.max(0, total - clipLen);

  const scenes = (params.sceneTimestamps || [])
    .filter((t) => Number.isFinite(t) && t >= 0 && t <= total)
    .sort((a, b) => a - b);

  const peaks = (params.rmsPeaks || [])
    .filter((p) => p && Number.isFinite(p.sec) && Number.isFinite(p.db) && p.sec >= 0 && p.sec <= total)
    .sort((a, b) => a.sec - b.sec);

  // Collect candidate start timestamps from scene cuts, audio peaks, and an even grid fallback.
  const rawStarts: number[] = [];

  for (const ts of scenes) {
    rawStarts.push(Math.min(maxStart, Math.max(0, ts - 1.5)));
  }

  for (const peak of peaks) {
    if (peak.db > -40) {
      rawStarts.push(Math.min(maxStart, Math.max(0, peak.sec - 2.0)));
    }
  }

  // Always seed evenly-spaced fallback anchors so sparse/static videos still get smart windows.
  const gridSlots = Math.max(maxClips, Math.min(16, Math.ceil(total / Math.max(clipLen * 0.5, 5))));
  if (maxStart === 0) {
    rawStarts.push(0);
  } else {
    for (let i = 0; i < gridSlots; i++) {
      const ratio = gridSlots === 1 ? 0 : i / (gridSlots - 1);
      rawStarts.push(ratio * maxStart);
    }
  }

  // Deduplicate anchors within 0.75s so scoring stays crisp and deterministic.
  const sortedStarts = rawStarts
    .map((s) => round2(Math.min(maxStart, Math.max(0, s))))
    .sort((a, b) => a - b);

  const uniqueStarts: number[] = [];
  for (const s of sortedStarts) {
    if (uniqueStarts.length === 0 || s - uniqueStarts[uniqueStarts.length - 1] >= 0.75) {
      uniqueStarts.push(s);
    }
  }

  interface Candidate {
    startSec: number;
    endSec: number;
    durationSec: number;
    score: number;
    reason: string;
  }

  const candidates: Candidate[] = uniqueStarts.map((startSec) => {
    const endSec = round2(Math.min(total, startSec + clipLen));
    const durationSec = round2(endSec - startSec);

    const windowScenes = scenes.filter((t) => t >= startSec && t <= endSec);
    const windowPeaks = peaks.filter((p) => p.sec >= startSec && p.sec <= endSec);

    // Visual pacing score (0..45)
    const sceneCount = windowScenes.length;
    const sceneRate = durationSec > 0 ? sceneCount / durationSec : 0;
    const visualScore = Math.min(45, sceneCount * 7 + sceneRate * 25);

    // Audio energy score (0..45)
    let loudestDb = -60;
    let highPeakCount = 0;
    for (const p of windowPeaks) {
      if (p.db > loudestDb) loudestDb = p.db;
      if (p.db >= -20) highPeakCount++;
    }
    const normalizedLoudness = windowPeaks.length > 0
      ? Math.max(0, Math.min(1, (loudestDb + 50) / 45))
      : 0;
    const audioScore = Math.min(45, normalizedLoudness * 33 + Math.min(12, highPeakCount * 4));

    // Positional hook / narrative pacing bonus (0..10)
    const midpointRatio = total > 0 ? (startSec + durationSec / 2) / total : 0;
    let positionBonus = 5;
    if (startSec <= 2) {
      positionBonus = 8; // Opening hook
    } else if (midpointRatio >= 0.2 && midpointRatio <= 0.78) {
      positionBonus = 7; // Core climax region
    } else if (midpointRatio > 0.88) {
      positionBonus = 3; // Often outro/credits
    }

    const score = round2(Math.min(100, Math.max(10, visualScore + audioScore + positionBonus)));

    let reason: string;
    if (highPeakCount > 0 && sceneCount >= 2) {
      reason = `High-energy climax (${loudestDb.toFixed(1)} dB) with ${sceneCount} scene transitions`;
    } else if (highPeakCount > 0) {
      reason = `Strong audio peak (${loudestDb.toFixed(1)} dB)`;
    } else if (sceneCount >= 2) {
      reason = `Fast visual pacing (${sceneCount} scene cuts)`;
    } else if (sceneCount === 1) {
      reason = 'Visual transition moment';
    } else if (startSec <= 2) {
      reason = 'Opening hook segment';
    } else {
      reason = 'Well-spaced candidate highlight';
    }

    return { startSec, endSec, durationSec, score, reason };
  });

  // Deterministic ranking: highest score first, then earliest startSec.
  candidates.sort((a, b) => (b.score - a.score) || (a.startSec - b.startSec));

  const selected: Candidate[] = [];
  for (const cand of candidates) {
    if (selected.length >= maxClips) break;
    const overlaps = selected.some(
      (s) => cand.startSec < s.endSec - 0.01 && cand.endSec > s.startSec + 0.01,
    );
    if (!overlaps) {
      selected.push(cand);
    }
  }

  return selected.map((c, idx) => ({
    id: `hl-${idx + 1}`,
    startSec: c.startSec,
    endSec: c.endSec,
    durationSec: c.durationSec,
    score: c.score,
    reason: c.reason,
  }));
}
