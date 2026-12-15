import { app, BrowserWindow, screen } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { isDevelopment, isE2E, isPackagedBuild } from './env';
import { getSettings } from './config-manager';

/** Catch handler for fire-and-forget ops — logs instead of silently swallowing */
function safeCatch(e: unknown) { console.error('[HomeBot-CATCH]', e); }

let mainWindow: BrowserWindow | null = null;

// Widget mode dimensions and state.
// Default to a normal desktop window so HomeBot behaves like every other
// Windows/macOS/Linux app (snapping, minimizing, maximizing, normal z-order).
// Users can still switch to compact widget mode from the header anytime.
const WIDGET_SIZE = { width: 560, height: 820 };
const EXPANDED_SIZE = { width: 1200, height: 800 };
let isWidgetMode = false;

export function createMainWindow(): BrowserWindow {
  console.log('[WINDOW] Creating main window...');
  try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push('[MAIN] [WINDOW] Creating main window...'); } catch (e) { safeCatch(e); }

  // Only create window if it doesn't exist
  if (mainWindow && !mainWindow.isDestroyed()) {
    console.log('[WINDOW] Window already exists, focusing...');
    try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push('[MAIN] [WINDOW] Window already exists, focusing'); } catch (e) { safeCatch(e); }
    mainWindow.focus();
    return mainWindow;
  }

  console.log('[WINDOW] Creating new BrowserWindow...');
  try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push('[MAIN] [WINDOW] Creating new BrowserWindow'); } catch (e) { safeCatch(e); }

  // Use a real native OS window frame (with the menu bar auto-hidden) so
  // Windows 11 Snap Layouts, Aero Snap (drag to screen edges/corners),
  // Win+Arrow snapping, PowerToys FancyZones, double-click maximize, and
  // 4-edge resizing all work identically to every other native desktop app.
  mainWindow = new BrowserWindow({
    title: 'HomeBot',
    width: isWidgetMode ? WIDGET_SIZE.width : EXPANDED_SIZE.width,
    height: isWidgetMode ? WIDGET_SIZE.height : EXPANDED_SIZE.height,
    minWidth: 320,
    minHeight: 400,
    resizable: true,
    maximizable: true,
    minimizable: true,
    closable: true,
    movable: true,
    alwaysOnTop: isWidgetMode || getSettings().alwaysOnTop,
    frame: true,
    autoHideMenuBar: true,
    transparent: false,
    // Pre-paint colour so the first frame isn't a white flash; matches --bg-dark.
    backgroundColor: '#15171b',
    hasShadow: true,
    show: false,
    skipTaskbar: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false     // Not used — web services use dedicated BrowserWindows
    }
  });
  if (typeof (mainWindow as any).setMenuBarVisibility === 'function') {
    (mainWindow as any).setMenuBarVisibility(false);
  }

  // Never let the window grow or drift past the visible desktop — anything
  // anchored to its bottom edge (e.g. the Settings Save bar) becomes
  // unreachable, and the user cannot save at all.
  keepWindowOnScreen(mainWindow);

  console.log('[WINDOW] Setting permission handlers...');
  try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push('[MAIN] [WINDOW] Setting permission handlers'); } catch (e) { safeCatch(e); }

  const htmlPath = path.join(__dirname, '../renderer/index.html');
  const trustedRendererUrl = !isPackagedBuild && process.env['ELECTRON_RENDERER_URL']
    ? process.env['ELECTRON_RENDERER_URL'] : pathToFileURL(htmlPath).href;
  const isRendererUrl = (candidate: string | undefined) => {
    if (!candidate) return false;
    try {
      const actual = new URL(candidate);
      const expected = new URL(trustedRendererUrl);
      actual.hash = ''; expected.hash = '';
      return actual.href === expected.href;
    } catch { return false; }
  };
  // Fullscreen belongs to the app's own top-level document, not other content
  // sharing this session. Keep the existing speech permissions unchanged.
  mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission === 'fullscreen') {
      callback(Boolean(mainWindow && webContents === mainWindow.webContents &&
        details?.isMainFrame && isRendererUrl(details.requestingUrl) && isRendererUrl(webContents.getURL())));
      return;
    }
    const allowedPermissions = ['media', 'microphone', 'audioCapture'];
    if (allowedPermissions.includes(permission)) {
      callback(true);
    } else {
      callback(false);
    }
  });

  // Prevent the renderer from being navigated away from the app (XSS / open-redirect mitigation)
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowed = !isPackagedBuild && process.env['ELECTRON_RENDERER_URL']
      ? url.startsWith(process.env['ELECTRON_RENDERER_URL'])
      : url.startsWith('file://');
    if (!allowed) {
      event.preventDefault();
      console.warn('[SECURITY] Blocked navigation to:', url);
    }
  });

  console.log('[WINDOW] Loading HTML from:', htmlPath);
  try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push(`[MAIN] [WINDOW] Loading HTML from: ${htmlPath}`); } catch (e) { safeCatch(e); }

  // Load the renderer — use Vite dev-server in dev mode for HMR, file in production
  if (!isPackagedBuild && process.env['ELECTRON_RENDERER_URL']) {
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    console.log('[WINDOW] Dev mode: loading from Vite dev server:', devUrl);
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(htmlPath);
  }

  // Show window when ready — position on screen, clamped to fit
  mainWindow.once('ready-to-show', () => {
    console.log('[WINDOW] Window ready to show, showing...');
    try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push('[MAIN] [WINDOW] Window ready to show'); } catch (e) { safeCatch(e); }
    if (mainWindow) {
      if (isWidgetMode) {
        positionWidget(mainWindow);
      } else {
        clampToWorkArea(mainWindow);
        mainWindow.center();
      }
      mainWindow.show();
    }
  });

  // Handle page load errors
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    console.error('[WINDOW] Failed to load page:', errorCode, errorDescription);
  });

  // Crash & hang recovery: never leave the user stranded on a dead white/black screen
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    const msg = `[WINDOW] Renderer process gone: reason=${details.reason} exitCode=${details.exitCode}`;
    console.error(msg);
    try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push(`[MAIN] ${msg}`); } catch (e) { safeCatch(e); }
    if (details.reason === 'clean-exit') return;
    try {
      const crashDir = path.join(app.getPath('userData'), 'logs', 'crashes');
      fs.mkdirSync(crashDir, { recursive: true });
      fs.writeFileSync(
        path.join(crashDir, `renderer-${Date.now()}.json`),
        JSON.stringify({ timestamp: new Date().toISOString(), reason: details.reason, exitCode: details.exitCode }, null, 2),
        'utf8',
      );
    } catch { /* best-effort crash telemetry */ }
    if (mainWindow && !mainWindow.isDestroyed() && !isE2E) {
      const { dialog } = require('electron');
      dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: 'HomeBot Recovered From a Display Crash',
        message: 'HomeBot had to restart its interface to protect your session.',
        detail: `Reason: ${details.reason}. Your conversations and settings are safely saved.`,
        buttons: ['Reload HomeBot', 'Close'],
        defaultId: 0,
      }).then((choice: { response: number }) => {
        if (choice.response === 0 && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.reload();
        }
      }).catch(() => {});
    }
  });

  mainWindow.on('unresponsive', () => {
    console.warn('[WINDOW] Renderer became unresponsive');
    try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push('[MAIN] [WINDOW] Renderer became unresponsive'); } catch (e) { safeCatch(e); }
  });

