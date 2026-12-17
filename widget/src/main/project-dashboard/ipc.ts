/**
 * IPC for the Project Dashboard. Read-only against every source; responses
 * carry the snapshot and settings only (no credential values). Refresh is
 * single-flight so a double-click doesn't double the API calls.
 */
import { app, ipcMain } from 'electron';
import { getCredentialStore } from '../automation-credentials';
import { refreshDashboard } from './refresh';
import { DashboardFiles } from './settings';
import type { DashboardSnapshot } from './types';

export const DASHBOARD_CHANNELS = {
  get: 'homebot:project-dashboard-get',
  refresh: 'homebot:project-dashboard-refresh',
  saveSettings: 'homebot:project-dashboard-save-settings',
} as const;

let files: DashboardFiles | null = null;
function getFiles(): DashboardFiles {
  if (!files) files = new DashboardFiles(app.getPath('userData'));
  return files;
}
/** Test hook. */
export function setDashboardFilesForTests(f: DashboardFiles | null): void { files = f; }

let inFlight: Promise<{ success: boolean; snapshot?: DashboardSnapshot; error?: string; cacheError?: string }> | null = null;

export async function runDashboardRefresh(): Promise<{ success: boolean; snapshot?: DashboardSnapshot; error?: string; cacheError?: string }> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const f = getFiles();
      let store;
      try { store = getCredentialStore(); } catch { store = undefined; }
      const { snapshot, secretsUsed } = await refreshDashboard({ settings: f.loadSettings(), store });
      let cacheError: string | undefined;
      try { f.saveCache(snapshot, secretsUsed); } catch (err) { cacheError = err instanceof Error ? err.message : 'cache not written'; }
      return { success: true, snapshot, ...(cacheError ? { cacheError } : {}) };
    } catch (err) {
      return { success: false, error: (err instanceof Error ? err.message : 'refresh failed').slice(0, 300) };
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

export function registerProjectDashboardHandlers(): void {
  ipcMain.handle(DASHBOARD_CHANNELS.get, async () => {
    const f = getFiles();
    return { success: true, settings: f.loadSettings(), snapshot: f.loadCache() ?? null };
  });
  ipcMain.handle(DASHBOARD_CHANNELS.refresh, async () => runDashboardRefresh());
  ipcMain.handle(DASHBOARD_CHANNELS.saveSettings, async (_e, input: unknown) => {
    try { return { success: true, settings: getFiles().saveSettings(input) }; }
    catch (err) { return { success: false, error: (err instanceof Error ? err.message : 'could not save').slice(0, 300) }; }
  });
}
