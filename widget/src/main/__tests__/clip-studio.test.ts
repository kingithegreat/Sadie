import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildClipFilterGraph,
  escapeDrawtext,
  pickHighlightWindows,
  type ClipColorGrade,
  type ClipFramingMode,
} from '../../shared/clip-studio';
import {
  detectVideoHighlights,
  fetchTrendingClipSource,
  getClipStudioStatus,
  listExportedClips,
  renderBatchTransformativeClips,
  renderTransformativeClip,
} from '../clip-studio';
import type { ReleaseAsset } from '../binary-download';
import { findFfmpeg } from '../ffmpeg-resolver';
import { findManagedFfmpeg } from '../ffmpeg-setup';
import {
  findManagedYtDlp,
  installManagedYtDlp,
  pickYtDlpAsset,
  type YtDlpSetupIO,
} from '../ytdlp-setup';
import { FLAT_FRAME_STDDEV, inspectRender, SILENCE_FLOOR_DB } from '../media-qa';
import { clipToolDefs, clipToolHandlers } from '../tools/clips';
import { isWithinHomeDir } from '../utils/home-boundary';

function execFileAsync(bin: string, args: string[], timeoutMs = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, _stdout, stderr) => {
      if (err) {
        reject(new Error(`ffmpeg synthetic generation failed: ${String(stderr || err.message).slice(-300)}`));
        return;
      }
      resolve();
    });
  });
}

describe('escapeDrawtext', () => {
  test('escapes backslashes, colons, apostrophes, and collapses whitespace', () => {
    const out = escapeDrawtext("  Don't miss: C:\\Clips\n100%   real\tnow  ");
    expect(out).toContain('Don\u2019t');
    expect(out).toContain('miss\\:');
    expect(out).toContain('C\\:\\\\Clips');
    expect(out).not.toContain('\n');
    expect(out).not.toContain('\t');
    expect(out).not.toContain("'");
    expect(out).toBe('Don\u2019t miss\\: C\\:\\\\Clips 100% real now');
  });

  test('returns empty string for blank input', () => {
    expect(escapeDrawtext('   \n\t  ')).toBe('');
  });
});

describe('buildClipFilterGraph', () => {
  test('builds blurred_backdrop_9x16 with split, boxblur, overlay, and 1080x1920 geometry', () => {
    const { videoFilter, audioTempoFilter } = buildClipFilterGraph({
      framing: 'blurred_backdrop_9x16',
      colorGrade: 'cinematic_punch',
      paceMultiplier: 1.04,
      dynamicZoom: true,
      hookBannerText: "Wait: Don't Blink!",
      creditText: 'Credit: @creator',
      durationSec: 20,
    });

    expect(videoFilter).toContain('split=2[bg_in][fg_in]');
    expect(videoFilter).toContain('scale=1080:1920:force_original_aspect_ratio=increase');
    expect(videoFilter).toContain('boxblur=24:4');
    expect(videoFilter).toContain('overlay=(W-w)/2:(H-h)/2:shortest=1');
    expect(videoFilter).toContain('setpts=PTS/1.040');
    expect(videoFilter).toContain('eval=frame');
    expect(videoFilter).toContain('eq=contrast=1.12:saturation=1.18');
    expect(videoFilter).toContain("drawtext=expansion=none:text='Wait\\: Don\u2019t Blink!'");
    expect(videoFilter).toContain("drawtext=expansion=none:text='Credit\\: @creator'");
    expect(videoFilter).toContain('format=yuv420p[vout]');
    expect(audioTempoFilter).toBe('atempo=1.040');
  });

  test('builds center_punch_9x16 without boxblur and crops cleanly to 1080x1920', () => {
    const { videoFilter, audioTempoFilter } = buildClipFilterGraph({
      framing: 'center_punch_9x16',
      colorGrade: 'warm_amber',
      paceMultiplier: 1.0,
      dynamicZoom: false,
      durationSec: 15,
    });

    expect(videoFilter).not.toContain('boxblur');
    expect(videoFilter).toContain('scale=1080:1920:force_original_aspect_ratio=increase');
    expect(videoFilter).toContain('crop=1080:1920');
    expect(videoFilter).toContain('colorbalance=rs=0.08:gs=0.02:bs=-0.07');
    expect(videoFilter).not.toContain('eval=frame');
    expect(videoFilter).not.toContain('setpts=');
    expect(audioTempoFilter).toBe('');
  });

  test('builds landscape_16x9 padded to 1920x1080 and supports all color grades', () => {
    const grades: ClipColorGrade[] = ['cinematic_punch', 'warm_amber', 'high_contrast', 'natural'];
    for (const colorGrade of grades) {
      const { videoFilter } = buildClipFilterGraph({
        framing: 'landscape_16x9',
        colorGrade,
        paceMultiplier: 1.08,
        dynamicZoom: false,
        durationSec: 30,
      });
      expect(videoFilter).toContain('scale=1920:1080:force_original_aspect_ratio=decrease');
      expect(videoFilter).toContain('pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black');
      expect(videoFilter).toContain('[vout]');
      if (colorGrade === 'natural') {
        expect(videoFilter).not.toContain('eq=');
      } else {
        expect(videoFilter).toContain('eq=');
      }
    }
  });

  test('clamps paceMultiplier strictly within [1.0, 1.15]', () => {
    const tooSlow = buildClipFilterGraph({
      framing: 'center_punch_9x16',
      colorGrade: 'natural',
      paceMultiplier: 0.5,
      dynamicZoom: false,
      durationSec: 10,
    });
    expect(tooSlow.audioTempoFilter).toBe('');
    expect(tooSlow.videoFilter).not.toContain('setpts=');

    const tooFast = buildClipFilterGraph({
      framing: 'center_punch_9x16',
      colorGrade: 'natural',
      paceMultiplier: 2.5,
      dynamicZoom: false,
      durationSec: 10,
    });
    expect(tooFast.audioTempoFilter).toBe('atempo=1.150');
    expect(tooFast.videoFilter).toContain('setpts=PTS/1.150');
  });

  test('all 3 framing modes produce a valid [vout] graph', () => {
    const modes: ClipFramingMode[] = [
      'blurred_backdrop_9x16',
      'center_punch_9x16',
      'landscape_16x9',
    ];
    for (const framing of modes) {
      const res = buildClipFilterGraph({
        framing,
        colorGrade: 'high_contrast',
        paceMultiplier: 1.04,
        dynamicZoom: true,
        hookBannerText: 'Hook',
        creditText: '@src',
        durationSec: 12,
      });
      expect(res.videoFilter.startsWith('[0:v]')).toBe(true);
      expect(res.videoFilter.endsWith('[vout]')).toBe(true);
    }
  });
});