// Handle console messages from renderer
  mainWindow.webContents.on('console-message', (_event, _level, message) => {
    console.log('[RENDERER]', message);
    try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push(`[MAIN] [RENDERER] ${message}`); } catch (e) { safeCatch(e); }
  });

  // Open DevTools in development
  if (isDevelopment) {
    console.log('[WINDOW] Opening DevTools...');
    try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push('[MAIN] [WINDOW] Opening DevTools'); } catch (e) { safeCatch(e); }
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  // Handle window closed
  mainWindow.on('closed', () => {
    console.log('[WINDOW] Window closed');
    try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push('[MAIN] [WINDOW] Window closed'); } catch (e) { safeCatch(e); }
    mainWindow = null;
  });

  console.log('[WINDOW] Window creation complete');
  try { (global as any).__HOMEBOT_MAIN_LOG_BUFFER?.push('[MAIN] [WINDOW] Window creation complete'); } catch (e) { safeCatch(e); }
  return mainWindow;
}

/**
 * Rescue the window only if it becomes genuinely lost off-screen (e.g. after
 * unplugging an external monitor).
 *
 * IMPORTANT: Never clamp normal Windows Aero Snap / Snap Layout bounds!
 * On Windows 10/11, snapped windows intentionally extend ~7-14px beyond
 * `workArea` for invisible DWM drop-shadow borders (e.g. `x = -7`,
 * `height = workArea.height + 7`). Calling `setBounds()` on those coordinates
 * immediately breaks the OS snap state.
 */
