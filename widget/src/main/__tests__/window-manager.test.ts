/**
 * window-manager.test.ts
 * Tests for src/main/window-manager.ts
 *
 * Uses jest.resetModules() + jest.doMock() per test because `mainWindow` is
 * module-level state that must start null for each test.
 */

let createMainWindow: () => any;
let getMainWindow: () => any;

let MockBrowserWindow: jest.Mock;
let mockWindowInstance: any;

function makeMockWindowInstance() {
  const inst: any = {
    isDestroyed: jest.fn().mockReturnValue(false),
    focus: jest.fn(),
    loadURL: jest.fn(),
    loadFile: jest.fn(),
    once: jest.fn(),
    on: jest.fn(),
    show: jest.fn(),
    center: jest.fn(),
    webContents: {
      session: {
        setPermissionRequestHandler: jest.fn(),
      },
      on: jest.fn(),
      openDevTools: jest.fn(),
      getURL: jest.fn(),
    },
  };
  return inst;
}

function loadModule(overrides: { isDev?: boolean; isDevelopment?: boolean; rendererUrl?: string; configAlwaysOnTop?: boolean } = {}) {
  jest.resetModules();
  mockWindowInstance = makeMockWindowInstance();
  MockBrowserWindow = jest.fn().mockImplementation(() => mockWindowInstance);

  jest.doMock('electron', () => ({ BrowserWindow: MockBrowserWindow }));
  jest.doMock('@electron-toolkit/utils', () => ({ is: { dev: overrides.isDev ?? false } }));
  jest.doMock('../env', () => ({ isDevelopment: overrides.isDevelopment ?? false }));
  jest.doMock('../config-manager', () => ({
    getSettings: () => ({ alwaysOnTop: overrides.configAlwaysOnTop ?? true }),
  }));

  if (overrides.rendererUrl !== undefined) {
    process.env.ELECTRON_RENDERER_URL = overrides.rendererUrl;
  } else {
    delete process.env.ELECTRON_RENDERER_URL;
  }

  const mod = require('../window-manager');
  createMainWindow = mod.createMainWindow;
  getMainWindow = mod.getMainWindow;
}

afterEach(() => {
  jest.clearAllMocks();
  delete process.env.ELECTRON_RENDERER_URL;
  delete process.env.HOMEBOT_E2E;
});

// --------------------------------
// getMainWindow
// --------------------------------
describe('getMainWindow', () => {
  test('returns null before any window is created', () => {
    loadModule();
    expect(getMainWindow()).toBeNull();
  });

  test('returns the BrowserWindow instance after createMainWindow()', () => {
    loadModule();
    createMainWindow();
    expect(getMainWindow()).toBe(mockWindowInstance);
  });

  test('returns null after the closed event fires', () => {
    loadModule();
    createMainWindow();
    // Fire EVERY 'closed' handler, the way Electron does. There are now two:
    // keepWindowOnScreen registers one (clears its debounce timer) before the
    // one that nulls mainWindow — invoking only the first found made this test
    // fail against correct code.
    const closedCalls = mockWindowInstance.on.mock.calls.filter(([ev]: [string]) => ev === 'closed');
    expect(closedCalls.length).toBeGreaterThan(0);
    for (const [, handler] of closedCalls) handler();
    expect(getMainWindow()).toBeNull();
  });
});

