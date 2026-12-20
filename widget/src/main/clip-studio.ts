/**
 * HomeBot Viral Clip Studio — Main-process engine.
 *
 * Detects high-energy moments in local videos, optionally ingests trending
 * source videos via yt-dlp when installed, renders transformative vertical
 * (9:16 1080x1920) or widescreen (16:9 1920x1080) clips with HomeBot's
 * managed FFmpeg (NVENC auto with libx264 fallback), verifies every render
 * via `inspectRender`, and indexes exports cleanly on disk.
 */

import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { drawtextFontOption, findFfmpeg } from './ffmpeg-resolver';
import { findManagedFfmpeg } from './ffmpeg-setup';
import { inspectRender } from './modules/bundled/studio-inspection';
import { resolveWithinHome } from './utils/path-guard';
import type { ProgressFn } from './binary-download';
import {
  findManagedYtDlp,
  installManagedYtDlp,
  type YtDlpInstallResult,
  type YtDlpSetupProgress,
} from './ytdlp-setup';
import {
  buildClipFilterGraph,
  clampPaceMultiplier,
  getClipDimensions,
  pickHighlightWindows,
  type BatchClipRenderOptions,
  type BatchClipRenderResult,
  type ClipColorGrade,
  type ClipExportRecord,
  type ClipFramingMode,
  type ClipHighlight,
  type ClipRenderOptions,
  type ClipStudioStatus,
} from '../shared/clip-studio';

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.avi', '.mkv', '.wmv', '.m4v']);
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac']);
const HIGHLIGHT_SCAN_TIMEOUT_MS = 45_000;
const RENDER_TIMEOUT_MS = 300_000;
const YTDLP_TIMEOUT_MS = 180_000;
const MAX_INDEX_RECORDS = 200;

function getUserDataDir(): string {
  try {
    // Lazily required so Jest runs without Electron.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') {
      return app.getPath('userData');
    }
  } catch {
    // Headless / Jest fallback below.
  }
  return path.join(process.env.APPDATA || os.homedir(), 'HomeBot');
}

function getClipsRootDir(): string {
  const override = process.env.HOMEBOT_CLIPS_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(getUserDataDir(), 'clips');
}

export function getClipExportsDir(): string {
  return path.join(getClipsRootDir(), 'exports');
}

export function getClipSourcesDir(): string {
  return path.join(getClipsRootDir(), 'sources');
}

function getExportsIndexPath(): string {
  return path.join(getClipExportsDir(), 'index.json');
}

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function runExec(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: boolean; code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const out = String(stdout ?? '');
        const errOut = String(stderr ?? '');
        if (!err) {
          resolve({ ok: true, code: 0, stdout: out, stderr: errOut, timedOut: false });
          return;
        }
        const anyErr = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
        const timedOut = !!anyErr.killed;
        const code = typeof anyErr.code === 'number' ? anyErr.code : null;
        resolve({ ok: false, code, stdout: out, stderr: errOut, timedOut });
      },
    );
  });
}

async function resolveClipFfmpeg(): Promise<string | null> {
  return findFfmpeg(findManagedFfmpeg());
}

export async function findYtDlpBinary(): Promise<string | null> {
  const managed = findManagedYtDlp();
  const userData = getUserDataDir();
  const candidates = [
    managed,
    path.join(userData, 'tools', 'yt-dlp.exe'),
    path.join(userData, 'tools', 'yt-dlp'),
    'yt-dlp',
  ].filter((c): c is string => Boolean(c));

  const seen = new Set<string>();
  for (const bin of candidates) {
    const key = process.platform === 'win32' ? bin.toLowerCase() : bin;
    if (seen.has(key)) continue;
    seen.add(key);
    if (bin !== 'yt-dlp' && !fs.existsSync(bin)) continue;
    const probe = await runExec(bin, ['--version'], 5_000);
    if (probe.ok) return bin;
  }
  return null;
}

/**
 * Installs HomeBot's managed yt-dlp binary into `<userData>/tools` and verifies
 * it executes `--version`.
 */
export async function installClipYtDlp(
  onProgress?: ProgressFn<YtDlpSetupProgress>,
): Promise<YtDlpInstallResult> {
  return installManagedYtDlp(onProgress);
}

function slugify(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'viral-short';
}

function readExportsIndex(): ClipExportRecord[] {
  const indexPath = getExportsIndexPath();
  if (!fs.existsSync(indexPath)) return [];
  try {
    const raw = fs.readFileSync(indexPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ClipExportRecord =>
        !!item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.outputPath === 'string',
    );
  } catch {
    return [];
  }
}