describe('pickHighlightWindows', () => {
  test('ranks dense scene-cut + loud audio cluster highest and guarantees non-overlapping windows', () => {
    const highlights = pickHighlightWindows({
      totalDurationSec: 180,
      sceneTimestamps: [62, 64.5, 67, 70, 72.5, 130, 133],
      rmsPeaks: [
        { sec: 12, db: -32 },
        { sec: 65, db: -9.5 },
        { sec: 68, db: -8.2 },
        { sec: 71, db: -11.0 },
        { sec: 132, db: -14.0 },
      ],
      targetClipSec: 25,
      maxClips: 4,
    });

    expect(highlights.length).toBe(4);
    // Top window should capture the high-energy cluster around 62–72.5s.
    expect(highlights[0].startSec).toBeLessThanOrEqual(65);
    expect(highlights[0].endSec).toBeGreaterThanOrEqual(70);
    expect(highlights[0].score).toBeGreaterThan(highlights[highlights.length - 1].score);
    expect(highlights[0].reason).toMatch(/climax|scene|peak/i);

    // Every pair of returned windows must be strictly non-overlapping.
    for (let i = 0; i < highlights.length; i++) {
      for (let j = i + 1; j < highlights.length; j++) {
        const a = highlights[i];
        const b = highlights[j];
        const overlaps = a.startSec < b.endSec - 0.01 && a.endSec > b.startSec + 0.01;
        expect(overlaps).toBe(false);
      }
    }
  });

  test('produces deterministic well-spaced candidate windows even when scene cuts and peaks are empty', () => {
    const runA = pickHighlightWindows({
      totalDurationSec: 120,
      sceneTimestamps: [],
      rmsPeaks: [],
      targetClipSec: 20,
      maxClips: 4,
    });
    const runB = pickHighlightWindows({
      totalDurationSec: 120,
      sceneTimestamps: [],
      rmsPeaks: [],
      targetClipSec: 20,
      maxClips: 4,
    });

    expect(runA).toEqual(runB);
    expect(runA.length).toBeGreaterThanOrEqual(3);
    for (const h of runA) {
      expect(h.startSec).toBeGreaterThanOrEqual(0);
      expect(h.endSec).toBeLessThanOrEqual(120);
      expect(h.durationSec).toBeCloseTo(20, 1);
    }
  });

  test('handles short videos shorter than targetClipSec cleanly', () => {
    const highlights = pickHighlightWindows({
      totalDurationSec: 8,
      sceneTimestamps: [3],
      rmsPeaks: [{ sec: 4, db: -12 }],
      targetClipSec: 30,
      maxClips: 3,
    });
    expect(highlights).toHaveLength(1);
    expect(highlights[0].startSec).toBe(0);
    expect(highlights[0].endSec).toBe(8);
    expect(highlights[0].durationSec).toBe(8);
  });

  test('returns empty array for zero or negative duration', () => {
    expect(
      pickHighlightWindows({ totalDurationSec: 0, sceneTimestamps: [], rmsPeaks: [] }),
    ).toEqual([]);
  });
});

