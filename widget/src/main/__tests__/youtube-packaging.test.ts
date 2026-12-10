import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  escapeThumbnailDrawtext,
  formatChapterTimestamp,
  generateYouTubePackageCopy,
} from '../../shared/youtube-packaging';
import { createYouTubePackage } from '../youtube-packaging';
import { findFfmpeg } from '../ffmpeg-resolver';
import { findManagedFfmpeg } from '../ffmpeg-setup';
import { packagingToolDefs, packagingToolHandlers } from '../tools/packaging';
import { isWithinHomeDir } from '../utils/home-boundary';

function execFileAsync(bin: string, args: string[], timeoutMs = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, _stdout, stderr) => {
      if (err) {
        reject(
          new Error(
            `ffmpeg synthetic generation failed: ${String(stderr || err.message).slice(-300)}`,
          ),
        );
        return;
      }
      resolve();
    });
  });
}

/** Reads width and height directly from a PNG file's IHDR chunk. */
function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  // PNG signature is 8 bytes, IHDR length 4 bytes, "IHDR" 4 bytes, then 4-byte BE width & height.
  const signature = buf.subarray(0, 8);
  expect(signature.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('formatChapterTimestamp', () => {
  test('formats zero, sub-minute, multi-minute, and multi-hour timestamps', () => {
    expect(formatChapterTimestamp(0)).toBe('0:00');
    expect(formatChapterTimestamp(7)).toBe('0:07');
    expect(formatChapterTimestamp(84)).toBe('1:24');
    expect(formatChapterTimestamp(599.9)).toBe('9:59');
    expect(formatChapterTimestamp(3600)).toBe('1:00:00');
    expect(formatChapterTimestamp(3725)).toBe('1:02:05');
  });

  test('clamps negative and non-finite inputs safely to 0:00', () => {
    expect(formatChapterTimestamp(-12)).toBe('0:00');
    expect(formatChapterTimestamp(Number.NaN)).toBe('0:00');
    expect(formatChapterTimestamp(Number.POSITIVE_INFINITY)).toBe('0:00');
  });
});

describe('escapeThumbnailDrawtext', () => {
  test('escapes colons, backslashes, apostrophes, and collapses whitespace', () => {
    const out = escapeThumbnailDrawtext("  Don't Blink: C:\\Thumb\n100%   Epic  ");
    expect(out).toBe('Don\u2019t Blink\\: C\\:\\\\Thumb 100% Epic');
  });
});

describe('generateYouTubePackageCopy', () => {
  test('generates 3 distinct CTR title angles, scaled chapters, SEO description, and tags for landscape', () => {
    const copy = generateYouTubePackageCopy({
      topic: 'How Ancient Egypt Built The Great Pyramid',
      channelName: 'Ancient Pathways',
      format: 'landscape',
      durationSec: 600,
      notes: 'Granite quarries, river transport, and hidden chambers.',
    });

    expect(copy.titles).toHaveLength(3);
    expect(new Set(copy.titles).size).toBe(3);
    for (const t of copy.titles) {
      expect(t.length).toBeGreaterThan(10);
      expect(t.length).toBeLessThanOrEqual(96);
    }

    // Scaled chapters for 600s -> 0:00, 2:30, 5:30, 8:00
    expect(copy.chapters).toHaveLength(4);
    expect(copy.chapters[0].timestamp).toBe('0:00');
    expect(copy.chapters[1].timestamp).toBe('2:30');
    expect(copy.chapters[2].timestamp).toBe('5:30');
    expect(copy.chapters[3].timestamp).toBe('8:00');

    expect(copy.description).toContain('Chapters:');
    expect(copy.description).toContain('0:00 Intro & Hook');
    expect(copy.description).toContain('2:30');
    expect(copy.description).toContain('Ancient Pathways');
    expect(copy.description).toContain('Granite quarries');
    expect(copy.hashtags.length).toBeGreaterThanOrEqual(2);
    expect(copy.description).toContain(copy.hashtags[0]);
    expect(copy.tags.length).toBeGreaterThanOrEqual(5);
  });

  test('includes #Shorts hashtag and short-form tags when format is short', () => {
    const copy = generateYouTubePackageCopy({
      topic: 'Roman Concrete Secret',
      format: 'short',
      durationSec: 45,
    });

    expect(copy.titles).toHaveLength(3);
    expect(new Set(copy.titles).size).toBe(3);
    expect(copy.titles[1]).toContain('45 Seconds');
    expect(copy.hashtags).toContain('#Shorts');
    expect(copy.description).toContain('#Shorts');
    expect(copy.tags).toContain('youtube shorts');
    expect(copy.tags).toContain('shorts');

    // Chapters scaled to 45s -> 0:00, 0:11, 0:24, 0:36
    expect(copy.chapters.map((c) => c.timestamp)).toEqual(['0:00', '0:11', '0:24', '0:36']);
  });

  test('scales chapters cleanly even for short 4-second clips without duplicate timestamps', () => {
    const copy = generateYouTubePackageCopy({
      topic: 'Quick Demo',
      format: 'short',
      durationSec: 4,
    });

    const timestamps = copy.chapters.map((c) => c.timestamp);
    expect(timestamps[0]).toBe('0:00');
    expect(new Set(timestamps).size).toBe(timestamps.length);
    expect(copy.chapters.length).toBeGreaterThanOrEqual(3);
  });

  test('deduplicates tags and hashtags case-insensitively', () => {
    const copy = generateYouTubePackageCopy({
      topic: 'AI Robotics AI Robotics',
      channelName: 'Robotics',
      format: 'landscape',
      durationSec: 180,
      notes: 'robotics AI breakdown Breakdown',
    });

    const lowerTags = copy.tags.map((t) => t.toLowerCase());
    expect(new Set(lowerTags).size).toBe(lowerTags.length);

    const lowerHashes = copy.hashtags.map((h) => h.toLowerCase());
    expect(new Set(lowerHashes).size).toBe(lowerHashes.length);
  });
});

describe('Packaging tools & guards', () => {
  test('registers media_create_youtube_package under media category with matching handler', () => {
    expect(packagingToolDefs.map((d) => d.name)).toEqual(['media_create_youtube_package']);
    expect(packagingToolDefs[0].category).toBe('media');
    expect(typeof packagingToolHandlers.media_create_youtube_package).toBe('function');
  });

  test('returns clean error when video_path is missing', async () => {
    const res = await packagingToolHandlers.media_create_youtube_package({}, { executionId: 'pkg-test-0' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/video_path/i);
  });

  test('rejects video path outside home directory', async () => {
    const outsidePath =
      process.platform === 'win32'
        ? 'C:\\Windows\\System32\\not-allowed.mp4'
        : '/etc/not-allowed.mp4';
    await expect(createYouTubePackage({ videoPath: outsidePath })).rejects.toThrow(/home directory/i);
  });
});

describe('Real FFmpeg YouTube Packaging E2E', () => {
  let ffmpegBin: string | null = null;
  let testRoot = '';
  let syntheticVideoPath = '';
  const prevPackagingDir = process.env.HOMEBOT_PACKAGING_DIR;

  beforeAll(async () => {
    ffmpegBin = await findFfmpeg(findManagedFfmpeg());
    if (!ffmpegBin) return;

    const tmpBase = isWithinHomeDir(os.tmpdir(), os.homedir()) ? os.tmpdir() : os.homedir();
    testRoot = fs.mkdtempSync(path.join(tmpBase, 'homebot-yt-packaging-e2e-'));
    process.env.HOMEBOT_PACKAGING_DIR = path.join(testRoot, 'packaging-out');
    syntheticVideoPath = path.join(testRoot, 'ancient-pyramids-demo.mp4');

    // Generate a 4-second synthetic video with rich visual detail & audible tone.
    await execFileAsync(ffmpegBin, [
      '-y',
      '-hide_banner',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=4:size=640x360:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=4',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-shortest',
      syntheticVideoPath,
    ]);
  }, 60_000);

  afterAll(() => {
    if (prevPackagingDir === undefined) {
      delete process.env.HOMEBOT_PACKAGING_DIR;
    } else {
      process.env.HOMEBOT_PACKAGING_DIR = prevPackagingDir;
    }
    if (testRoot && fs.existsSync(testRoot)) {
      try {
        fs.rmSync(testRoot, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  });

  test('renders verified 1280x720 PNG thumbnail (> 2000 bytes) with headline & writes package JSON', async () => {
    if (!ffmpegBin) {
      console.warn('Skipping FFmpeg E2E test: FFmpeg not found on machine.');
      return;
    }

    const pkg = await createYouTubePackage({
      videoPath: syntheticVideoPath,
      topic: 'How The Great Pyramid Was Built',
      channelName: 'Ancient Pathways',
      format: 'landscape',
      thumbnailHeadline: "Don't Miss: The Hidden Secret!",
      notes: 'Limestone blocks, ramps, and astronomical alignment.',
    });

    expect(pkg.format).toBe('landscape');
    expect(pkg.durationSec).toBeGreaterThanOrEqual(3.5);
    expect(pkg.titles).toHaveLength(3);
    expect(pkg.chapters.length).toBeGreaterThanOrEqual(3);
    expect(pkg.chapters[0].timestamp).toBe('0:00');
    expect(pkg.tags.length).toBeGreaterThanOrEqual(4);
    expect(pkg.hashtags.length).toBeGreaterThanOrEqual(2);

    // Thumbnail PNG exists, > 2000 bytes, valid PNG header, and exact 1280x720 dimensions.
    expect(fs.existsSync(pkg.thumbnailPath)).toBe(true);
    const thumbStat = fs.statSync(pkg.thumbnailPath);
    expect(thumbStat.size).toBeGreaterThan(2000);
    const dims = readPngDimensions(pkg.thumbnailPath);
    expect(dims).toEqual({ width: 1280, height: 720 });

    // Package JSON exists on disk and matches returned result.
    expect(fs.existsSync(pkg.packageJsonPath)).toBe(true);
    const saved = JSON.parse(fs.readFileSync(pkg.packageJsonPath, 'utf8'));
    expect(saved.id).toBe(pkg.id);
    expect(saved.thumbnailPath).toBe(pkg.thumbnailPath);
    expect(saved.titles).toEqual(pkg.titles);
    expect(saved.chapters).toEqual(pkg.chapters);
  }, 60_000);

  test('renders verified 1080x1920 short thumbnail via media_create_youtube_package tool handler', async () => {
    if (!ffmpegBin) {
      console.warn('Skipping FFmpeg E2E test: FFmpeg not found on machine.');
      return;
    }

    const toolRes = await packagingToolHandlers.media_create_youtube_package(
      {
        video_path: syntheticVideoPath,
        topic: 'Pyramid Alignment Secret',
        format: 'short',
        thumbnail_headline: 'WAIT FOR IT',
      },
      { executionId: 'pkg-e2e-short' },
    );

    expect(toolRes.success).toBe(true);
    expect(toolRes.result.format).toBe('short');
    expect(toolRes.result.hashtags).toContain('#Shorts');
    expect(fs.existsSync(toolRes.result.thumbnailPath)).toBe(true);
    expect(fs.statSync(toolRes.result.thumbnailPath).size).toBeGreaterThan(2000);
    expect(readPngDimensions(toolRes.result.thumbnailPath)).toEqual({ width: 1080, height: 1920 });
    expect(fs.existsSync(toolRes.result.packageJsonPath)).toBe(true);
  }, 60_000);
});
