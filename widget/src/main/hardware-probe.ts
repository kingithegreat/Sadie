/**
 * Read-only hardware & local-engine probe for HomeBot's Smart Engine Advisor.
 *
 * All subprocess and network checks use a strict 3.5s timeout, pass
 * `windowsHide: true` to prevent console flashes on Windows, and never throw.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as http from 'http';
import * as https from 'https';
import { execFile } from 'child_process';
import { findFfmpeg } from './ffmpeg-resolver';
import { findManagedFfmpeg } from './ffmpeg-setup';
import { findSDCppBinary } from './tools/web';
import {
  classifyHardwareProfile,
  type GpuInfo,
  type HardwareRecommendations,
  type HardwareSnapshot,
} from '../shared/hardware-profile';

/** Strict upper bound (ms) for every subprocess or HTTP probe in this module. */
export const HARDWARE_PROBE_TIMEOUT_MS = 3500;

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

/** Keys that `applyHardwareRecommendations` is permitted to write into settings. */
const ALLOWED_PATCH_KEYS = new Set([
  'hardwareProfile',
  'chatModel',
  'visionModel',
  'uncensoredModel',
  'videoEncoderPreference',
  'imageGenMaxLocalDim',
  'musicEngineMode',
]);

export interface HardwareProfileProbeResult {
  snapshot: HardwareSnapshot;
  recommendations: HardwareRecommendations;
}

export interface HardwareSettingsStore {
  getSettings: () => Record<string, any>;
  saveSettings: (settings: any) => void;
}

export interface ApplyHardwareRecommendationsResult {
  applied: boolean;
  patch: Record<string, unknown>;
  settings: Record<string, any>;
}

interface ExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function runBoundedExecFile(file: string, args: string[]): Promise<ExecResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        file,
        args,
        {
          timeout: HARDWARE_PROBE_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 1024 * 1024,
        },
        (err, stdout, stderr) => {
          resolve({
            ok: !err,
            stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
            stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
          });
        },
      );
    } catch {
      resolve({ ok: false, stdout: '', stderr: '' });
    }
  });
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Infer GPU vendor from adapter name / compatibility string. */
export function inferGpuVendor(name: string, compat = ''): GpuInfo['vendor'] {
  const combined = `${name} ${compat}`.toLowerCase();
  if (/nvidia|geforce|rtx|gtx|quadro|tesla|titan/.test(combined)) return 'nvidia';
  if (/\bamd\b|radeon|firepro|rx\s?\d|ati\b/.test(combined)) return 'amd';
  if (/intel|iris|uhd\s*graphics|hd\s*graphics|\barc\b/.test(combined)) return 'intel';
  if (/apple|m1|m2|m3|m4/.test(combined)) return 'apple';
  return 'unknown';
}

/**
 * Parse `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits`.
 * When multiple GPUs are present, picks the GPU with the largest VRAM.
 */
export function parseNvidiaSmiOutput(stdout: string): Omit<GpuInfo, 'nvencSupported'> | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  let best: Omit<GpuInfo, 'nvencSupported'> | null = null;
  for (const line of lines) {
    const parts = line.split(',');
    if (parts.length < 2) continue;
    const name = parts.slice(0, -1).join(',').trim();
    const rawMem = parts[parts.length - 1].trim();
    const parsedMB = Number.parseFloat(rawMem);
    const vramMB = Number.isFinite(parsedMB) && parsedMB > 0 ? Math.round(parsedMB) : null;
    if (!name) continue;
    if (!best || (vramMB ?? 0) > (best.vramMB ?? 0)) {
      best = {
        name,
        vendor: 'nvidia',
        vramMB,
      };
    }
  }
  return best;
}

/**
 * Parse JSON output from PowerShell `Get-CimInstance Win32_VideoController`.
 * Prefers discrete GPUs over integrated / basic display adapters.
 */
export function parseWindowsVideoControllers(stdout: string): Omit<GpuInfo, 'nvencSupported'> | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const candidates: Array<{ info: Omit<GpuInfo, 'nvencSupported'>; score: number }> = [];

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const record = row as Record<string, unknown>;
    const name = typeof record.Name === 'string' ? record.Name.trim() : '';
    const compat = typeof record.AdapterCompatibility === 'string' ? record.AdapterCompatibility.trim() : '';
    if (!name) continue;

    const vendor = inferGpuVendor(name, compat);
    const rawBytes = Number(record.AdapterRAM);
    const vramMB =
      Number.isFinite(rawBytes) && rawBytes > 0
        ? Math.round(rawBytes / (1024 * 1024))
        : null;

    // Score so discrete adapters win over Microsoft Basic Display / on-die iGPU
    let score = 0;
    if (/microsoft basic|remote desktop|virtual/i.test(name)) {
      score -= 100;
    }
    if (vendor === 'nvidia' || vendor === 'amd') {
      score += 50;
    } else if (vendor === 'intel' && /\barc\b/i.test(name)) {
      score += 40;
    } else if (vendor === 'intel') {
      score += 10;
    }
    score += Math.min(30, (vramMB ?? 0) / 512);

    candidates.push({
      info: { name, vendor, vramMB },
      score,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].info;
}