describe('Clip Studio tools & guards', () => {
  test('registers 5 clips-category tool definitions with matching handlers', () => {
    expect(clipToolDefs.map((d) => d.name)).toEqual([
      'clip_detect_highlights',
      'clip_create_short',
      'clip_batch_shorts',
      'clip_install_ytdlp',
      'clip_list_exports',
    ]);
    for (const def of clipToolDefs) {
      expect(def.category).toBe('clips');
      expect(typeof clipToolHandlers[def.name]).toBe('function');
    }
  });

  test('fetchTrendingClipSource rejects invalid URLs without crashing', async () => {
    const res = await fetchTrendingClipSource('not-a-url');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/http/i);
  });

  test('renderTransformativeClip rejects invalid duration bounds', async () => {
    await expect(
      renderTransformativeClip({
        sourcePath: path.join(os.homedir(), 'definitely-missing-video.mp4'),
        startSec: 0,
        durationSec: 2,
      }),
    ).rejects.toThrow();
  });
});

describe('yt-dlp managed auto-setup', () => {
  const YTDLP_RELEASE_ASSETS: ReleaseAsset[] = [
    ['SHA2-256SUMS', 1],
    ['yt-dlp', 3],
    ['yt-dlp_linux', 30],
    ['yt-dlp_macos', 32],
    ['yt-dlp_min.exe', 12],
    ['yt-dlp_x86.exe', 16],
    ['yt-dlp_win.zip', 18],
    ['yt-dlp.exe', 17],
  ].map(([name, mb]) => ({
    name: name as string,
    browser_download_url: `https://example.invalid/yt-dlp/${name}`,
    size: (mb as number) * 1048576,
  }));

  test('pickYtDlpAsset picks exact yt-dlp.exe on Windows and exact yt-dlp on Linux/macOS', () => {
    expect(pickYtDlpAsset(YTDLP_RELEASE_ASSETS, 'win32')?.name).toBe('yt-dlp.exe');
    expect(pickYtDlpAsset(YTDLP_RELEASE_ASSETS, 'linux')?.name).toBe('yt-dlp');
    expect(pickYtDlpAsset(YTDLP_RELEASE_ASSETS, 'darwin')?.name).toBe('yt-dlp');

    // Never falls back to _x86, _min, _win.zip, or _linux when exact asset is absent.
    const withoutExactWin = YTDLP_RELEASE_ASSETS.filter((a) => a.name !== 'yt-dlp.exe');
    expect(pickYtDlpAsset(withoutExactWin, 'win32')).toBeNull();
    const withoutExactUnix = YTDLP_RELEASE_ASSETS.filter((a) => a.name !== 'yt-dlp');
    expect(pickYtDlpAsset(withoutExactUnix, 'linux')).toBeNull();
    expect(pickYtDlpAsset([], 'win32')).toBeNull();
  });

  describe('installManagedYtDlp (mocked IO)', () => {
    let dir: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-ytdlp-test-'));
    });

    afterEach(() => {
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    const expectedBinName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';

    const makeMockIO = (over: Partial<YtDlpSetupIO> = {}): YtDlpSetupIO => ({
      getJson: async () => ({ assets: YTDLP_RELEASE_ASSETS }),
      download: async (_url, destPath, onBytes) => {
        // Must download to a .part temp file before atomic rename.
        expect(destPath.endsWith('.part')).toBe(true);
        onBytes(8 * 1048576, 17 * 1048576);
        fs.writeFileSync(destPath, 'fake-yt-dlp-binary');
        onBytes(17 * 1048576, 17 * 1048576);
      },
      extractZip: async () => {},
      freeDiskGB: () => 25,
      getVersion: async () => '2026.12.01',
      ...over,
    });

    test('downloads to .part, atomically renames, verifies --version, and reports phases', async () => {
      const phases: string[] = [];
      const res = await installManagedYtDlp((p) => phases.push(p.phase), makeMockIO(), dir);

      expect(res.ok).toBe(true);
      expect(res.version).toBe('2026.12.01');
      expect(res.path).toBe(path.join(dir, expectedBinName));
      expect(fs.existsSync(res.path!)).toBe(true);
      expect(fs.existsSync(`${res.path!}.part`)).toBe(false);
      expect(findManagedYtDlp(dir)).toBe(res.path);
      expect(phases).toEqual(
        expect.arrayContaining(['resolving', 'downloading', 'verifying', 'done']),
      );
    });

    test('reuses an already-installed working binary without re-downloading', async () => {
      const existing = path.join(dir, expectedBinName);
      fs.writeFileSync(existing, 'already-here');
      const download = jest.fn();

      const res = await installManagedYtDlp(
        undefined,
        makeMockIO({ download, getVersion: async () => '2026.11.15' }),
        dir,
      );

      expect(res.ok).toBe(true);
      expect(res.path).toBe(existing);
      expect(res.version).toBe('2026.11.15');
      expect(download).not.toHaveBeenCalled();
    });

    test('removes unverified binary and returns ok:false if --version fails', async () => {
      const res = await installManagedYtDlp(
        undefined,
        makeMockIO({ getVersion: async () => null }),
        dir,
      );

      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/verification/i);
      expect(findManagedYtDlp(dir)).toBeNull();
    });

    test('returns ok:false when release has no matching asset or disk space is too low', async () => {
      const noAsset = await installManagedYtDlp(
        undefined,
        makeMockIO({ getJson: async () => ({ assets: [] }) }),
        dir,
      );
      expect(noAsset.ok).toBe(false);
      expect(noAsset.error).toMatch(/could not find/i);

      const lowDisk = await installManagedYtDlp(
        undefined,
        makeMockIO({ freeDiskGB: () => 0.02 }),
        dir,
      );
      expect(lowDisk.ok).toBe(false);
      expect(lowDisk.error).toMatch(/disk space/i);
    });
  });
});

