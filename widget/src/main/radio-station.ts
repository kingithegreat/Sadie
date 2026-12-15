/**
 * radio-station.ts — Local Streetlight Radio Live Station Lifecycle Manager.
 *
 * Manages starting, stopping, and querying the local Streetlight Radio platform
 * (`server.js` exporting `{ createRadioServer, StreetlightRadioEngine }`).
 *
 * - Default endpoint: http://127.0.0.1:4320
 * - Auto-detects an already-running Streetlight Radio instance at /api/health
 *   and attaches cleanly without port conflict.
 * - Otherwise loads `createRadioServer` from the configured or default
 *   Streetlight Radio directory and starts it on 127.0.0.1:4320, falling back
 *   to an ephemeral port if 4320 is busy with another service.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { createRequire } from 'module';
import type { RadioNowPlaying, RadioStationStatus } from '../shared/types';

export type { RadioNowPlaying, RadioStationStatus };

export const DEFAULT_RADIO_HOST = '127.0.0.1';
export const DEFAULT_RADIO_PORT = 4320;

function resolveDefaultRadioDir(): string {
  const fromEnv = (process.env.HOMEBOT_RADIO_DIR || '').trim();
  if (fromEnv) return fromEnv;
  const candidates = [
    path.join(os.homedir(), '.gemini', 'antigravity', 'scratch', 'streetlight-radio'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'HomeBot', 'radio'),
    path.join(os.homedir(), '.config', 'HomeBot', 'radio'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'server.js'))) return candidate;
  }
  return path.join(os.homedir(), 'AppData', 'Roaming', 'HomeBot', 'radio');
}

export const DEFAULT_RADIO_DIR = resolveDefaultRadioDir();

export interface StartRadioStationOptions {
  host?: string;
  port?: number;
  radioDir?: string;
  dataDir?: string;
  mediaDir?: string;
  ffmpegPath?: string;
  allowAttachExisting?: boolean;
}

export interface RadioStatusQueryOptions {
  host?: string;
  port?: number;
  radioDir?: string;
}

interface HealthPayload {
  ok?: boolean;
  station?: string;
  tracks?: number;
  channels?: number;
  listeners?: number;
}

interface StatePayload {
  stationName?: string;
  listenerCount?: number;
  channels?: unknown[];
  tracks?: unknown[];
  nowPlaying?: {
    channelId?: string;
    offsetSec?: number;
    durationSec?: number;
    track?: {
      id?: string;
      title?: string;
      artist?: string;
      channelId?: string;
      genre?: string;
      durationSec?: number;
    } | null;
  } | null;
}

let managedServer: http.Server | null = null;
let managedEngine: any = null;
let managedUrl: string | null = null;
let managedPort: number | null = null;
let managedRadioDir: string | null = null;
let attachedExternalUrl: string | null = null;
let quitHookRegistered = false;

export function resolveRadioDir(overrideDir?: string): string {
  if (overrideDir && overrideDir.trim()) return path.resolve(overrideDir.trim());
  const envDir = String(process.env.STREETLIGHT_RADIO_DIR || '').trim();
  if (envDir) return path.resolve(envDir);
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getSettings } = require('./config-manager');
    const configured = String(getSettings()?.radioStationDir || '').trim();
    if (configured) return path.resolve(configured);
  } catch {
    /* headless / unit tests without config-manager */
  }
  return path.resolve(DEFAULT_RADIO_DIR);
}

function httpGetJson<T>(url: string, timeoutMs = 1500): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: T | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    try {
      const req = http.get(url, (res) => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          finish(null);
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
            finish(parsed);
          } catch {
            finish(null);
          }
        });
        res.on('error', () => finish(null));
      });

      req.setTimeout(timeoutMs, () => {
        req.destroy();
        finish(null);
      });
      req.on('error', () => finish(null));
    } catch {
      finish(null);
    }
  });
}

