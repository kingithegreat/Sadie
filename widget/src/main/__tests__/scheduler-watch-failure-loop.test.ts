/** @jest-environment node */
/**
 * A file-trigger automation whose folder is missing must record that ONCE.
 *
 * Recording the failure writes automations.json; the store watcher answers
 * every write with a resync; the resync failed again and wrote again. The
 * result was a write every ~250ms for as long as the app ran, and the record's
 * lastResult rewritten forever. Runs on every platform (inotify on Linux).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mockUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-watch-loop-'));

jest.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'home' ? require('os').homedir() : mockUserDataDir) },
  BrowserWindow: { getAllWindows: () => [] },
}));
jest.mock('../tools/automation', () => ({
  ...jest.requireActual('../tools/automation'),
  fireAutomationById: jest.fn().mockResolvedValue({ fired: true, success: true }),
}));

import { initFileWatchTriggers, stopFileWatchTriggers } from '../scheduler';

const STORE = path.join(mockUserDataDir, 'automations.json');

afterAll(() => {
  stopFileWatchTriggers();
  fs.rmSync(mockUserDataDir, { recursive: true, force: true });
});

test('a missing watch folder is recorded once, not rewritten in a loop', async () => {
  fs.writeFileSync(STORE, JSON.stringify([{
    id: 'auto-missing', name: 'Missing folder', instructions: 'x', trigger: 'file', enabled: true,
    watchPath: path.join(mockUserDataDir, 'does-not-exist'),
  }], null, 2));
  // Backdate initial mtime so Windows NTFS coarse timestamp resolution still observes the first write.
  const past = new Date(Date.now() - 2000);
  fs.utimesSync(STORE, past, past);
  // Count distinct rewrites by sampling the file's mtime (fs exports cannot
  // be spied on under this Node).
  const mtimes = new Set<number>();
  const initial = fs.statSync(STORE).mtimeMs;
  const sampler = setInterval(() => {
    try { const m = fs.statSync(STORE).mtimeMs; if (m !== initial) mtimes.add(m); } catch { /* mid-write */ }
  }, 20);
  try {
    initFileWatchTriggers();
    await new Promise((r) => setTimeout(r, 2000));
  } finally {
    clearInterval(sampler);
    stopFileWatchTriggers();
  }
  expect(mtimes.size).toBe(1);
  const saved = JSON.parse(fs.readFileSync(STORE, 'utf8'))[0];
  expect(saved.lastStatus).toBe('error');
  expect(saved.lastResult).toMatch(/Trigger could not start/);
});