async function probeGpuBase(cpuModel: string): Promise<Omit<GpuInfo, 'nvencSupported'>> {
  try {
    const smi = await runBoundedExecFile('nvidia-smi', [
      '--query-gpu=name,memory.total',
      '--format=csv,noheader,nounits',
    ]);
    if (smi.ok && smi.stdout.trim()) {
      const parsed = parseNvidiaSmiOutput(smi.stdout);
      if (parsed) return parsed;
    }
  } catch {
    // Fall through to OS fallback
  }

  if (process.platform === 'win32') {
    try {
      const ps = await runBoundedExecFile('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,AdapterCompatibility | ConvertTo-Json -Compress',
      ]);
      if (ps.ok && ps.stdout.trim()) {
        const parsed = parseWindowsVideoControllers(ps.stdout);
        if (parsed) return parsed;
      }
    } catch {
      // Fall through to generic fallback
    }
  }

  if (process.platform === 'darwin' && /apple/i.test(cpuModel)) {
    return {
      name: 'Apple Silicon GPU',
      vendor: 'apple',
      vramMB: null,
    };
  }

  return {
    name: 'Integrated / CPU Graphics',
    vendor: 'unknown',
    vramMB: null,
  };
}

function probeFreeDiskGB(): number | null {
  try {
    let targetDir = os.homedir();
    try {
      // Lazy require so this module works cleanly in pure Node/Jest without Electron.
      const electron = require('electron');
      if (electron?.app && typeof electron.app.getPath === 'function') {
        targetDir = electron.app.getPath('userData');
      }
    } catch {
      // Non-Electron context: fall back to homedir
    }
    const statfs = (fs as unknown as { statfsSync?: (p: string) => { bavail: number; bsize: number } }).statfsSync;
    if (typeof statfs !== 'function') return null;
    const stats = statfs(targetDir);
    const bytes = Number(stats.bavail) * Number(stats.bsize);
    if (!Number.isFinite(bytes) || bytes < 0) return null;
    return round1(bytes / 1024 ** 3);
  } catch {
    return null;
  }
}

async function probeFfmpegBinary(): Promise<string | null> {
  let managed: string | null = null;
  try {
    managed = findManagedFfmpeg();
  } catch {
    managed = null;
  }
  try {
    return await findFfmpeg(managed, async (bin) => {
      const res = await runBoundedExecFile(bin, ['-version']);
      return res.ok;
    });
  } catch {
    return null;
  }
}

async function probeNvencAvailable(
  ffmpegPath: string | null,
  gpuVendor: GpuInfo['vendor'],
): Promise<boolean> {
  if (!ffmpegPath || gpuVendor !== 'nvidia') return false;
  try {
    const encoders = await runBoundedExecFile(ffmpegPath, ['-hide_banner', '-encoders']);
    if (!encoders.ok || !/\bh264_nvenc\b/.test(encoders.stdout)) {
      return false;
    }
    // Verify hardware initialization with a fast 1-frame null encode (bounded to 3.5s)
    const testEncode = await runBoundedExecFile(ffmpegPath, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:size=320x240:rate=25',
      '-frames:v',
      '1',
      '-an',
      '-c:v',
      'h264_nvenc',
      '-f',
      'null',
      '-',
    ]);
    if (testEncode.ok) return true;
    // If this FFmpeg build lacks lavfi input filter, fall back to the verified encoder listing.
    if (/unknown input format|lavfi/i.test(testEncode.stderr)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function probeYtDlp(): Promise<boolean> {
  try {
    const { findManagedYtDlp } = await import('./ytdlp-setup');
    const managed = findManagedYtDlp();
    if (managed) {
      const res = await runBoundedExecFile(managed, ['--version']);
      if (res.ok) return true;
    }
  } catch {
    // Fall through to PATH lookup.
  }
  try {
    const res = await runBoundedExecFile('yt-dlp', ['--version']);
    return res.ok;
  } catch {
    return false;
  }
}

function probeSdCppReady(): boolean {
  try {
    return Boolean(findSDCppBinary());
  } catch {
    return false;
  }
}

function fetchJsonBounded(urlString: string, timeoutMs: number): Promise<any | null> {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(urlString);
      const client = parsed.protocol === 'https:' ? https : http;
      const req = client.get(
        parsed,
        { timeout: timeoutMs },
        (res) => {
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            res.resume();
            resolve(null);
            return;
          }
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (raw.length < 512 * 1024) raw += chunk;
          });
          res.on('end', () => {
            try {
              resolve(JSON.parse(raw));
            } catch {
              resolve(null);
            }
          });
          res.on('error', () => resolve(null));
        },
      );
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.on('error', () => resolve(null));
    } catch {
      resolve(null);
    }
  });
}

