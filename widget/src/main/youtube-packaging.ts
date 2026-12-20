/**
 * HomeBot One-Click YouTube Packaging & Thumbnail Studio — Main-process engine.
 *
 * Probes a local video via HomeBot's managed FFmpeg + `inspectRender`, picks a
 * crisp frame (~25% into the video), renders a high-impact 1280x720 (landscape)
 * or 1080x1920 (short) PNG thumbnail with subtle saturation/contrast punch and
 * optional bold headline overlay, verifies the PNG on disk (> 2000 bytes), and
 * writes `<base>-youtube-package.json` alongside `<base>-thumbnail.png`.
 */

import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { drawtextFontOption, findFfmpeg } from './ffmpeg-resolver';
import { findManagedFfmpeg } from './ffmpeg-setup';
import { inspectRender } from './modules/bundled/studio-inspection';
import { resolveWithinHome } from './utils/path-guard';
import {
  escapeThumbnailDrawtext,
  generateYouTubePackageCopy,
  type YouTubePackageFormat,
  type YouTubePackageInput,
  type YouTubePackageResult,
} from '../shared/youtube-packaging';

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.avi', '.mkv', '.wmv', '.m4v']);
const THUMBNAIL_TIMEOUT_MS = 45_000;
const MIN_THUMBNAIL_BYTES = 2000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function runExec(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: boolean; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (err, _stdout, stderr) => {
        const errOut = String(stderr ?? '');
        if (!err) {
          resolve({ ok: true, stderr: errOut, timedOut: false });
          return;
        }
        const anyErr = err as NodeJS.ErrnoException & { killed?: boolean };
        resolve({ ok: false, stderr: errOut, timedOut: !!anyErr.killed });
      },
    );
  });
}

function inferTopicFromFilename(filePath: string): string {
  const stem = path.basename(filePath, path.extname(filePath));
  const spaced = stem
    .replace(/[-_]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!spaced) return 'Untitled Video';
  return spaced.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function sanitizeBaseName(raw: string): string {
  const cleaned = raw.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-').replace(/^-+|-+$/g, '').trim();
  return cleaned || 'video';
}

function wrapHeadlineLines(headline: string, maxCharsPerLine: number): string[] {
  const normalized = headline.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!normalized) return [];
  if (normalized.length <= maxCharsPerLine) return [normalized];

  const words = normalized.split(' ');
  const line1: string[] = [];
  const line2: string[] = [];
  let len1 = 0;

  for (const word of words) {
    const candidate = len1 === 0 ? word.length : len1 + 1 + word.length;
    if (line2.length === 0 && (line1.length === 0 || candidate <= maxCharsPerLine)) {
      line1.push(word);
      len1 = candidate;
    } else {
      line2.push(word);
    }
  }

  const lines = [line1.join(' ')];
  if (line2.length > 0) {
    const second = line2.join(' ');
    lines.push(second.length > maxCharsPerLine + 6 ? `${second.slice(0, maxCharsPerLine + 3).trim()}…` : second);
  }
  return lines;
}

function buildThumbnailFilterChain(
  format: YouTubePackageFormat,
  thumbnailHeadline?: string,
): string {
  const width = format === 'short' ? 1080 : 1280;
  const height = format === 'short' ? 1920 : 720;

  const filters: string[] = [
    `scale=${width}:${height}:force_original_aspect_ratio=increase`,
    `crop=${width}:${height}`,
    'eq=contrast=1.08:saturation=1.18',
    'unsharp=5:5:0.4:5:5:0.0',
  ];

  const rawHeadline = (thumbnailHeadline ?? '').trim();
  if (rawHeadline.length > 0) {
    const maxChars = format === 'short' ? 20 : 26;
    const lines = wrapHeadlineLines(rawHeadline, maxChars);
    const fontSize =
      lines.length > 1
        ? format === 'short'
          ? 64
          : 58
        : format === 'short'
          ? 74
          : 68;
    const lineStep = Math.round(fontSize * 1.32);
    const baseBottomOffset = format === 'short' ? 260 : 88;

    lines.forEach((line, idx) => {
      const escaped = escapeThumbnailDrawtext(line);
      if (!escaped) return;
      const reverseIdx = lines.length - 1 - idx;
      const yExpr = `h-text_h-${baseBottomOffset + reverseIdx * lineStep}`;
      filters.push(
        `drawtext=expansion=none:text='${escaped}'${drawtextFontOption()}:fontcolor=white:fontsize=${fontSize}:x=(w-text_w)/2:y=${yExpr}:box=1:boxcolor=black@0.72:boxborderw=20:shadowcolor=black@0.85:shadowx=3:shadowy=3`,
      );
    });
  }

  filters.push('setsar=1');
  return filters.join(',');
}

/**
 * Generates a full YouTube packaging bundle (3 CTR titles, chapter timestamps,
 * SEO description, deduplicated tags & hashtags, rendered PNG thumbnail, and
 * saved JSON package) for a local video file inside the user's home directory.
 */