function keepWindowOnScreen(win: BrowserWindow): void {
  let timer: NodeJS.Timeout | null = null;

  const rescueIfLost = () => {
    if (!win || win.isDestroyed() || win.isMinimized() || win.isMaximized() || win.isFullScreen()) return;
    try {
      const b = win.getBounds();
      const area = screen.getDisplayMatching(b).workArea;
      const SNAP_MARGIN = 24;

      // Only rescue if the titlebar left the visible monitor vertically or
      // almost the entire window slid off horizontally.
      const titlebarTooHigh = b.y < area.y - SNAP_MARGIN;
      const titlebarTooLow = b.y > area.y + area.height - 48;
      const visibleWidth = Math.min(b.x + b.width, area.x + area.width) - Math.max(b.x, area.x);
      const horizontallyLost = visibleWidth < 120;

      if (!titlebarTooHigh && !titlebarTooLow && !horizontallyLost) return;

      const width = Math.min(b.width, area.width);
      const height = Math.min(b.height, area.height);
      const x = Math.min(Math.max(b.x, area.x), area.x + area.width - width);
      const y = Math.min(Math.max(b.y, area.y), area.y + area.height - height);
      win.setBounds({ x, y, width, height });
    } catch (e) {
      safeCatch(e);
    }
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(rescueIfLost, 400);
  };

  win.on('moved', schedule);
  win.on('resized', schedule);
  win.on('closed', () => { if (timer) clearTimeout(timer); });
}

/** Shrink a window if it exceeds the work area of its current display */
function clampToWorkArea(win: BrowserWindow) {
  try {
    const bounds = win.getBounds();
    const display = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y });
    const workArea = display.workArea;
    const padding = 20;
    const maxW = workArea.width - padding * 2;
    const maxH = workArea.height - padding * 2;
    let [w, h] = win.getSize();
    if (w > maxW || h > maxH) {
      win.setSize(Math.min(w, maxW), Math.min(h, maxH), true);
    }
  } catch (e) {
    safeCatch(e);
  }
}

/** Position the widget in the bottom-right corner, clamped to fit on screen */
function positionWidget(win: BrowserWindow) {
  try {
    const bounds = win.getBounds();
    const display = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y });
    const workArea = display.workArea;
    let [winW, winH] = win.getSize();
    const padding = 20;

    // Shrink the window if it doesn't fit the work area
    const maxW = workArea.width - padding * 2;
    const maxH = workArea.height - padding * 2;
    if (winW > maxW || winH > maxH) {
      winW = Math.min(winW, maxW);
      winH = Math.min(winH, maxH);
      win.setSize(winW, winH, true);
    }

    // Place at bottom-right, clamped so the top-left stays on screen
    const x = Math.max(workArea.x + padding, workArea.x + workArea.width - winW - padding);
    const y = Math.max(workArea.y + padding, workArea.y + workArea.height - winH - padding);
    win.setPosition(x, y);
  } catch (e) {
    safeCatch(e);
  }
}

/** Toggle between widget (compact) and expanded (full) mode */
export function toggleWidgetMode(): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return isWidgetMode;

  isWidgetMode = !isWidgetMode;

  if (isWidgetMode) {
    // Switch to compact widget
    mainWindow.setAlwaysOnTop(true);
    mainWindow.setSize(WIDGET_SIZE.width, WIDGET_SIZE.height, true);
    positionWidget(mainWindow);
    console.log('[WINDOW] Switched to widget mode');
  } else {
    // Switch to expanded/full mode
    mainWindow.setAlwaysOnTop(getSettings().alwaysOnTop);
    mainWindow.setSize(EXPANDED_SIZE.width, EXPANDED_SIZE.height, true);
    clampToWorkArea(mainWindow);
    mainWindow.center();
    console.log('[WINDOW] Switched to expanded mode');
  }

  // Notify renderer of mode change
  mainWindow.webContents.send('homebot:widget-mode-changed', isWidgetMode);
  return isWidgetMode;
}

/** Get current widget mode state */
export function getWidgetMode(): boolean {
  return isWidgetMode;
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}
