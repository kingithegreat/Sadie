/**
 * ytdlp-setup.ts — one-click managed yt-dlp installation for Viral Clip Studio.
 *
 * Mirrors `ffmpeg-setup.ts` using the shared `makeDownloadIO` helper from
 * `./binary-download`. Resolves the latest official release from
 * `yt-dlp/yt-dlp` at runtime, downloads to a `.part` temporary file,
 * atomically renames into `<userData>/tools`, and verifies the binary by
 * running `--version`.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { makeDownloadIO } from './binary-download';
import type { DownloadIO, ProgressFn, ReleaseAsset } from './binary-download';

// ---- where it lives ---------------------------------------------------------

/**
 * Managed tools directory: `<userData>/tools` in Electron, with an
 * `APPDATA/HomeBot/tools` fallback for Jest and headless startup.
 */
export function getYtDlpDir(): string {
  try {
    // Lazily required so tests without Electron can import this module cleanly.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('userData'), 'tools');
    }
  } catch {
    // Headless / Jest fallback below.
  }
  return path.join(process.env.APPDATA || os.homedir(), 'HomeBot', 'tools');
}

function binaryNameFor(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
}

/**
 * Returns the managed yt-dlp binary path if present on disk, otherwise null.
 */
export function findManagedYtDlp(
  dir: string = getYtDlpDir(),
  platform: NodeJS.Platform = process.platform,
): string | null {
  const direct = path.join(dir, binaryNameFor(platform));
  if (fs.existsSync(direct)) return direct;
  return null;
}

// ---- resolution (pure, tested) ---------------------------------------------

/**
 * Selects the exact official standalone yt-dlp binary from a GitHub release
 * asset list: `yt-dlp.exe` on Windows, or `yt-dlp` on Linux/macOS.
 */
export function pickYtDlpAsset(
  assets: ReleaseAsset[],
  platform: NodeJS.Platform = process.platform,
): ReleaseAsset | null {
  const target = binaryNameFor(platform);
  return assets.find((a) => a && a.name === target) ?? null;
}

// ---- progress & result types ------------------------------------------------

export interface YtDlpSetupProgress {
  /** resolving | downloading | verifying | done */
  phase: string;
  /** Plain-language status note suitable for UI display. */
  note: string;
  receivedMB?: number;
  totalMB?: number | null;
}

export interface YtDlpInstallResult {
  ok: boolean;
  path?: string;
  version?: string;
  error?: string;
}

// ---- IO seams (injectable for tests) ---------------------------------------

export interface YtDlpSetupIO extends DownloadIO {
  /** Runs `<bin> --version` and returns the trimmed version string, or null on failure. */
  getVersion(bin: string): Promise<string | null>;
}

const realIO: YtDlpSetupIO = {
  ...makeDownloadIO('HomeBot yt-dlp setup', 120_000),
  getVersion(bin) {
    return new Promise((resolve) => {
      execFile(bin, ['--version'], { timeout: 10_000, windowsHide: true }, (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        const ver = String(stdout ?? '')
          .trim()
          .split(/\r?\n/)[0]
          ?.trim();
        resolve(ver || null);
      });
    });
  },
};

// ---- the orchestrator -------------------------------------------------------

const RELEASE_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';

/** Standalone yt-dlp binary is ~15–20 MB; require at least 100 MB free. */
const NEEDED_GB = 0.1;

let running = false;

export function isYtDlpSetupRunning(): boolean {
  return running;
}

/**
 * Downloads the latest official `yt-dlp` binary into `<userData>/tools` via a
 * `.part` temporary file, atomically renames it into place, and verifies it
 * executes `--version` cleanly.
 */
export async function installManagedYtDlp(
  onProgress?: ProgressFn<YtDlpSetupProgress>,
  io: YtDlpSetupIO = realIO,
  dir: string = getYtDlpDir(),
): Promise<YtDlpInstallResult> {
  if (running) {
    return { ok: false, error: 'yt-dlp setup is already running.' };
  }
  running = true;

  const finalPath = path.join(dir, binaryNameFor());
  const partPath = `${finalPath}.part`;

  try {
    // Reuse an already-installed working managed binary rather than re-downloading.
    const existing = findManagedYtDlp(dir);
    if (existing) {
      const existingVersion = await io.getVersion(existing);
      if (existingVersion) {
        onProgress?.({
          phase: 'done',
          note: `yt-dlp ${existingVersion} is already installed and ready.`,
        });
        return { ok: true, path: existing, version: existingVersion };
      }
    }

    fs.mkdirSync(dir, { recursive: true });

    const free = io.freeDiskGB(dir);
    if (free !== null && free < NEEDED_GB) {
      return {
        ok: false,
        error: `Not enough disk space — yt-dlp needs at least 100 MB free and there is ${(free * 1024).toFixed(0)} MB.`,
      };
    }

    onProgress?.({ phase: 'resolving', note: 'Finding the latest yt-dlp release…' });
    const release = await io.getJson(RELEASE_API);
    const asset = pickYtDlpAsset(Array.isArray(release?.assets) ? release.assets : []);
    if (!asset) {
      return {
        ok: false,
        error: `Could not find ${binaryNameFor()} in the latest yt-dlp GitHub release.`,
      };
    }

    const totalMB = asset.size > 0 ? Math.round((asset.size / 1048576) * 10) / 10 : null;
    const note = 'Downloading yt-dlp…';
    onProgress?.({ phase: 'downloading', note, receivedMB: 0, totalMB });

    try {
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
    } catch {
      // Best-effort cleanup of stale .part file.
    }

    await io.download(asset.browser_download_url, partPath, (received, total) => {
      onProgress?.({
        phase: 'downloading',
        note,
        receivedMB: Math.round((received / 1048576) * 10) / 10,
        totalMB: total ? Math.round((total / 1048576) * 10) / 10 : totalMB,
      });
    });

    if (!fs.existsSync(partPath)) {
      return { ok: false, error: 'Download finished, but the temporary yt-dlp file was missing.' };
    }

    // Atomically move downloaded temp binary into final target path.
    fs.renameSync(partPath, finalPath);

    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(finalPath, 0o755);
      } catch {
        // Ignore chmod failures on filesystems that do not support POSIX modes.
      }
    }

    onProgress?.({ phase: 'verifying', note: 'Verifying yt-dlp…' });
    const version = await io.getVersion(finalPath);
    if (!version) {
      try {
        if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
      } catch {
        // Remove unverified binary so a broken file is not left behind.
      }
      return {
        ok: false,
        error: 'yt-dlp downloaded, but failed verification when running --version.',
      };
    }

    onProgress?.({ phase: 'done', note: `yt-dlp ${version} is ready.` });
    return { ok: true, path: finalPath, version };
  } catch (err: any) {
    try {
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
    } catch {
      // Best-effort cleanup of incomplete download.
    }
    return {
      ok: false,
      error: err?.message || 'Failed to install yt-dlp.',
    };
  } finally {
    running = false;
  }
}