describe('Real FFmpeg end-to-end pipeline', () => {
  let ffmpegBin: string | null = null;
  let testRoot = '';
  let syntheticVideoPath = '';
  const prevClipsDir = process.env.HOMEBOT_CLIPS_DIR;

  beforeAll(async () => {
    ffmpegBin = await findFfmpeg(findManagedFfmpeg());
    if (!ffmpegBin) return;

    // Ensure test root sits inside os.homedir() so resolveWithinHome passes cleanly.
    const tmpBase = isWithinHomeDir(os.tmpdir(), os.homedir()) ? os.tmpdir() : os.homedir();
    testRoot = fs.mkdtempSync(path.join(tmpBase, 'homebot-clip-studio-e2e-'));
    process.env.HOMEBOT_CLIPS_DIR = path.join(testRoot, 'clips-store');
    syntheticVideoPath = path.join(testRoot, 'synthetic-6s.mp4');

    // Generate a 6-second 16:9 animated test video with audible 440Hz tone.
    await execFileAsync(ffmpegBin, [
      '-y',
      '-hide_banner',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=6:size=640x360:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=6',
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
    if (prevClipsDir === undefined) {
      delete process.env.HOMEBOT_CLIPS_DIR;
    } else {
      process.env.HOMEBOT_CLIPS_DIR = prevClipsDir;
    }
    if (testRoot && fs.existsSync(testRoot)) {
      try {
        fs.rmSync(testRoot, { recursive: true, force: true });
      } catch {
        // Best-effort temp cleanup.
      }
    }
  });

  test('detects highlights, renders verified 9:16 1080x1920 clip, and persists export record', async () => {
    if (!ffmpegBin) {
      console.warn('Skipping real FFmpeg E2E test: FFmpeg not found on machine.');
      return;
    }

    const statusBefore = await getClipStudioStatus();
    expect(statusBefore.ffmpegReady).toBe(true);
    expect(statusBefore.clipCount).toBe(0);

    // 1. Detect highlights on the 6s synthetic video
    const highlights = await detectVideoHighlights(syntheticVideoPath, {
      targetClipSec: 5,
      maxClips: 3,
    });
    expect(highlights.length).toBeGreaterThanOrEqual(1);
    expect(highlights[0].startSec).toBeGreaterThanOrEqual(0);
    expect(highlights[0].durationSec).toBeGreaterThanOrEqual(4.5);

    // 2. Render a transformative 9:16 1080x1920 viral short with banner, credit, zoom, grade & pace boost
    const exported = await renderTransformativeClip({
      sourcePath: syntheticVideoPath,
      startSec: highlights[0].startSec,
      durationSec: 5,
      title: 'E2E Viral Test Clip',
      hookBannerText: "Don't Blink: 100% Real!",
      creditText: 'Credit: @homebot',
      framing: 'blurred_backdrop_9x16',
      colorGrade: 'cinematic_punch',
      paceMultiplier: 1.04,
      dynamicZoom: true,
      normalizeAudio: true,
      encoder: 'auto',
    });

    expect(fs.existsSync(exported.outputPath)).toBe(true);
    expect(exported.width).toBe(1080);
    expect(exported.height).toBe(1920);
    expect(exported.framing).toBe('blurred_backdrop_9x16');
    expect(exported.sizeBytes).toBeGreaterThan(10_000);

    // 3. Independently verify the rendered file with media-qa's inspectRender
    const facts = await inspectRender(ffmpegBin, exported.outputPath);
    expect(facts.hasVideo).toBe(true);
    expect(facts.hasAudio).toBe(true);
    expect(facts.width).toBe(1080);
    expect(facts.height).toBe(1920);
    expect(facts.durationSeconds).not.toBeNull();
    expect(facts.durationSeconds!).toBeGreaterThan(3.5);
    expect(facts.meanVolumeDb).not.toBeNull();
    expect(facts.meanVolumeDb!).toBeGreaterThan(SILENCE_FLOOR_DB);
    expect(facts.frameSamples).not.toBeNull();
    expect(Math.max(...facts.frameSamples!.map((s) => s.stdDev))).toBeGreaterThan(FLAT_FRAME_STDDEV);

    // 4. Confirm persistence via listExportedClips and tool handlers
    const listed = listExportedClips();
    expect(listed.length).toBe(1);
    expect(listed[0].id).toBe(exported.id);

    const listToolRes = await clipToolHandlers.clip_list_exports({}, { executionId: 'test-1' });
    expect(listToolRes.success).toBe(true);
    expect(listToolRes.result.clipCount).toBe(1);

    const detectToolRes = await clipToolHandlers.clip_detect_highlights(
      { source_path: syntheticVideoPath, target_clip_sec: 5, max_clips: 2 },
      { executionId: 'test-2' },
    );
    expect(detectToolRes.success).toBe(true);
    expect(detectToolRes.result.highlights.length).toBeGreaterThanOrEqual(1);
  }, 120_000);

  test('renderBatchTransformativeClips produces 2 verified 9:16 shorts from a synthetic video', async () => {
    if (!ffmpegBin) {
      console.warn('Skipping real FFmpeg batch E2E test: FFmpeg not found on machine.');
      return;
    }

    const batchSourcePath = path.join(testRoot, 'synthetic-12s-batch.mp4');
    await execFileAsync(ffmpegBin, [
      '-y',
      '-hide_banner',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=12:size=640x360:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=520:sample_rate=44100:duration=12',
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
      batchSourcePath,
    ]);

    const batch = await renderBatchTransformativeClips({
      sourcePath: batchSourcePath,
      maxClips: 2,
      targetClipSec: 5,
      framing: 'blurred_backdrop_9x16',
      colorGrade: 'cinematic_punch',
      paceMultiplier: 1.04,
      dynamicZoom: true,
      normalizeAudio: true,
      hookBannerPrefix: 'VIRAL',
      creditText: 'Credit: @homebot',
      encoder: 'auto',
    });

    expect(batch.failedCount).toBe(0);
    expect(batch.errors).toEqual([]);
    expect(batch.clips).toHaveLength(2);

    for (const clip of batch.clips) {
      expect(fs.existsSync(clip.outputPath)).toBe(true);
      expect(clip.width).toBe(1080);
      expect(clip.height).toBe(1920);
      expect(clip.framing).toBe('blurred_backdrop_9x16');
      expect(clip.sizeBytes).toBeGreaterThan(10_000);

      const facts = await inspectRender(ffmpegBin, clip.outputPath);
      expect(facts.hasVideo).toBe(true);
      expect(facts.hasAudio).toBe(true);
      expect(facts.width).toBe(1080);
      expect(facts.height).toBe(1920);
      expect(facts.durationSeconds).not.toBeNull();
      expect(facts.durationSeconds!).toBeGreaterThan(3.5);
      expect(facts.meanVolumeDb).not.toBeNull();
      expect(facts.meanVolumeDb!).toBeGreaterThan(SILENCE_FLOOR_DB);
      expect(facts.frameSamples).not.toBeNull();
      expect(Math.max(...facts.frameSamples!.map((s) => s.stdDev))).toBeGreaterThan(
        FLAT_FRAME_STDDEV,
      );
    }
  }, 180_000);
});