export async function createYouTubePackage(
  input: YouTubePackageInput,
): Promise<YouTubePackageResult> {
  const boundary = resolveWithinHome(input.videoPath);
  if ('error' in boundary) {
    throw new Error(boundary.error);
  }
  const resolvedVideoPath = boundary.resolved;

  if (!fs.existsSync(resolvedVideoPath)) {
    throw new Error(`Video file not found: ${resolvedVideoPath}`);
  }
  const ext = path.extname(resolvedVideoPath).toLowerCase();
  if (!VIDEO_EXTENSIONS.has(ext)) {
    throw new Error(
      `Unsupported video format (${ext || 'unknown'}). Use .mp4, .mov, .webm, .mkv, .avi, .m4v, or .wmv.`,
    );
  }

  const ffmpeg = await findFfmpeg(findManagedFfmpeg());
  if (!ffmpeg) {
    throw new Error('FFmpeg is not installed. Set up FFmpeg in Media Studio first.');
  }

  const facts = await inspectRender(ffmpeg, resolvedVideoPath);
  if (!facts.hasVideo) {
    throw new Error('Could not read a valid video stream from the source file.');
  }

  const probedDuration =
    facts.durationSeconds !== null && Number.isFinite(facts.durationSeconds) && facts.durationSeconds > 0
      ? facts.durationSeconds
      : null;
  const fallbackDuration =
    typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) && input.durationSec > 0
      ? input.durationSec
      : 60;
  const durationSec = Math.round((probedDuration ?? fallbackDuration) * 100) / 100;

  let format: YouTubePackageFormat;
  if (input.format === 'landscape' || input.format === 'short') {
    format = input.format;
  } else if (facts.width && facts.height && facts.height > facts.width) {
    format = 'short';
  } else {
    format = 'landscape';
  }

  const topic = input.topic?.trim() || inferTopicFromFilename(resolvedVideoPath);

  // Pick a crisp frame ~25% into the video, clamped safely inside the real duration.
  const effectiveDuration = probedDuration ?? durationSec;
  const maxSafeSeek = Math.max(0, effectiveDuration - 0.2);
  const seekSec = Math.max(0, Math.min(maxSafeSeek, effectiveDuration * 0.25));

  const overrideDir = process.env.HOMEBOT_PACKAGING_DIR?.trim();
  const outDir = overrideDir ? path.resolve(overrideDir) : path.dirname(resolvedVideoPath);
  ensureDir(outDir);

  const base = sanitizeBaseName(path.basename(resolvedVideoPath, ext));
  const thumbnailPath = path.join(outDir, `${base}-thumbnail.png`);
  const packageJsonPath = path.join(outDir, `${base}-youtube-package.json`);

  const vf = buildThumbnailFilterChain(format, input.thumbnailHeadline);
  const ffmpegArgs = [
    '-y',
    '-hide_banner',
    '-ss',
    seekSec.toFixed(3),
    '-i',
    resolvedVideoPath,
    '-frames:v',
    '1',
    '-vf',
    vf,
    '-update',
    '1',
    thumbnailPath,
  ];

  const renderRes = await runExec(ffmpeg, ffmpegArgs, THUMBNAIL_TIMEOUT_MS);
  if (!renderRes.ok || !fs.existsSync(thumbnailPath)) {
    try {
      if (fs.existsSync(thumbnailPath)) fs.unlinkSync(thumbnailPath);
    } catch {
      // Best-effort cleanup.
    }
    const detail = renderRes.stderr.trim().slice(-400);
    throw new Error(
      renderRes.timedOut
        ? 'Thumbnail generation timed out.'
        : `FFmpeg thumbnail render failed: ${detail || 'no output written'}`,
    );
  }

  // Done = Proven: verify the PNG exists, has valid PNG signature, and size > 2000 bytes.
  const stat = fs.statSync(thumbnailPath);
  if (stat.size <= MIN_THUMBNAIL_BYTES) {
    try {
      fs.unlinkSync(thumbnailPath);
    } catch {
      // Best-effort cleanup.
    }
    throw new Error(
      `Generated thumbnail is unexpectedly small (${stat.size} bytes; expected > ${MIN_THUMBNAIL_BYTES} bytes).`,
    );
  }

  const headerBuf = Buffer.alloc(8);
  const fd = fs.openSync(thumbnailPath, 'r');
  try {
    fs.readSync(fd, headerBuf, 0, 8, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (!headerBuf.equals(PNG_SIGNATURE)) {
    try {
      fs.unlinkSync(thumbnailPath);
    } catch {
      // Best-effort cleanup.
    }
    throw new Error('Generated thumbnail file is not a valid PNG image.');
  }

  const copy = generateYouTubePackageCopy({
    topic,
    channelName: input.channelName,
    format,
    durationSec,
    notes: input.notes,
  });

  const result: YouTubePackageResult = {
    id: `ytpkg-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    videoPath: resolvedVideoPath,
    thumbnailPath,
    packageJsonPath,
    titles: copy.titles,
    description: copy.description,
    chapters: copy.chapters,
    tags: copy.tags,
    hashtags: copy.hashtags,
    format,
    durationSec,
    createdAt: new Date().toISOString(),
  };

  fs.writeFileSync(packageJsonPath, JSON.stringify(result, null, 2), 'utf8');

  let thumbnailDataUrl: string | undefined;
  try {
    thumbnailDataUrl = `data:image/png;base64,${fs.readFileSync(thumbnailPath).toString('base64')}`;
  } catch {
    // Best-effort inline preview for CSP-restricted renderers.
  }

  return {
    ...result,
    ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}),
  };
}