// --------------------------------
// createMainWindow — window creation
// --------------------------------
describe('createMainWindow — window creation', () => {
  test('constructs exactly one BrowserWindow on first call', () => {
    loadModule();
    createMainWindow();
    expect(MockBrowserWindow).toHaveBeenCalledTimes(1);
  });

  test('returns the window instance', () => {
    loadModule();
    const win = createMainWindow();
    expect(win).toBe(mockWindowInstance);
  });

  test('does NOT create a second window when one already exists', () => {
    loadModule();
    createMainWindow(); // first call
    createMainWindow(); // second call — window already exists and not destroyed
    expect(MockBrowserWindow).toHaveBeenCalledTimes(1);
  });

  // The General-settings "Always on top" checkbox wrote a setting main never
  // read, so it did nothing. Creation now honours it in expanded mode.
  test('honours the alwaysOnTop setting when not in widget mode', () => {
    process.env.HOMEBOT_E2E = '1'; // expanded mode, not widget mode
    loadModule({ configAlwaysOnTop: false });
    createMainWindow();
    const options = MockBrowserWindow.mock.calls[0][0];
    expect(options.alwaysOnTop).toBe(false);
  });

  test('a checked alwaysOnTop setting floats the expanded window too', () => {
    process.env.HOMEBOT_E2E = '1';
    loadModule({ configAlwaysOnTop: true });
    createMainWindow();
    const options = MockBrowserWindow.mock.calls[0][0];
    expect(options.alwaysOnTop).toBe(true);
  });

  test('uses a native OS frame and opens as a normal non-floating desktop window by default', () => {
    delete process.env.HOMEBOT_E2E;
    loadModule({ configAlwaysOnTop: false });
    createMainWindow();
    const options = MockBrowserWindow.mock.calls[0][0];
    expect(options.frame).toBe(true);
    expect(options.autoHideMenuBar).toBe(true);
    expect(options.alwaysOnTop).toBe(false);
    expect(options.resizable).toBe(true);
    expect(options.maximizable).toBe(true);
  });

  test('focuses existing window on second call', () => {
    loadModule();
    createMainWindow();
    createMainWindow();
    expect(mockWindowInstance.focus).toHaveBeenCalledTimes(1);
  });

  test('creates a new window when the existing one is destroyed', () => {
    loadModule();
    createMainWindow(); // first window
    mockWindowInstance.isDestroyed.mockReturnValue(true);
    const newInstance = makeMockWindowInstance();
    MockBrowserWindow.mockImplementationOnce(() => newInstance);
    createMainWindow(); // second window
    expect(MockBrowserWindow).toHaveBeenCalledTimes(2);
  });
});

// --------------------------------
// createMainWindow — loading
// --------------------------------
describe('createMainWindow — page loading', () => {
  test('calls loadFile with a path containing index.html (production mode)', () => {
    loadModule({ isDev: false });
    createMainWindow();
    expect(mockWindowInstance.loadFile).toHaveBeenCalledTimes(1);
    expect(mockWindowInstance.loadFile.mock.calls[0][0]).toContain('index.html');
  });

  test('calls loadURL with ELECTRON_RENDERER_URL in dev mode', () => {
    loadModule({ isDev: true, rendererUrl: 'http://localhost:5173' });
    createMainWindow();
    expect(mockWindowInstance.loadURL).toHaveBeenCalledWith('http://localhost:5173');
    expect(mockWindowInstance.loadFile).not.toHaveBeenCalled();
  });

  test('falls back to loadFile when in dev mode but no ELECTRON_RENDERER_URL', () => {
    loadModule({ isDev: true });
    createMainWindow();
    expect(mockWindowInstance.loadFile).toHaveBeenCalledTimes(1);
    expect(mockWindowInstance.loadURL).not.toHaveBeenCalled();
  });
});

// --------------------------------
// createMainWindow — lifecycle events
// --------------------------------
describe('createMainWindow — lifecycle events', () => {
  test('registers a ready-to-show once listener', () => {
    loadModule();
    createMainWindow();
    const call = mockWindowInstance.once.mock.calls.find(([ev]: [string]) => ev === 'ready-to-show');
    expect(call).toBeDefined();
  });

  test('ready-to-show handler calls show()', () => {
    loadModule();
    createMainWindow();
    const call = mockWindowInstance.once.mock.calls.find(([ev]: [string]) => ev === 'ready-to-show');
    call![1](); // invoke handler
    expect(mockWindowInstance.show).toHaveBeenCalledTimes(1);
  });

  test('registers a closed on listener', () => {
    loadModule();
    createMainWindow();
    const call = mockWindowInstance.on.mock.calls.find(([ev]: [string]) => ev === 'closed');
    expect(call).toBeDefined();
  });

  test('does NOT open DevTools in production mode', () => {
    loadModule({ isDevelopment: false });
    createMainWindow();
    expect(mockWindowInstance.webContents.openDevTools).not.toHaveBeenCalled();
  });

  test('opens DevTools in development mode', () => {
    loadModule({ isDevelopment: true });
    createMainWindow();
    expect(mockWindowInstance.webContents.openDevTools).toHaveBeenCalledTimes(1);
  });
});