function writeExportsIndex(records: ClipExportRecord[]): void {
  const dir = getClipExportsDir();
  ensureDir(dir);
  const indexPath = getExportsIndexPath();
  fs.writeFileSync(indexPath, JSON.stringify(records.slice(0, MAX_INDEX_RECORDS), null, 2), 'utf8');
}

/**
 * Returns all exported clip records whose video files still exist on disk.
 */
export function listExportedClips(): ClipExportRecord[] {
  const records = readExportsIndex();
  const live = records.filter((rec) => {
    try {
      return fs.existsSync(rec.outputPath) && fs.statSync(rec.outputPath).size > 0;
    } catch {
      return false;
    }
  });

  if (live.length !== records.length) {
    try {
      writeExportsIndex(live);
    } catch {
      // Best-effort cleanup of stale index entries.
    }
  }
  return live;
}

/**
 * Reports readiness of FFmpeg and yt-dlp along with recent exported clips.
 */
export async function getClipStudioStatus(): Promise<ClipStudioStatus> {
  const [ffmpeg, ytDlp] = await Promise.all([resolveClipFfmpeg(), findYtDlpBinary()]);
  const exportsDir = getClipExportsDir();
  const clips = listExportedClips();
  return {
    ffmpegReady: !!ffmpeg,
    ytDlpReady: !!ytDlp,
    exportsDir,
    clipCount: clips.length,
    recentClips: clips.slice(0, 12),
  };
}

function parseSceneTimestamps(stderr: string): number[] {
  const timestamps: number[] = [];
  const regex = /pts_time:\s*([0-9]+(?:\.[0-9]+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(stderr)) !== null) {
    const sec = Number(match[1]);
    if (Number.isFinite(sec) && sec >= 0) {
      timestamps.push(sec);
    }
  }
  return timestamps;
}

function parseRmsPeaks(stdout: string): Array<{ sec: number; db: number }> {
  const peaks: Array<{ sec: number; db: number }> = [];
  let currentSec: number | null = null;
  let lastBucket = -1;

  for (const line of stdout.split(/\r?\n/)) {
    const ptsMatch = /pts_time:\s*([0-9]+(?:\.[0-9]+)?)/.exec(line);
    if (ptsMatch) {
      currentSec = Number(ptsMatch[1]);
      continue;
    }
    const rmsMatch = /RMS_level=\s*(-?[0-9]+(?:\.[0-9]+)?)/.exec(line);
    if (rmsMatch && currentSec !== null && Number.isFinite(currentSec)) {
      const db = Number(rmsMatch[1]);
      const bucket = Math.floor(currentSec);
      if (Number.isFinite(db) && db > -90 && bucket !== lastBucket) {
        peaks.push({ sec: Math.round(currentSec * 100) / 100, db });
        lastBucket = bucket;
      }
    }
  }
  return peaks;
}

/**
 * Probes a local video file and detects ranked non-overlapping highlight windows
 * using FFmpeg scene-transition detection and audio RMS energy peaks.
 */