async function probeOllama(ollamaUrl?: string): Promise<{ reachable: boolean; modelCount: number }> {
  const base = (ollamaUrl || DEFAULT_OLLAMA_URL).trim().replace(/\/+$/, '');
  if (!base) return { reachable: false, modelCount: 0 };
  try {
    const data = await fetchJsonBounded(`${base}/api/tags`, HARDWARE_PROBE_TIMEOUT_MS);
    if (!data || typeof data !== 'object') {
      return { reachable: false, modelCount: 0 };
    }
    const models = Array.isArray((data as { models?: unknown }).models)
      ? (data as { models: unknown[] }).models
      : [];
    return { reachable: true, modelCount: models.length };
  } catch {
    return { reachable: false, modelCount: 0 };
  }
}

/**
 * Probe local CPU, RAM, disk, GPU/VRAM, FFmpeg + NVENC, yt-dlp, sd.cpp, and Ollama,
 * then classify the machine and produce tailored recommendations.
 *
 * Read-only and bounded — never throws.
 */
export async function probeHardwareProfile(ollamaUrl?: string): Promise<HardwareProfileProbeResult> {
  const cpus = (() => {
    try {
      return os.cpus();
    } catch {
      return [];
    }
  })();
  const cpuModel = (cpus[0]?.model || 'Unknown CPU').trim();
  const cpuCores = cpus.length || 1;
  const totalRamGB = round1(Math.max(0, os.totalmem()) / 1024 ** 3);
  const freeRamGB = round1(Math.max(0, os.freemem()) / 1024 ** 3);
  const freeDiskGB = probeFreeDiskGB();
  const sdCppReady = probeSdCppReady();

  const [gpuBase, ffmpegPath, ytDlpReady, ollama] = await Promise.all([
    probeGpuBase(cpuModel),
    probeFfmpegBinary(),
    probeYtDlp(),
    probeOllama(ollamaUrl),
  ]);

  const nvencSupported = await probeNvencAvailable(ffmpegPath, gpuBase.vendor);

  const snapshot: HardwareSnapshot = {
    cpuModel,
    cpuCores,
    totalRamGB,
    freeRamGB,
    freeDiskGB,
    gpu: {
      ...gpuBase,
      nvencSupported,
    },
    ffmpegReady: Boolean(ffmpegPath),
    ytDlpReady,
    sdCppReady,
    ollamaReachable: ollama.reachable,
    ollamaModelCount: ollama.modelCount,
  };

  const recommendations = classifyHardwareProfile(snapshot);
  return { snapshot, recommendations };
}

/**
 * Extract a sanitized, non-destructive settings patch from recommendations.
 * Never includes credentials, permissions, or privacy flags.
 */
export function buildSafeSettingsPatch(
  recommendations: HardwareRecommendations,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  const source = recommendations?.suggestedSettingsPatch;
  if (!source || typeof source !== 'object') return safe;
  for (const [key, value] of Object.entries(source)) {
    if (ALLOWED_PATCH_KEYS.has(key) && value !== undefined) {
      safe[key] = value;
    }
  }
  return safe;
}

/**
 * Apply hardware recommendations safely to either a settings store adapter
 * (`{ getSettings, saveSettings }`) or a plain settings object.
 *
 * Only non-destructive hardware/engine defaults are written; all API keys,
 * permissions, and user preferences are preserved intact.
 */
export function applyHardwareRecommendations(
  settingsStore: HardwareSettingsStore | Record<string, any>,
  recommendations: HardwareRecommendations,
): ApplyHardwareRecommendationsResult {
  const patch = buildSafeSettingsPatch(recommendations);
  const isStore =
    settingsStore &&
    typeof (settingsStore as HardwareSettingsStore).getSettings === 'function' &&
    typeof (settingsStore as HardwareSettingsStore).saveSettings === 'function';

  if (isStore) {
    const store = settingsStore as HardwareSettingsStore;
    const current = store.getSettings() || {};
    const updated = { ...current, ...patch };
    store.saveSettings(updated);
    return { applied: true, patch, settings: updated };
  }

  const updated = { ...(settingsStore || {}), ...patch };
  return { applied: true, patch, settings: updated };
}