// --------------------------------
// createMainWindow — permission handler
// --------------------------------
describe('createMainWindow — permission handler', () => {
  test('registers setPermissionRequestHandler', () => {
    loadModule();
    createMainWindow();
    expect(mockWindowInstance.webContents.session.setPermissionRequestHandler)
      .toHaveBeenCalledTimes(1);
  });

  test.each(['media', 'microphone', 'audioCapture'])(
    'allows %s permission',
    (permission) => {
      loadModule();
      createMainWindow();
      const handler = mockWindowInstance.webContents.session.setPermissionRequestHandler.mock.calls[0][0];
      const cb = jest.fn();
      handler({}, permission, cb);
      expect(cb).toHaveBeenCalledWith(true);
    }
  );

  test.each(['camera', 'geolocation', 'notifications'])(
    'denies %s permission',
    (permission) => {
      loadModule();
      createMainWindow();
      const handler = mockWindowInstance.webContents.session.setPermissionRequestHandler.mock.calls[0][0];
      const cb = jest.fn();
      handler({}, permission, cb);
      expect(cb).toHaveBeenCalledWith(false);
    }
  );

  test('allows fullscreen for the exact app main frame, including hash navigation', () => {
    loadModule();
    createMainWindow();
    const appUrl = require('url').pathToFileURL(mockWindowInstance.loadFile.mock.calls[0][0]).href;
    mockWindowInstance.webContents.getURL.mockReturnValue(`${appUrl}#studio`);
    const handler = mockWindowInstance.webContents.session.setPermissionRequestHandler.mock.calls[0][0];
    const cb = jest.fn();
    handler(mockWindowInstance.webContents, 'fullscreen', cb, { isMainFrame: true, requestingUrl: `${appUrl}#studio` });
    expect(cb).toHaveBeenCalledWith(true);
  });

  test.each(['foreign contents', 'subframe', 'different file', 'remote URL', 'different loaded URL', 'missing details'])(
    'denies fullscreen from %s', (kind) => {
      loadModule();
      createMainWindow();
      const appUrl = require('url').pathToFileURL(mockWindowInstance.loadFile.mock.calls[0][0]).href;
      mockWindowInstance.webContents.getURL.mockReturnValue(kind === 'different loaded URL' ? 'https://example.invalid/' : appUrl);
      const details = { isMainFrame: kind !== 'subframe', requestingUrl:
        kind === 'different file' ? appUrl.replace('index.html', 'other.html') : kind === 'remote URL' ? 'https://example.invalid/' : appUrl };
      const handler = mockWindowInstance.webContents.session.setPermissionRequestHandler.mock.calls[0][0];
      const cb = jest.fn();
      handler(kind === 'foreign contents' ? { getURL: () => appUrl } : mockWindowInstance.webContents,
        'fullscreen', cb, kind === 'missing details' ? undefined : details);
      expect(cb).toHaveBeenCalledWith(false);
    }
  );

  test('allows the configured development renderer but not a prefix lookalike', () => {
    loadModule({ isDev: true, rendererUrl: 'http://localhost:5173/' });
    createMainWindow();
    mockWindowInstance.webContents.getURL.mockReturnValue('http://localhost:5173/#studio');
    const handler = mockWindowInstance.webContents.session.setPermissionRequestHandler.mock.calls[0][0];
    const cb = jest.fn();
    handler(mockWindowInstance.webContents, 'fullscreen', cb, { isMainFrame: true, requestingUrl: 'http://localhost:5173/#studio' });
    expect(cb).toHaveBeenLastCalledWith(true);
    handler(mockWindowInstance.webContents, 'fullscreen', cb, { isMainFrame: true, requestingUrl: 'http://localhost:5173.evil.invalid/' });
    expect(cb).toHaveBeenLastCalledWith(false);
  });
});