export async function detectVideoHighlights(
  sourcePath: string,
  opts?: { targetClipSec?: number; maxClips?: number },
): Promise<ClipHighlight[]> {
  const boundary = resolveWithinHome(sourcePath);
  if ('error' in boundary) {
    throw new Error(boundary.error);
  }
  const resolvedPath = boundary.resolved;
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Source video not found: ${resolvedPath}`);
  }
  const ext = path.extname(resolvedPath).toLowerCase();
  if (!VIDEO_EXTENSIONS.has(ext)) {
    throw new Error(`Unsupported video format (${ext || 'unknown'}). Use .mp4, .mov, .webm, .mkv, .avi, or .wmv.`);
  }

  const ffmpeg = await resolveClipFfmpeg();
  if (!ffmpeg) {
    throw new Error('FFmpeg is not installed. Set up FFmpeg in Media Studio first.');
  }

  const facts = await inspectRender(ffmpeg, resolvedPath);
  if (!facts.hasVideo || facts.durationSeconds === null || facts.durationSeconds <= 0) {
    throw new Error('Could not read a valid video stream or duration from the source file.');
  }

  const scanArgs: string[] = [
    '-hide_banner',
    '-i',
    resolvedPath,
    '-vf',
    "select='gt(scene,0.32)',showinfo",
  ];

  if (facts.hasAudio) {
    scanArgs.push(
      '-af',
      'astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-',
    );
  } else {
    scanArgs.push('-an');
  }
  scanArgs.push('-f', 'null', '-');

  const scanRes = await runExec(ffmpeg, scanArgs, HIGHLIGHT_SCAN_TIMEOUT_MS);
  const sceneTimestamps = parseSceneTimestamps(scanRes.stderr);
  const rmsPeaks = facts.hasAudio ? parseRmsPeaks(scanRes.stdout) : [];

  return pickHighlightWindows({
    totalDurationSec: facts.durationSeconds,
    sceneTimestamps,
    rmsPeaks,
    targetClipSec: opts?.targetClipSec,
    maxClips: opts?.maxClips,
  });
}

/**
 * Downloads a trending source video into `<userData>/clips/sources` using yt-dlp
 * when available. Never crashes when yt-dlp is missing — returns a clear message.
 */
export async function fetchTrendingClipSource(
  url: string,
): Promise<{ ok: boolean; sourcePath?: string; title?: string; error?: string }> {
  const trimmed = String(url ?? '').trim();
  if (!/^https?:\/\/[^\s\u0000-\u001f]+$/i.test(trimmed)) {
    return { ok: false, error: 'Please enter a valid http:// or https:// video URL.' };
  }

  const ytDlp = await findYtDlpBinary();
  if (!ytDlp) {
    return {
      ok: false,
      error:
        'yt-dlp is not installed on this PC. Click "Install yt-dlp (1-Click)" in Clip Studio (or run clip_install_ytdlp), or pick a local video file instead.',
    };
  }

  const sourcesDir = getClipSourcesDir();
  ensureDir(sourcesDir);

  const ffmpeg = await resolveClipFfmpeg();
  const outputTemplate = path.join(sourcesDir, '%(title).60s-%(id)s.%(ext)s');
  const args = [
    '--no-playlist',
    '--no-warnings',
    '-f',
    'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
    '--merge-output-format',
    'mp4',
    '--print',
    'after_move:filepath',
    '-o',
    outputTemplate,
  ];

  if (ffmpeg && ffmpeg !== 'ffmpeg') {
    args.push('--ffmpeg-location', path.dirname(ffmpeg));
  }
  args.push('--', trimmed);

  const res = await runExec(ytDlp, args, YTDLP_TIMEOUT_MS);
  if (!res.ok) {
    const detail = (res.stderr || res.stdout).trim().slice(-320);
    return {
      ok: false,
      error: res.timedOut
        ? 'Download timed out. Try a shorter clip URL or use a local video file.'
        : `yt-dlp download failed: ${detail || 'unknown error'}`,
    };
  }

  const lines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const downloadedPath = lines[lines.length - 1];

  if (!downloadedPath || !fs.existsSync(downloadedPath)) {
    return { ok: false, error: 'Download completed, but the saved MP4 file could not be located.' };
  }

  const title = path.basename(downloadedPath, path.extname(downloadedPath));
  return { ok: true, sourcePath: downloadedPath, title };
}

/**
 * Renders a transformative vertical (9:16) or widescreen (16:9) short-form clip
 * with color grading, optional dynamic zoom, hook banner, attribution badge,
 * optional commentary voiceover mix, and -14 LUFS loudness mastering.
 * Automatically tries NVENC first when encoder is 'auto' | 'nvenc' and falls
 * back to CPU libx264 cleanly. Verifies every output with `inspectRender`.
 */
export async function renderTransformativeClip(
  opts: ClipRenderOptions,
): Promise<ClipExportRecord> {
  const sourceCheck = resolveWithinHome(opts.sourcePath);
  if ('error' in sourceCheck) {
    throw new Error(sourceCheck.error);
  }
  const resolvedSource = sourceCheck.resolved;
  if (!fs.existsSync(resolvedSource)) {
    throw new Error(`Source video not found: ${resolvedSource}`);
  }
  const sourceExt = path.extname(resolvedSource).toLowerCase();
  if (!VIDEO_EXTENSIONS.has(sourceExt)) {
    throw new Error(`Unsupported source video format (${sourceExt || 'unknown'}).`);
  }

  const startSec = Number(opts.startSec);
  const durationSec = Number(opts.durationSec);
  if (!Number.isFinite(startSec) || startSec < 0) {
    throw new Error('startSec must be a non-negative number.');
  }
  if (!Number.isFinite(durationSec) || durationSec < 5 || durationSec > 180) {
    throw new Error('durationSec must be between 5 and 180 seconds.');
  }

  let resolvedCommentary: string | null = null;
  if (opts.commentaryAudioPath && opts.commentaryAudioPath.trim().length > 0) {
    const commCheck = resolveWithinHome(opts.commentaryAudioPath.trim());
    if ('error' in commCheck) {
      throw new Error(`Commentary audio: ${commCheck.error}`);
    }
    if (!fs.existsSync(commCheck.resolved)) {
      throw new Error(`Commentary audio file not found: ${commCheck.resolved}`);
    }
    const commExt = path.extname(commCheck.resolved).toLowerCase();
    if (!AUDIO_EXTENSIONS.has(commExt)) {
      throw new Error(`Unsupported commentary audio format (${commExt || 'unknown'}).`);
    }
    resolvedCommentary = commCheck.resolved;
  }

  const ffmpeg = await resolveClipFfmpeg();
  if (!ffmpeg) {
    throw new Error('FFmpeg is not installed. Set up FFmpeg in Media Studio first.');
  }

  const sourceFacts = await inspectRender(ffmpeg, resolvedSource);
  if (!sourceFacts.hasVideo) {
    throw new Error('The source file has no readable video stream.');
  }

  const framing: ClipFramingMode = opts.framing ?? 'blurred_backdrop_9x16';
  const colorGrade: ClipColorGrade = opts.colorGrade ?? 'cinematic_punch';
  const paceMultiplier = clampPaceMultiplier(opts.paceMultiplier ?? 1.0);
  const dynamicZoom = opts.dynamicZoom !== false;
  const normalizeAudio = opts.normalizeAudio !== false;
  const encoderMode = opts.encoder ?? 'auto';

  const { videoFilter, audioTempoFilter } = buildClipFilterGraph({
    fontOption: drawtextFontOption(),
    framing,
    colorGrade,
    paceMultiplier,
    dynamicZoom,
    hookBannerText: opts.hookBannerText,
    creditText: opts.creditText,
    durationSec,
  });

  const filterParts: string[] = [videoFilter];
  let hasOutputAudio = false;

  if (sourceFacts.hasAudio && resolvedCommentary) {
    const srcAudioChain = [audioTempoFilter, 'volume=0.35'].filter(Boolean).join(',');
    const postMix = normalizeAudio ? ',loudnorm=I=-14:TP=-1.5:LRA=11' : '';
    filterParts.push(
      `[0:a]${srcAudioChain}[a_src]`,
      `[1:a]volume=1.0[a_vo]`,
      `[a_src][a_vo]amix=inputs=2:duration=first:dropout_transition=2${postMix}[aout]`,
    );
    hasOutputAudio = true;
  } else if (sourceFacts.hasAudio) {
    const chain = [audioTempoFilter, normalizeAudio ? 'loudnorm=I=-14:TP=-1.5:LRA=11' : '']
      .filter(Boolean)
      .join(',');
    filterParts.push(chain ? `[0:a]${chain}[aout]` : `[0:a]anull[aout]`);
    hasOutputAudio = true;
  } else if (resolvedCommentary) {
    const chain = normalizeAudio ? 'loudnorm=I=-14:TP=-1.5:LRA=11' : 'anull';
    filterParts.push(`[1:a]${chain}[aout]`);
    hasOutputAudio = true;
  }

  const fullFilterComplex = filterParts.join(';');

  const exportsDir = getClipExportsDir();
  ensureDir(exportsDir);

  const rawTitle =
    opts.title?.trim() ||
    `${path.basename(resolvedSource, sourceExt)} (${Math.round(startSec)}s)`;
  const id = `clip-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const outPath = path.join(exportsDir, `${slugify(rawTitle)}-${id.slice(-6)}.mp4`);

  const buildArgs = (codec: 'h264_nvenc' | 'libx264'): string[] => {
    const args: string[] = [
      '-y',
      '-hide_banner',
      '-ss',
      String(startSec),
      '-t',
      String(durationSec),
      '-i',
      resolvedSource,
    ];
    if (resolvedCommentary) {
      args.push('-i', resolvedCommentary);
    }

    args.push('-filter_complex', fullFilterComplex, '-map', '[vout]');

    if (hasOutputAudio) {
      args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000');
    } else {
      args.push('-an');
    }

    if (codec === 'h264_nvenc') {
      args.push('-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '22', '-pix_fmt', 'yuv420p');
    } else {
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p');
    }

    args.push('-movflags', '+faststart', '-shortest', outPath);
    return args;
  };

  let renderResult: { ok: boolean; stderr: string; timedOut: boolean };
  if (encoderMode === 'cpu') {
    renderResult = await runExec(ffmpeg, buildArgs('libx264'), RENDER_TIMEOUT_MS);
  } else {
    // Auto / NVENC: attempt hardware encode first, cleanly fall back to libx264.
    const nvencRes = await runExec(ffmpeg, buildArgs('h264_nvenc'), RENDER_TIMEOUT_MS);
    if (nvencRes.ok && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      renderResult = nvencRes;
    } else {
      try {
        if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
      } catch {
        // Ignore cleanup errors before CPU fallback.
      }
      renderResult = await runExec(ffmpeg, buildArgs('libx264'), RENDER_TIMEOUT_MS);
    }
  }

  if (!renderResult.ok || !fs.existsSync(outPath)) {
    try {
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    } catch {
      // Ignore cleanup errors.
    }
    const detail = renderResult.stderr.trim().slice(-400);
    throw new Error(
      renderResult.timedOut
        ? 'Clip render timed out. Try a shorter duration.'
        : `FFmpeg render failed: ${detail || 'no output written'}`,
    );
  }

  // Done = Proven: verify the rendered MP4 before recording or returning it.
  const outFacts = await inspectRender(ffmpeg, outPath);
  const expectedDims = getClipDimensions(framing);
  if (
    !outFacts.hasVideo ||
    !outFacts.width ||
    !outFacts.height ||
    outFacts.durationSeconds === null ||
    outFacts.durationSeconds <= 0
  ) {
    try {
      fs.unlinkSync(outPath);
    } catch {
      // Best-effort cleanup of corrupt file.
    }
    throw new Error('Rendered clip failed verification (missing video stream or invalid duration).');
  }

  if (outFacts.width !== expectedDims.width || outFacts.height !== expectedDims.height) {
    try {
      fs.unlinkSync(outPath);
    } catch {
      // Best-effort cleanup.
    }
    throw new Error(
      `Rendered clip dimensions ${outFacts.width}x${outFacts.height} did not match expected ${expectedDims.width}x${expectedDims.height}.`,
    );
  }

  const stat = fs.statSync(outPath);
  const record: ClipExportRecord = {
    id,
    title: rawTitle,
    outputPath: outPath,
    sourcePath: resolvedSource,
    durationSec: Math.round(outFacts.durationSeconds * 100) / 100,
    width: outFacts.width,
    height: outFacts.height,
    sizeBytes: stat.size,
    framing,
    createdAt: new Date().toISOString(),
  };

  const existing = listExportedClips();
  writeExportsIndex([record, ...existing]);

  return record;
}

/**
 * Auto-detects the top 1..5 non-overlapping highlight windows in `opts.sourcePath`
 * and sequentially renders each into a verified transformative short clip.
 */
export async function renderBatchTransformativeClips(
  opts: BatchClipRenderOptions,
): Promise<BatchClipRenderResult> {
  const rawMax =
    typeof opts.maxClips === 'number' && Number.isFinite(opts.maxClips)
      ? Math.floor(opts.maxClips)
      : 3;
  const maxClips = Math.max(1, Math.min(5, rawMax));

  const highlights = await detectVideoHighlights(opts.sourcePath, {
    targetClipSec: opts.targetClipSec,
    maxClips,
  });

  if (highlights.length === 0) {
    return {
      clips: [],
      failedCount: 0,
      errors: ['No highlight windows were detected in the source video.'],
    };
  }

  const baseName =
    path.basename(opts.sourcePath, path.extname(opts.sourcePath)).trim() || 'clip';
  const hookPrefix = opts.hookBannerPrefix?.trim() || '';

  const clips: ClipExportRecord[] = [];
  const errors: string[] = [];
  let failedCount = 0;

  for (let i = 0; i < highlights.length; i++) {
    const hl = highlights[i];
    const num = i + 1;
    // Guard against tiny floating-point rounding just below the 5s minimum.
    const durationSec =
      hl.durationSec >= 4.95 && hl.durationSec < 5 ? 5 : Math.min(180, hl.durationSec);

    try {
      const record = await renderTransformativeClip({
        sourcePath: opts.sourcePath,
        startSec: hl.startSec,
        durationSec,
        title: `${baseName} — Short #${num}`,
        hookBannerText: hookPrefix ? `${hookPrefix} #${num}` : undefined,
        creditText: opts.creditText,
        framing: opts.framing,
        colorGrade: opts.colorGrade,
        paceMultiplier: opts.paceMultiplier,
        dynamicZoom: opts.dynamicZoom,
        normalizeAudio: opts.normalizeAudio,
        encoder: opts.encoder,
      });
      clips.push(record);
    } catch (err: any) {
      failedCount += 1;
      errors.push(
        `Short #${num} (${hl.startSec}s–${hl.endSec}s): ${err?.message || 'render failed'}`,
      );
    }
  }

  return { clips, failedCount, errors };
}
