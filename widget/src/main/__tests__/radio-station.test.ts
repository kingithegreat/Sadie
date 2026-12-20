import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { createRequire } from 'module';
import {
  getRadioStationStatus,
  startRadioStation,
  stopRadioStation,
} from '../radio-station';
import {
  radioStationStatusHandler,
  radioToolDefs,
} from '../tools/radio';
import { detectToolCategories } from '../message-router';
import { rankToolsByQuery } from '../tools/index';

jest.setTimeout(15_000);

// Supply a local server contract even on runners without the optional station.
const radioDir = path.join(__dirname, 'fixtures', 'radio');

function listenEphemeral(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('Could not resolve ephemeral port'));
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (typeof (server as any).closeAllConnections === 'function') {
        (server as any).closeAllConnections();
      }
      server.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

describe('Streetlight Radio Station integration', () => {
  let tmpDir: string;
  let dataDir: string;
  let mediaDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-radio-test-'));
    dataDir = path.join(tmpDir, 'data');
    mediaDir = path.join(tmpDir, 'media');
  });

  afterEach(async () => {
    await stopRadioStation();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('reports offline status cleanly when probing an unused port', async () => {
    // Allocate and immediately release a port so we know nothing is listening on it
    const probe = http.createServer();
    const freePort = await listenEphemeral(probe);
    await closeServer(probe);

    const status = await getRadioStationStatus({ radioDir, port: freePort });
    expect(status.running).toBe(false);
    expect(status.managed).toBe(false);
    expect(status.attachedExternal).toBe(false);
    expect(status.url).toBeNull();
    expect(status.available).toBe(true);
    expect(status.radioDir).toBe(path.resolve(radioDir));
  });

  test('reports a missing station and refuses to start without its server', async () => {
    const options = { radioDir: tmpDir, port: 0, allowAttachExisting: false };
    expect((await getRadioStationStatus(options)).available).toBe(false);
    await expect(startRadioStation(options)).rejects.toThrow('server.js not found');
  });

  test('starts, queries, idempotently reuses, and stops a managed Streetlight Radio server', async () => {
    const started = await startRadioStation({
      radioDir,
      port: 0,
      dataDir,
      mediaDir,
      allowAttachExisting: false,
    });

    expect(started.running).toBe(true);
    expect(started.managed).toBe(true);
    expect(started.attachedExternal).toBe(false);
    expect(started.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(started.port).toBeGreaterThan(0);
    expect(started.stationName).toBe('Nuvu Radio');
    expect(started.channelCount).toBeGreaterThanOrEqual(4);

    // Querying status while running reports the live managed server
    const liveStatus = await getRadioStationStatus();
    expect(liveStatus.running).toBe(true);
    expect(liveStatus.managed).toBe(true);
    expect(liveStatus.url).toBe(started.url);
    expect(liveStatus.channelCount).toBe(started.channelCount);

    // Calling start again reuses the existing managed server cleanly
    const secondStart = await startRadioStation({
      radioDir,
      port: 0,
      dataDir,
      mediaDir,
      allowAttachExisting: false,
    });
    expect(secondStart.url).toBe(started.url);

    // Chat tool reports live status cleanly
    const toolRes = await radioStationStatusHandler({}, { executionId: 'test-radio-1' } as any);
    expect(toolRes.success).toBe(true);
    expect(toolRes.result?.running).toBe(true);
    expect(toolRes.result?.url).toBe(started.url);

    // Stop shuts down cleanly
    const stopped = await stopRadioStation();
    expect(stopped.running).toBe(false);
    expect(stopped.managed).toBe(false);
    expect(stopped.url).toBeNull();
  });

  test('auto-detects and attaches cleanly to an already-running external Streetlight Radio server', async () => {
    const serverJsPath = path.join(radioDir, 'server.js');
    const mod = createRequire(serverJsPath)(serverJsPath);
    const { server: externalServer } = mod.createRadioServer({
      rootDir: radioDir,
      dataDir,
      mediaDir,
    });
    const extPort = await listenEphemeral(externalServer);

    try {
      const detected = await getRadioStationStatus({ radioDir, port: extPort });
      expect(detected.running).toBe(true);
      expect(detected.managed).toBe(false);
      expect(detected.attachedExternal).toBe(true);
      expect(detected.url).toBe(`http://127.0.0.1:${extPort}`);
      expect(detected.channelCount).toBeGreaterThanOrEqual(4);

      const attached = await startRadioStation({
        radioDir,
        port: extPort,
        allowAttachExisting: true,
      });
      expect(attached.running).toBe(true);
      expect(attached.managed).toBe(false);
      expect(attached.attachedExternal).toBe(true);
      expect(attached.url).toBe(`http://127.0.0.1:${extPort}`);
    } finally {
      await closeServer(externalServer);
    }
  });

  test('falls back to an ephemeral port when the requested port is occupied by another service', async () => {
    const blocker = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('not streetlight radio');
    });
    const busyPort = await listenEphemeral(blocker);

    try {
      const started = await startRadioStation({
        radioDir,
        port: busyPort,
        dataDir,
        mediaDir,
        allowAttachExisting: true,
      });
      expect(started.running).toBe(true);
      expect(started.managed).toBe(true);
      expect(started.port).not.toBe(busyPort);
      expect(started.url).toBe(`http://127.0.0.1:${started.port}`);
    } finally {
      await stopRadioStation();
      await closeServer(blocker);
    }
  });

  test('routes radio, station, broadcast, and streetlight keywords cleanly', () => {
    expect(detectToolCategories('check streetlight radio station status')).toContain('music');
    expect(detectToolCategories('start the live broadcast station')).toContain('music');

    const rankedOpen = rankToolsByQuery(radioToolDefs, 'open streetlight radio');
    expect(rankedOpen[0]?.name).toBe('radio_station_open');

    const rankedStatus = rankToolsByQuery(radioToolDefs, 'radio station status');
    expect(rankedStatus[0]?.name).toBe('radio_station_status');
  });
});