function extractNowPlaying(state: StatePayload | null | undefined): RadioNowPlaying | null {
  const track = state?.nowPlaying?.track;
  if (!track || !track.title) return null;
  return {
    id: track.id,
    title: String(track.title),
    artist: String(track.artist || 'Unknown Artist'),
    channelId: track.channelId || state?.nowPlaying?.channelId,
    genre: track.genre,
    durationSec: typeof track.durationSec === 'number' ? track.durationSec : state?.nowPlaying?.durationSec,
    offsetSec: typeof state?.nowPlaying?.offsetSec === 'number' ? state.nowPlaying.offsetSec : undefined,
  };
}

async function probeRadioBaseUrl(baseUrl: string): Promise<{
  ok: boolean;
  stationName: string;
  trackCount: number;
  channelCount: number;
  listenerCount: number;
  nowPlaying: RadioNowPlaying | null;
} | null> {
  const health = await httpGetJson<HealthPayload>(`${baseUrl}/api/health`, 1400);
  if (!health || health.ok !== true || typeof health.tracks !== 'number' || typeof health.channels !== 'number') {
    return null;
  }

  const state = await httpGetJson<StatePayload>(`${baseUrl}/api/state`, 1400);
  return {
    ok: true,
    stationName: String(state?.stationName || health.station || 'Streetlight Radio'),
    trackCount: Array.isArray(state?.tracks) ? state.tracks.length : health.tracks,
    channelCount: Array.isArray(state?.channels) ? state.channels.length : health.channels,
    listenerCount: typeof state?.listenerCount === 'number'
      ? state.listenerCount
      : (typeof health.listeners === 'number' ? health.listeners : 1),
    nowPlaying: extractNowPlaying(state),
  };
}

function buildSnapshotFromManagedEngine(radioDir: string, available: boolean): RadioStationStatus {
  const snap: StatePayload | null = managedEngine && typeof managedEngine.getPublicSnapshot === 'function'
    ? managedEngine.getPublicSnapshot()
    : null;
  return {
    running: true,
    managed: true,
    attachedExternal: false,
    url: managedUrl,
    port: managedPort,
    stationName: String(snap?.stationName || 'Streetlight Radio'),
    trackCount: Array.isArray(snap?.tracks) ? snap.tracks.length : 0,
    channelCount: Array.isArray(snap?.channels) ? snap.channels.length : 0,
    listenerCount: typeof snap?.listenerCount === 'number' ? snap.listenerCount : 1,
    nowPlaying: extractNowPlaying(snap),
    radioDir,
    available,
  };
}

function registerElectronQuitHook(): void {
  if (quitHookRegistered) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron');
    if (app && typeof app.once === 'function') {
      quitHookRegistered = true;
      app.once('before-quit', () => {
        void stopRadioStation();
      });
    }
  } catch {
    /* headless / Jest */
  }
}

function listenServer(server: http.Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const addr = server.address();
      if (addr && typeof addr === 'object' && typeof addr.port === 'number') {
        resolve(addr.port);
      } else {
        resolve(port);
      }
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function parsePortFromUrl(url: string): number | null {
  try {
    const u = new URL(url);
    if (u.port) return parseInt(u.port, 10);
    return u.protocol === 'https:' ? 443 : 80;
  } catch {
    return null;
  }
}

/**
 * Query the current Streetlight Radio station status.
 * Checks our managed server first, then auto-detects an existing instance at
 * http://127.0.0.1:4320/api/health (or the requested host/port).
 */
export async function getRadioStationStatus(options?: RadioStatusQueryOptions): Promise<RadioStationStatus> {
  const radioDir = resolveRadioDir(options?.radioDir || managedRadioDir || undefined);
  const available = fs.existsSync(path.join(radioDir, 'server.js'));

  if (managedServer && managedServer.listening && managedUrl) {
    const probed = await probeRadioBaseUrl(managedUrl);
    if (probed) {
      return {
        running: true,
        managed: true,
        attachedExternal: false,
        url: managedUrl,
        port: managedPort,
        stationName: probed.stationName,
        trackCount: probed.trackCount,
        channelCount: probed.channelCount,
        listenerCount: probed.listenerCount,
        nowPlaying: probed.nowPlaying,
        radioDir,
        available,
      };
    }
    return buildSnapshotFromManagedEngine(radioDir, available);
  }

  const host = options?.host || DEFAULT_RADIO_HOST;
  const port = options?.port !== undefined ? options.port : DEFAULT_RADIO_PORT;
  const explicitTarget = options?.host !== undefined || options?.port !== undefined;
  const candidateUrl = explicitTarget
    ? `http://${host}:${port}`
    : (attachedExternalUrl || `http://${host}:${port}`);
  const probed = await probeRadioBaseUrl(candidateUrl);

  if (probed) {
    const resolvedPort = parsePortFromUrl(candidateUrl) ?? port;
    if (!explicitTarget) {
      attachedExternalUrl = candidateUrl;
    }
    return {
      running: true,
      managed: false,
      attachedExternal: true,
      url: candidateUrl,
      port: resolvedPort,
      stationName: probed.stationName,
      trackCount: probed.trackCount,
      channelCount: probed.channelCount,
      listenerCount: probed.listenerCount,
      nowPlaying: probed.nowPlaying,
      radioDir,
      available,
    };
  }

  attachedExternalUrl = null;

  return {
    running: false,
    managed: false,
    attachedExternal: false,
    url: null,
    port: null,
    stationName: 'Streetlight Radio',
    trackCount: 0,
    channelCount: 0,
    listenerCount: 0,
    nowPlaying: null,
    radioDir,
    available,
  };
}

/**
 * Start the local Streetlight Radio server.
 * - If already started by HomeBot, returns the live status.
 * - If Streetlight Radio is already running at http://127.0.0.1:4320/api/health,
 *   attaches cleanly without port conflict.
 * - Otherwise loads `createRadioServer` from `server.js` and binds to 127.0.0.1:4320
 *   (falling back to an ephemeral port if 4320 is busy with another process).
 */
export async function startRadioStation(options?: StartRadioStationOptions): Promise<RadioStationStatus> {
  const host = options?.host || DEFAULT_RADIO_HOST;
  const requestedPort = options?.port !== undefined ? options.port : DEFAULT_RADIO_PORT;
  const allowAttachExisting = options?.allowAttachExisting !== false;
  const radioDir = resolveRadioDir(options?.radioDir);
  const serverJsPath = path.join(radioDir, 'server.js');
  const available = fs.existsSync(serverJsPath);

  if (managedServer && managedServer.listening && managedUrl) {
    return getRadioStationStatus({ radioDir });
  }

  if (allowAttachExisting && requestedPort > 0) {
    const defaultUrl = `http://${host}:${requestedPort}`;
    const existing = await probeRadioBaseUrl(defaultUrl);
    if (existing) {
      attachedExternalUrl = defaultUrl;
      return {
        running: true,
        managed: false,
        attachedExternal: true,
        url: defaultUrl,
        port: requestedPort,
        stationName: existing.stationName,
        trackCount: existing.trackCount,
        channelCount: existing.channelCount,
        listenerCount: existing.listenerCount,
        nowPlaying: existing.nowPlaying,
        radioDir,
        available,
      };
    }
  }

  if (!available) {
    throw new Error(`Streetlight Radio server.js not found at ${serverJsPath}`);
  }

  let ffmpegPath = options?.ffmpegPath;
  if (!ffmpegPath) {
    try {
      const { findManagedFfmpeg } = await import('./ffmpeg-setup');
      const managedFfmpeg = findManagedFfmpeg();
      if (managedFfmpeg) ffmpegPath = managedFfmpeg;
    } catch {
      /* streetlight-radio falls back to its default ffmpeg path */
    }
  }

  const nodeRequire = createRequire(serverJsPath);
  const radioModule = nodeRequire(serverJsPath) as {
    createRadioServer?: (opts?: Record<string, unknown>) => { server: http.Server; engine: any };
  };
  if (typeof radioModule?.createRadioServer !== 'function') {
    throw new Error(`Streetlight Radio module at ${serverJsPath} does not export createRadioServer().`);
  }

  const { server, engine } = radioModule.createRadioServer({
    rootDir: radioDir,
    dataDir: options?.dataDir,
    mediaDir: options?.mediaDir,
    ffmpegPath,
  });

  let actualPort: number;
  try {
    actualPort = await listenServer(server, requestedPort, host);
  } catch (err: any) {
    if (err?.code === 'EADDRINUSE' && requestedPort > 0) {
      // Check once more if Streetlight Radio is what owns the port
      if (allowAttachExisting) {
        const racedUrl = `http://${host}:${requestedPort}`;
        const raced = await probeRadioBaseUrl(racedUrl);
        if (raced) {
          attachedExternalUrl = racedUrl;
          return {
            running: true,
            managed: false,
            attachedExternal: true,
            url: racedUrl,
            port: requestedPort,
            stationName: raced.stationName,
            trackCount: raced.trackCount,
            channelCount: raced.channelCount,
            listenerCount: raced.listenerCount,
            nowPlaying: raced.nowPlaying,
            radioDir,
            available,
          };
        }
      }
      // Port 4320 is busy with another service — bind cleanly to an ephemeral port
      actualPort = await listenServer(server, 0, host);
    } else {
      throw err;
    }
  }

  managedServer = server;
  managedEngine = engine;
  managedPort = actualPort;
  managedUrl = `http://${host}:${actualPort}`;
  managedRadioDir = radioDir;
  attachedExternalUrl = null;

  registerElectronQuitHook();

  return getRadioStationStatus({ radioDir });
}

/**
 * Stop the HomeBot-managed Streetlight Radio server (if running in-process).
 * If attached to an external Streetlight Radio process, detaches cleanly without killing it.
 */
export async function stopRadioStation(): Promise<RadioStationStatus> {
  const radioDir = resolveRadioDir(managedRadioDir || undefined);
  const available = fs.existsSync(path.join(radioDir, 'server.js'));

  if (managedServer) {
    const srv = managedServer;
    const eng = managedEngine;
    managedServer = null;
    managedEngine = null;
    managedUrl = null;
    managedPort = null;
    managedRadioDir = null;

    if (eng?.listeners && typeof eng.listeners[Symbol.iterator] === 'function') {
      for (const res of Array.from(eng.listeners as Set<http.ServerResponse>)) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
      if (typeof eng.listeners.clear === 'function') {
        eng.listeners.clear();
      }
    }

    await new Promise<void>((resolve) => {
      try {
        if (typeof (srv as any).closeAllConnections === 'function') {
          (srv as any).closeAllConnections();
        }
        if (!srv.listening) {
          resolve();
          return;
        }
        srv.close(() => resolve());
      } catch {
        resolve();
      }
    });

    return {
      running: false,
      managed: false,
      attachedExternal: false,
      url: null,
      port: null,
      stationName: 'Streetlight Radio',
      trackCount: 0,
      channelCount: 0,
      listenerCount: 0,
      nowPlaying: null,
      radioDir,
      available,
    };
  }

  const wasExternal = !!attachedExternalUrl;
  attachedExternalUrl = null;

  const current = await getRadioStationStatus({ radioDir });
  if (wasExternal && current.running) {
    return {
      ...current,
      error: 'Streetlight Radio is running externally outside HomeBot. Stop that external server process to take it offline.',
    };
  }
  return current;
}

/**
 * Start Streetlight Radio if needed and open its live web app in the user's browser.
 */
export async function openRadioStationExternal(
  options?: StartRadioStationOptions,
): Promise<{ ok: boolean; url?: string; status?: RadioStationStatus; error?: string }> {
  try {
    const status = await startRadioStation(options);
    if (!status.running || !status.url) {
      return { ok: false, status, error: 'Streetlight Radio server did not start.' };
    }
    const { shell } = await import('electron');
    if (shell && typeof shell.openExternal === 'function') {
      await shell.openExternal(status.url);
    }
    return { ok: true, url: status.url, status };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Could not open Streetlight Radio in the browser.',
    };
  }
}
