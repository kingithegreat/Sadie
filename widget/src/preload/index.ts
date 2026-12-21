import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';
import { debug as logDebug } from '../shared/logger';
import type { StudioOutputSpec } from '../shared/media-output';
import type { CaptionStyle } from '../shared/caption-style';
import type { StoryboardFrameProviderId } from '../shared/storyboard-frame-providers';
import type { WorkspaceFileActionRequest, WorkspaceRecoveryState, WorkspaceSaveOptions } from '../shared/workspace-file-types';
import type { WorkspaceLanguageRequest } from '../shared/workspace-language-types';
import type { ProjectToolsRequest } from '../shared/workspace-project-tools-types';
import type { LspRequest } from '../shared/workspace-lsp-types';
import type { WorkspaceGitActionRequest } from '../shared/workspace-git-action-types';
import type { WorkspaceDebugRequest } from '../shared/workspace-debug-types';
import type { WorkspaceTestRequest } from '../shared/workspace-test-types';
import type { WorkspaceTaskRequest, WorkspaceTaskEvent } from '../shared/workspace-task-types';
import type { WorkspaceTerminalCreateRequest, WorkspaceTerminalEvent } from '../shared/workspace-terminal-types';
import type { WorkspaceAiTurn, WorkspaceCheckpointRestoreOptions, WorkspaceCheckpointRunRestoreOptions } from '../shared/workspace-ai-types';

/** Catch handler for fire-and-forget ops — logs instead of silently swallowing */
function safeCatch(e: unknown) { console.error('[HomeBot-CATCH]', e); }

// Renderer diagnostics buffer
(global as any).__HOMEBOT_RENDERER_LOG_BUFFER ??= [];
const MAX_RENDERER_LOG_BUFFER = 500;

function appendRendererBuffer(entry: string) {
  try {
    const buffer = ((global as any).__HOMEBOT_RENDERER_LOG_BUFFER = (global as any).__HOMEBOT_RENDERER_LOG_BUFFER || []);
    buffer.push(entry);
    if (buffer.length > MAX_RENDERER_LOG_BUFFER) {
      buffer.splice(0, buffer.length - MAX_RENDERER_LOG_BUFFER);
    }
  } catch (e) { safeCatch(e); }
}

function pushRendererLog(line: string) {
  appendRendererBuffer(`[RENDERER] ${String(line)}`);
  try { ipcRenderer.send('homebot:append-renderer-log', String(line)); } catch (e) { safeCatch(e); }
}

// Use canonical shared types for the preload API
import {
  HomeBotRequest,
  HomeBotRequestWithImages,
  HomeBotResponse,
  ConnectionStatus,
  ElectronAPI,
  PerfStatSummary,
  Settings,
  StoredConversation,
  ConversationStore,
  MemoryResult,
  Message,
} from '../shared/types';
import { IPC_SEND_MESSAGE } from '../shared/constants';
import { NAV_CHANNEL, type NavRequest } from '../shared/navigation';
import type { NarrationEngine } from '../shared/narration';

// No local duplicate ElectronAPI — we import the canonical type above and ensure our implementation matches it.

// Whitelist of allowed IPC channels
const ALLOWED_CHANNELS = {
  SEND: IPC_SEND_MESSAGE,
  RECEIVE: 'homebot:reply',
  GET_SETTINGS: 'homebot:get-settings',
  GET_MODE: 'homebot:get-mode',
  SAVE_SETTINGS: 'homebot:save-settings',
  HAS_PERMISSION: 'homebot:has-permission',
  RESET_PERMISSIONS: 'homebot:reset-permissions',
  EXPORT_CONSENT: 'homebot:export-consent',
  LIST_CUSTOM_MODELS: 'homebot:list-custom-llm-models',
  CHECK_SUBSCRIPTION_CLI: 'homebot:check-subscription-cli',
  LIST_MEDIA_CAPABILITIES: 'homebot:list-media-capabilities',
  READ_CONSENT_LOG: 'homebot:read-consent-log',
  READ_TELEMETRY_EVENTS: 'homebot:read-telemetry-events',
  READ_PERMISSION_AUDIT: 'homebot:read-permission-audit',
  GET_SUPERVISOR_STATUS: 'homebot:get-supervisor-status',
  GET_CRM_ACTIVITY: 'homebot:get-crm-activity',
  SUPERVISOR_STATUS_PUSH: 'homebot:supervisor-status',
  GET_BATCH_SUMMARIES: 'homebot:get-batch-summaries',
  GET_CRM_DASHBOARD: 'homebot:get-crm-dashboard',
  CLIPBOARD_WRITE: 'homebot:clipboard-write',
  BATCH_SUMMARY_PUSH: 'homebot:batch-summary',
  // Interactive terminal panel
  TERMINAL_CREATE: 'homebot:terminal:create',
  TERMINAL_RUN: 'homebot:terminal:run',
  TERMINAL_KILL: 'homebot:terminal:kill',
  TERMINAL_CLOSE: 'homebot:terminal:close',
  TERMINAL_STATUS: 'homebot:terminal:status',
  TERMINAL_OUTPUT_PUSH: 'homebot:terminal:output',
  TERMINAL_EXIT_PUSH: 'homebot:terminal:exit',
  // Explorer + code editor
  WORKSPACE_ROOT: 'homebot:workspace:root',
  WORKSPACE_LIST: 'homebot:workspace:list',
  WORKSPACE_READ: 'homebot:workspace:read',
  WORKSPACE_SAVE: 'homebot:workspace:save',
  WORKSPACE_FILE_ACTION: 'homebot:workspace:file-action',
  WORKSPACE_CHOOSE_PROJECT: 'homebot:workspace:choose-project',
  WORKSPACE_RECENT_PROJECTS: 'homebot:workspace:recent-projects',
  WORKSPACE_RECOVERY_LOAD: 'homebot:workspace:recovery-load',
  WORKSPACE_RECOVERY_SAVE: 'homebot:workspace:recovery-save',
  WORKSPACE_LANGUAGE: 'homebot:workspace:language',
  WORKSPACE_IDE_SETTINGS: 'homebot:workspace:ide-settings',
  WORKSPACE_PROJECT_TOOLS: 'homebot:workspace:project-tools',
  WORKSPACE_LSP: 'homebot:workspace:lsp',
  WORKSPACE_GIT_ACTION: 'homebot:workspace:git-action',
  WORKSPACE_DEBUG: 'homebot:workspace:debug',
  WORKSPACE_TESTS: 'homebot:workspace:tests',
  WORKSPACE_AI_SESSION: 'homebot:workspace-ai:session',
  WORKSPACE_AI_SAVE_SESSION: 'homebot:workspace-ai:save-session',
  WORKSPACE_AI_PREPARE_PLAN: 'homebot:workspace-ai:prepare-plan',
  WORKSPACE_AI_APPROVE_PLAN: 'homebot:workspace-ai:approve-plan',
  WORKSPACE_AI_RULES: 'homebot:workspace-ai:rules',
  WORKSPACE_CODE_SEARCH: 'homebot:workspace-ai:search',
  WORKSPACE_CODE_COMPLETE: 'homebot:workspace-ai:complete',
  WORKSPACE_CODE_COMPLETE_SETUP: 'homebot:workspace-ai:complete-setup',
  WORKSPACE_CHECKPOINTS: 'homebot:workspace-ai:checkpoints',
  WORKSPACE_CHECKPOINT_COMPARE: 'homebot:workspace-ai:checkpoint-diff',
  WORKSPACE_CHECKPOINT_RESTORE: 'homebot:workspace-ai:restore',
  WORKSPACE_AI_MCP: 'homebot:workspace-ai:mcp',
  WORKSPACE_CHECKPOINT_COMPARE_RUN: 'homebot:workspace-ai:compare-run',
  WORKSPACE_CHECKPOINT_RESTORE_RUN: 'homebot:workspace-ai:restore-run',
  WORKSPACE_TRUSTED_FOLDERS: 'homebot:workspace-ai:trusted-folders',
  WORKSPACE_REVOKE_FOLDER: 'homebot:workspace-ai:revoke-folder',
  WORKSPACE_SEARCH: 'homebot:workspace:search',
  WORKSPACE_REPLACE: 'homebot:workspace:replace',
  WORKSPACE_GIT_STATUS: 'homebot:workspace:git-status',
  WORKSPACE_GIT_STAGE: 'homebot:workspace:git-stage',
  WORKSPACE_GIT_UNSTAGE: 'homebot:workspace:git-unstage',
  WORKSPACE_GIT_COMMIT: 'homebot:workspace:git-commit',
  WORKSPACE_GIT_BRANCHES: 'homebot:workspace:git-branches',
  WORKSPACE_GIT_CHECKOUT: 'homebot:workspace:git-checkout',
  WORKSPACE_PROPOSALS: 'homebot:workspace:proposals',
  WORKSPACE_PROPOSAL_ACCEPT: 'homebot:workspace:proposal-accept',
  WORKSPACE_PROPOSAL_REJECT: 'homebot:workspace:proposal-reject',
  ASSISTANT_TOOL_ACTIVITY: 'homebot:assistant-tool-activity',
  CLEAR_PERMISSION_AUDIT: 'homebot:clear-permission-audit',
  EXPORT_PERMISSION_AUDIT: 'homebot:export-permission-audit',
  SHOW_WINDOW: 'homebot:show-window',
  HIDE_WINDOW: 'homebot:hide-window',
  STREAM_SEND: 'homebot:stream-message',
  AUTOMATION_IMAGE_GENERATE: 'homebot:automation:image:generate',
  STREAM_CHUNK: 'homebot:stream-chunk',
  STREAM_END: 'homebot:stream-end',
  STREAM_ERROR: 'homebot:stream-error',
  CONFIRMATION_REQUEST: 'homebot:confirmation-request',
  CONFIRMATION_RESPONSE: 'homebot:confirmation-response',
  PERMISSION_REQUEST: 'homebot:permission-request',
  PERMISSION_RESPONSE: 'homebot:permission-response',
  GET_ENV: 'homebot:get-env',
  GET_CONFIG_PATH: 'homebot:get-config-path',
  GET_GENERATED_IMAGE: 'homebot:get-generated-image',
  MEDIA_TRIM_CLIP: 'homebot:media:trim-clip',
  MEDIA_SPLICE_VIDEO: 'homebot:media:splice-video',
  WORKSPACE_TASK_LIST: 'homebot:workspace:tasks:list',
  WORKSPACE_TASK_RUN: 'homebot:workspace:tasks:run',
  WORKSPACE_TASK_STOP: 'homebot:workspace:tasks:stop',
  WORKSPACE_TASK_STATUS: 'homebot:workspace:tasks:status',
  WORKSPACE_TASK_EVENT: 'homebot:workspace:tasks:event',
  WORKSPACE_TERMINAL_PROFILES: 'homebot:workspace:terminal:profiles',
  WORKSPACE_TERMINAL_LIST: 'homebot:workspace:terminal:list',
  WORKSPACE_TERMINAL_CREATE: 'homebot:workspace:terminal:create',
  WORKSPACE_TERMINAL_WRITE: 'homebot:workspace:terminal:write',
  WORKSPACE_TERMINAL_RESIZE: 'homebot:workspace:terminal:resize',
  WORKSPACE_TERMINAL_INTERRUPT: 'homebot:workspace:terminal:interrupt',
  WORKSPACE_TERMINAL_CLOSE: 'homebot:workspace:terminal:close',
  WORKSPACE_TERMINAL_EVENT: 'homebot:workspace:terminal:event',
};

// Listen for router logs forwarded from main so tests and Playwright traces
// can capture them in renderer console output. This is intentionally lightweight
// and will not affect production behaviour.
try {
  ipcRenderer.on('homebot:router-log', (_ev, line) => {
    try {
      console.log('[ROUTER-LOG]', line);
      appendRendererBuffer(`[ROUTER] ${String(line)}`);
    } catch (e) { safeCatch(e); }
  });
} catch (e) { safeCatch(e); }

// Create the API object
const electronAPI: ElectronAPI = {
  /**
   * Send a message to HomeBot backend
   */
  sendMessage: async (request: HomeBotRequest): Promise<HomeBotResponse> => {
    logDebug('[Preload] IPC invoke', ALLOWED_CHANNELS.SEND, { messagePreview: String(request?.message).substring(0, 120) });
    try { pushRendererLog(`IPC invoke ${ALLOWED_CHANNELS.SEND} preview=${String(request?.message).substring(0,120)}`); } catch (e) { safeCatch(e); }
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.SEND, request);
  },

  // Start a streaming request. Non-blocking; return a Promise<void> to match shared types
  sendStreamMessage: async (request: HomeBotRequestWithImages): Promise<void> => {
    logDebug('[Preload] IPC send', ALLOWED_CHANNELS.STREAM_SEND, { streamId: (request as any)?.streamId, messagePreview: String(request?.message).substring(0,120) });
    try { pushRendererLog(`IPC send ${ALLOWED_CHANNELS.STREAM_SEND} streamId=${(request as any)?.streamId}`); } catch (e) { safeCatch(e); }
    ipcRenderer.send(ALLOWED_CHANNELS.STREAM_SEND, request);
    // Fire-and-forget; return a resolved promise so callers can await
    return Promise.resolve();
  },

  /**
   * Listen for messages from HomeBot backend
   * Returns an unsubscribe function
   */
  onMessage: (callback: (data: any) => void) => {
    const listener = (_event: IpcRendererEvent, data: any) => {
      callback(data);
    };

    ipcRenderer.on(ALLOWED_CHANNELS.RECEIVE, listener);

    // Return cleanup function
    return () => {
      ipcRenderer.removeListener(ALLOWED_CHANNELS.RECEIVE, listener);
    };
  },

  onStreamChunk: (cb: (data: { streamId?: string; chunk: string }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => {
      // Expecting data = { streamId?: string, chunk: string }
      cb(data as { streamId?: string; chunk: string });
    };
    ipcRenderer.on(ALLOWED_CHANNELS.STREAM_CHUNK, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.STREAM_CHUNK, listener);
  },

  // Convenience grouped subscription: subscribe by streamId and receive
  // chunk/end/error callbacks that are filtered for that stream only.
  subscribeToStream: (streamId: string, handlers: {
    onStreamChunk?: (data: { streamId?: string; chunk: string }) => void;
    onStreamEnd?: (data: { streamId?: string; cancelled?: boolean }) => void;
    onStreamError?: (err: { streamId?: string; error?: string }) => void;
  }) => {
    const { onStreamChunk, onStreamEnd, onStreamError } = handlers || {};

    const chunkListener = (_ev: IpcRendererEvent, data: any) => {
      if (!data || data.streamId !== streamId) return;
      if (typeof onStreamChunk === 'function') onStreamChunk(data as { streamId?: string; chunk: string });
    };

    const endListener = (_ev: IpcRendererEvent, data: any) => {
      if (!data || data.streamId !== streamId) return;
      if (typeof onStreamEnd === 'function') onStreamEnd(data as { streamId?: string; cancelled?: boolean });
    };

    const errorListener = (_ev: IpcRendererEvent, data: any) => {
      if (!data || data.streamId !== streamId) return;
      if (typeof onStreamError === 'function') onStreamError(data as { streamId?: string; error?: string; message?: string; recoveryHint?: any });
    };

    ipcRenderer.on(ALLOWED_CHANNELS.STREAM_CHUNK, chunkListener);
    ipcRenderer.on(ALLOWED_CHANNELS.STREAM_END, endListener);
    ipcRenderer.on(ALLOWED_CHANNELS.STREAM_ERROR, errorListener);

    return () => {
      ipcRenderer.removeListener(ALLOWED_CHANNELS.STREAM_CHUNK, chunkListener);
      ipcRenderer.removeListener(ALLOWED_CHANNELS.STREAM_END, endListener);
      ipcRenderer.removeListener(ALLOWED_CHANNELS.STREAM_ERROR, errorListener);
    };
  },

  onStreamEnd: (cb: (data: { streamId?: string; cancelled?: boolean }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => cb(data as { streamId?: string; cancelled?: boolean });
    ipcRenderer.on(ALLOWED_CHANNELS.STREAM_END, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.STREAM_END, listener);
  },

  onStreamError: (cb: (data: { streamId?: string; error?: string }) => void) => {
    const listener = (_ev: IpcRendererEvent, err: any) => cb(err as { streamId?: string; error?: string });
    ipcRenderer.on(ALLOWED_CHANNELS.STREAM_ERROR, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.STREAM_ERROR, listener);
  },

  // Confirmation request/response for dangerous operations
  onConfirmationRequest: (cb: (data: { confirmationId: string; message: string; streamId: string; title?: string; confirmLabel?: string; rejectLabel?: string }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => cb(data);
    ipcRenderer.on(ALLOWED_CHANNELS.CONFIRMATION_REQUEST, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.CONFIRMATION_REQUEST, listener);
  },

  onPermissionRequest: (cb: (data: { requestId: string; missingPermissions: string[]; reason: string; streamId?: string; timeoutMs?: number }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => cb(data);
    ipcRenderer.on(ALLOWED_CHANNELS.PERMISSION_REQUEST, listener);
    // E2E diagnostic: expose the last permission request to the renderer global for tests
    const debugListener = (_ev: IpcRendererEvent, data: any) => {
      try { (global as any).__lastPermissionRequest = data; } catch (e) { safeCatch(e); }
    };
    ipcRenderer.on(ALLOWED_CHANNELS.PERMISSION_REQUEST, debugListener);
    return () => {
      ipcRenderer.removeListener(ALLOWED_CHANNELS.PERMISSION_REQUEST, listener);
      ipcRenderer.removeListener(ALLOWED_CHANNELS.PERMISSION_REQUEST, debugListener);
    };
  },

  sendPermissionResponse: (requestId: string, decision: 'allow_once'|'always_allow'|'cancel', missingPermissions?: string[]) => {
    ipcRenderer.send(ALLOWED_CHANNELS.PERMISSION_RESPONSE, { requestId, decision, missingPermissions });
  },

  sendConfirmationResponse: (confirmationId: string, confirmed: boolean) => {
    ipcRenderer.send(ALLOWED_CHANNELS.CONFIRMATION_RESPONSE, { confirmationId, confirmed });
  },

  // removeStreamListeners is intentionally not exposed in the canonical API; use returned unsubscribes instead.

  // Cancel a running stream by id. If no id is provided, cancels all.
  cancelStream: (streamId?: string) => {
    logDebug('[Preload] IPC send', 'homebot:stream-cancel', { streamId });
    try { pushRendererLog(`IPC send homebot:stream-cancel streamId=${streamId}`); } catch (e) { safeCatch(e); }
    ipcRenderer.send('homebot:stream-cancel', { streamId });
  },

  // Window show/hide event helpers
  onShowWindow: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on(ALLOWED_CHANNELS.SHOW_WINDOW, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.SHOW_WINDOW, listener);
  },

  onHideWindow: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on(ALLOWED_CHANNELS.HIDE_WINDOW, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.HIDE_WINDOW, listener);
  },

  onReminderFired: (cb: (data: { message: string; label: string }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: { message: string; label: string }) => cb(data);
    ipcRenderer.on('homebot:reminder-fired', listener);
    return () => ipcRenderer.removeListener('homebot:reminder-fired', listener);
  },

  onVoiceWake: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('homebot:voice-wake', listener);
    return () => ipcRenderer.removeListener('homebot:voice-wake', listener);
  },

  onHardwareProfileApplied: (cb: (data: { profile: string; vramGB: number; gpuName: string | null }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => cb(data);
    ipcRenderer.on('homebot:hardware-profile-applied', listener);
    return () => ipcRenderer.removeListener('homebot:hardware-profile-applied', listener);
  },

  onConfigRecovered: (cb: (data: { reason: string; backupPath: string | null; timestamp: string }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => cb(data);
    ipcRenderer.on('homebot:config-recovered', listener);
    return () => ipcRenderer.removeListener('homebot:config-recovered', listener);
  },

  // The assistant taking the user to another part of the app, with whatever
  // they were just discussing carried along in `payload`.
  onNavigate: (cb: (request: NavRequest) => void) => {
    const listener = (_ev: IpcRendererEvent, request: NavRequest) => cb(request);
    ipcRenderer.on(NAV_CHANNEL, listener);
    return () => ipcRenderer.removeListener(NAV_CHANNEL, listener);
  },

  onProactiveBriefing: (cb: (data: { content: string }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: { content: string }) => cb(data);
    ipcRenderer.on('homebot:proactive-briefing', listener);
    return () => ipcRenderer.removeListener('homebot:proactive-briefing', listener);
  },

  onOllamaStatus: (cb: (data: { online: boolean; url: string }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => cb(data);
    ipcRenderer.on('homebot:ollama-status', listener);
    return () => ipcRenderer.removeListener('homebot:ollama-status', listener);
  },

  onModelFallback: (cb: (data: { from: string; to: string }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => cb(data);
    ipcRenderer.on('homebot:model-fallback', listener);
    return () => ipcRenderer.removeListener('homebot:model-fallback', listener);
  },

  onConversationCompacted: (cb: (data: { conversationId: string; originalCount: number; compactedCount: number }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => cb(data);
    ipcRenderer.on('homebot:conversation-compacted', listener);
    return () => ipcRenderer.removeListener('homebot:conversation-compacted', listener);
  },

  removeShowWindowListener: () => {
    ipcRenderer.removeAllListeners(ALLOWED_CHANNELS.SHOW_WINDOW);
  },

  removeHideWindowListener: () => {
    ipcRenderer.removeAllListeners(ALLOWED_CHANNELS.HIDE_WINDOW);
  },

  /**
   * Get user settings from main process
   */
  /**
   * Skills: list the SKILL.md folders, and open that folder in Explorer.
   * Exposed here AND consumed by SettingsPanel — an IPC channel with no
   * renderer caller is dead code that reads as a working feature.
   */
  /**
   * Browser side panel. The renderer owns layout — it measures where the panel
   * sits and sends those bounds, because a BrowserView floats above the page
   * and main has no idea what the CSS did.
   */
  browserAttach: async (url?: string, bounds?: any): Promise<any> =>
    await ipcRenderer.invoke('homebot:browser:attach', url, bounds),
  browserDetach: async (): Promise<any> =>
    await ipcRenderer.invoke('homebot:browser:detach'),
  browserBounds: async (bounds: any): Promise<any> =>
    await ipcRenderer.invoke('homebot:browser:bounds', bounds),
  browserNavigate: async (url: string): Promise<any> =>
    await ipcRenderer.invoke('homebot:browser:navigate', url),
  browserBack: async (): Promise<any> => await ipcRenderer.invoke('homebot:browser:back'),
  browserForward: async (): Promise<any> => await ipcRenderer.invoke('homebot:browser:forward'),
  browserReload: async (): Promise<any> => await ipcRenderer.invoke('homebot:browser:reload'),
  /** PNG of the live page — the "let HomeBot look at this" path. */
  browserCapture: async (): Promise<any> => await ipcRenderer.invoke('homebot:browser:capture'),
  /** Push updates: url/title/loading/canGoBack change as the user browses. */
  onBrowserState: (cb: (state: any) => void): (() => void) => {
    const listener = (_e: any, state: any) => cb(state);
    ipcRenderer.on('homebot:browser:state', listener);
    return () => ipcRenderer.removeListener('homebot:browser:state', listener);
  },

  /**
   * Ask the ROUTER which model answers a message sent right now. The header
   * displays this instead of re-deriving the decision from its own settings
   * copy — the second derivation is where every lying-header bug came from.
   */
  resolveActiveModel: async (): Promise<any> =>
    await ipcRenderer.invoke('homebot:resolve-active-model'),

  /** What HomeBot changed this session, and the diff for one change. */
  changesList: async (): Promise<any> => await ipcRenderer.invoke('homebot:changes-list'),
  changesDiff: async (id: string): Promise<any> => await ipcRenderer.invoke('homebot:changes-diff', id),

  /**
   * App updates. main has checked, downloaded and installed updates since the
   * updater shipped — but no preload method or renderer listener existed, so a
   * user was never told an update was available and had no way to install one.
   */
  onUpdateAvailable: (cb: (info: { version: string; releaseDate?: string }) => void): (() => void) => {
    const l = (_e: any, info: any) => cb(info);
    ipcRenderer.on('homebot:update-available', l);
    return () => ipcRenderer.removeListener('homebot:update-available', l);
  },
  onUpdateProgress: (cb: (p: { percent: number; transferred?: number; total?: number }) => void): (() => void) => {
    const l = (_e: any, p: any) => cb(p);
    ipcRenderer.on('homebot:update-progress', l);
    return () => ipcRenderer.removeListener('homebot:update-progress', l);
  },
  onUpdateDownloaded: (cb: () => void): (() => void) => {
    const l = () => cb();
    ipcRenderer.on('homebot:update-downloaded', l);
    return () => ipcRenderer.removeListener('homebot:update-downloaded', l);
  },
  downloadUpdate: async (): Promise<any> => await ipcRenderer.invoke('homebot:download-update'),
  installUpdate: async (): Promise<any> => await ipcRenderer.invoke('homebot:install-update'),

  skillsList: async (): Promise<any> => {
    return await ipcRenderer.invoke('homebot:skills-list');
  },

  skillsOpenFolder: async (): Promise<any> => {
    return await ipcRenderer.invoke('homebot:skills-open-folder');
  },

  getSettings: async (): Promise<Settings> => {
    logDebug('[Preload] IPC invoke', ALLOWED_CHANNELS.GET_SETTINGS);
    try { pushRendererLog(`IPC invoke ${ALLOWED_CHANNELS.GET_SETTINGS}`); } catch (e) { safeCatch(e); }
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.GET_SETTINGS) as Settings;
  },

  /**
   * Save user settings to main process
   */
  saveSettings: async (settings: Partial<Settings>): Promise<Settings> => {
    // saveSettings returns the updated settings (wrapped in { success:true, data })
    logDebug('[Preload] IPC invoke', ALLOWED_CHANNELS.SAVE_SETTINGS, { keys: Object.keys(settings || {}) });
    try { pushRendererLog(`IPC invoke ${ALLOWED_CHANNELS.SAVE_SETTINGS} keys=${Object.keys(settings || {}).join(',')}`); } catch (e) { safeCatch(e); }
    const result: any = await ipcRenderer.invoke(ALLOWED_CHANNELS.SAVE_SETTINGS, settings);
    if (result && result.success && result.data) {
      return result.data as Settings;
    }
    throw new Error(result?.error || 'Settings could not be saved. Please try again.');
  },

  listCustomLLMModels: async (config: { apiUrl: string; apiKey?: string; provider?: string }) => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.LIST_CUSTOM_MODELS, config);
  },

  checkSubscriptionCli: async (provider: 'codex' | 'claude-code' | 'antigravity') => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.CHECK_SUBSCRIPTION_CLI, provider);
  },

  listMediaCapabilities: async (options?: { refresh?: boolean }) => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.LIST_MEDIA_CAPABILITIES, options);
  },

  resetPermissions: async (): Promise<Settings> => {
    const r = await ipcRenderer.invoke(ALLOWED_CHANNELS.RESET_PERMISSIONS);
    if (r && r.success && r.data) return r.data as Settings;
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.GET_SETTINGS) as Settings;
  },

  exportTelemetryConsent: async (): Promise<{ success: boolean; path?: string; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.EXPORT_CONSENT);
  },

  readDebugLogs: async (): Promise<{ success: boolean; rendererLogs?: string[]; mainLogs?: string[]; conversationStore?: any; error?: string }> => {
    return await ipcRenderer.invoke('homebot:read-debug-logs');
  },

  getPerfAggregates: async (): Promise<{ startup: PerfStatSummary; firstToken: PerfStatSummary }> => {
    return await ipcRenderer.invoke('homebot:get-perf-aggregates');
  },

  getPerfHistory: async (limit?: number): Promise<{ startup: number[]; firstToken: number[] }> => {
    return await ipcRenderer.invoke('homebot:get-perf-history', typeof limit === 'number' ? limit : 20);
  },

  getMode: async (): Promise<{ demo: boolean }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.GET_MODE);
  },

  executeImageGenerate: async ({ action, payload }: { action: string; payload?: any }) => {
    logDebug('[Preload] IPC invoke', ALLOWED_CHANNELS.AUTOMATION_IMAGE_GENERATE);
    try { pushRendererLog(`IPC invoke ${ALLOWED_CHANNELS.AUTOMATION_IMAGE_GENERATE}`); } catch (e) { safeCatch(e); }
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.AUTOMATION_IMAGE_GENERATE, { action, payload });
  },

  sdCppStatus: async () => {
    return await ipcRenderer.invoke('homebot:sd-cpp:status');
  },

  sdCppSetup: async () => {
    return await ipcRenderer.invoke('homebot:sd-cpp:setup');
  },

  sdCppAutoSetup: async () => {
    return await ipcRenderer.invoke('homebot:sd-cpp:auto-setup');
  },

  onSdCppSetupProgress: (cb: (p: { phase: string; note: string; receivedMB?: number; totalMB?: number | null }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => cb(data);
    ipcRenderer.on('homebot:sd-cpp:setup-progress', listener);
    return () => ipcRenderer.removeListener('homebot:sd-cpp:setup-progress', listener);
  },

  getEnv: async (): Promise<{ isE2E: boolean; isPackagedBuild: boolean; isReleaseBuild: boolean; userDataPath: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.GET_ENV);
  },

  getConfigPath: async (): Promise<string> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.GET_CONFIG_PATH);
  },

  getGeneratedImage: async (filename: string): Promise<string | null> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.GET_GENERATED_IMAGE, filename);
  },

  // Test-only: allow invoking arbitrary channels from the renderer (only in E2E)
  // SECURITY: gated to E2E mode only — in production this throws to prevent
  // the renderer from invoking arbitrary IPC channels.
  invoke: async (channel: string, ...args: any[]) => {
    const e2e = process.env.HOMEBOT_E2E === '1' || process.env.HOMEBOT_E2E === 'true';
    if (!e2e) {
      throw new Error('invoke() is only available in E2E test mode');
    }
    return await ipcRenderer.invoke(channel, ...args);
  },

  captureScreen: async () => {
    return await ipcRenderer.invoke('homebot:capture-screen');
  },

  captureLogs: async (): Promise<{ success: boolean; path?: string; error?: string }> => {
    try {
      const r = await ipcRenderer.invoke('homebot:capture-logs');
      return r;
    } catch (e) {
      return { success: false, error: String(e) };
    }
  },

  readConsentLog: async (): Promise<{ success: boolean; data?: string; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.READ_CONSENT_LOG);
  },

  readTelemetryEvents: async (): Promise<{ success: boolean; events?: any[]; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.READ_TELEMETRY_EVENTS);
  },

  readPermissionAudit: async (): Promise<{ success: boolean; events?: any[]; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.READ_PERMISSION_AUDIT);
  },

  // ── Trust panel (Phase 2): read-only health + activity ────────────────────
  getSupervisorStatus: async (): Promise<{ success: boolean; status?: any; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.GET_SUPERVISOR_STATUS);
  },

  getCrmActivity: async (limit?: number): Promise<{ success: boolean; items?: any[]; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.GET_CRM_ACTIVITY, limit);
  },

  /** Live supervisor state-change pushes. Returns an unsubscribe function. */
  onSupervisorStatus: (callback: (change: any) => void): (() => void) => {
    const listener = (_event: unknown, change: any) => callback(change);
    ipcRenderer.on(ALLOWED_CHANNELS.SUPERVISOR_STATUS_PUSH, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.SUPERVISOR_STATUS_PUSH, listener);
  },

  getBatchSummaries: async (): Promise<{ success: boolean; summaries?: any[]; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.GET_BATCH_SUMMARIES);
  },

  /** Read-only CRM numbers for the Dashboard landing page. */
  getCrmDashboard: async (): Promise<{ success: boolean; summary?: any; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.GET_CRM_DASHBOARD);
  },

  // ── Interactive terminal ──────────────────────────────────────────────
  terminalCreate: async (cwd?: string): Promise<{ success: boolean; id?: string; cwd?: string; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.TERMINAL_CREATE, cwd);
  },
  terminalRun: async (id: string, command: string): Promise<{ success: boolean; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.TERMINAL_RUN, id, command);
  },
  terminalKill: async (id: string): Promise<{ success: boolean; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.TERMINAL_KILL, id);
  },
  terminalClose: async (id: string): Promise<{ success: boolean; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.TERMINAL_CLOSE, id);
  },
  // ── Workspace (Explorer + editor) ─────────────────────────────────────
  workspaceRoot: async (): Promise<{ success: boolean; path: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_ROOT);
  },
  workspaceList: async (dirPath: string, options?: { showHidden?: boolean }): Promise<any> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_LIST, dirPath, options);
  },
  workspaceRead: async (filePath: string): Promise<any> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_READ, filePath);
  },
  workspaceSave: async (filePath: string, content: string, options?: WorkspaceSaveOptions): Promise<any> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_SAVE, filePath, content, options);
  },
  workspaceChooseProject: async () => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_CHOOSE_PROJECT),
  workspaceRecentProjects: async (folder?: string) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_RECENT_PROJECTS, folder),
  workspaceFileAction: async (request: WorkspaceFileActionRequest) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_FILE_ACTION, request),
  workspaceRecoveryLoad: async (root: string) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_RECOVERY_LOAD, root),
  workspaceRecoverySave: async (root: string, state: WorkspaceRecoveryState) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_RECOVERY_SAVE, root, state),
  workspaceLanguage: async (request: WorkspaceLanguageRequest) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_LANGUAGE, request),
  workspaceIdeSettings: async (request: { action: 'get' | 'read' | 'save'; which?: 'settings' | 'keybindings'; text?: string }) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_IDE_SETTINGS, request),
  workspaceProjectTools: async (request: ProjectToolsRequest) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_PROJECT_TOOLS, request),
  workspaceLsp: async (request: LspRequest) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_LSP, request),
  workspaceGitAction: async (request: WorkspaceGitActionRequest) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_GIT_ACTION, request),
  workspaceDebug: async (request: WorkspaceDebugRequest) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_DEBUG, request),
  workspaceTests: async (request: WorkspaceTestRequest) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TESTS, request),
  workspaceAiSession: async (root: string) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_AI_SESSION, root),
  workspaceAiSaveSession: async (root: string, turns: WorkspaceAiTurn[]) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_AI_SAVE_SESSION, root, turns),
  workspaceAiPreparePlan: async (root: string, text: string) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_AI_PREPARE_PLAN, root, text),
  workspaceAiApprovePlan: async (root: string, id: string) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_AI_APPROVE_PLAN, root, id),
  workspaceAiRules: async (root: string) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_AI_RULES, root),
  workspaceCodeSearch: async (root: string, query: string, semantic?: boolean) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_CODE_SEARCH, root, query, semantic),
  workspaceCodeComplete: async (root: string, prefix: string, suffix: string) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_CODE_COMPLETE, root, prefix, suffix),
  workspaceCodeCompleteSetup: async () => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_CODE_COMPLETE_SETUP),
  workspaceCheckpointList: async (root: string) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_CHECKPOINTS, root),
  workspaceCheckpointCompare: async (root: string, id: string) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_CHECKPOINT_COMPARE, root, id),
  workspaceCheckpointRestore: async (root: string, id: string, options?: WorkspaceCheckpointRestoreOptions) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_CHECKPOINT_RESTORE, root, id, options),
  workspaceAiMcpStatus: async () => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_AI_MCP),
  workspaceCheckpointCompareRun: async (root: string, id: string) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_CHECKPOINT_COMPARE_RUN, root, id),
  workspaceCheckpointRestoreRun: async (root: string, id: string, options?: WorkspaceCheckpointRunRestoreOptions) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_CHECKPOINT_RESTORE_RUN, root, id, options),
  workspaceTrustedFolders: async () => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TRUSTED_FOLDERS),
  workspaceRevokeFolder: async (root: string) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_REVOKE_FOLDER, root),
  workspaceSearch: async (opts: {
    pattern: string;
    directory?: string;
    file_pattern?: string;
    case_sensitive?: boolean;
  }): Promise<any> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_SEARCH, opts);
  },
  workspaceReplace: async (
    filePath: string,
    edits: Array<{ line: number; oldText: string; newText: string }>,
  ): Promise<any> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_REPLACE, filePath, edits);
  },
  workspaceGitStatus: async (folder: string): Promise<any> => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_GIT_STATUS, folder),
  workspaceGitStage: async (folder: string, files: string[]): Promise<any> => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_GIT_STAGE, folder, files),
  workspaceGitUnstage: async (folder: string, files: string[]): Promise<any> => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_GIT_UNSTAGE, folder, files),
  workspaceGitCommit: async (folder: string, message: string): Promise<any> => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_GIT_COMMIT, folder, message),
  workspaceGitBranches: async (folder: string): Promise<any> => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_GIT_BRANCHES, folder),
  workspaceGitCheckout: async (folder: string, branch: string): Promise<any> => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_GIT_CHECKOUT, folder, branch),
  workspaceProposals: async (root?: string): Promise<any> => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_PROPOSALS, root),
  workspaceProposalAccept: async (id: string, hunkIndexes: number[]): Promise<any> => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_PROPOSAL_ACCEPT, id, hunkIndexes),
  workspaceProposalReject: async (id: string): Promise<any> => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_PROPOSAL_REJECT, id),
  workspaceTaskList: async (args: { projectDir: string }) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TASK_LIST, args),
  workspaceTaskRun: async (args: WorkspaceTaskRequest) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TASK_RUN, args),
  workspaceTaskStop: async (args: { taskId: string }) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TASK_STOP, args),
  workspaceTaskStatus: async (args: { projectDir: string }) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TASK_STATUS, args),
  workspaceTerminalProfiles: async () => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TERMINAL_PROFILES),
  workspaceTerminalList: async (args: { projectDir: string }) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TERMINAL_LIST, args),
  workspaceTerminalCreate: async (args: WorkspaceTerminalCreateRequest) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TERMINAL_CREATE, args),
  workspaceTerminalWrite: async (args: { sessionId: string; data: string }) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TERMINAL_WRITE, args),
  workspaceTerminalResize: async (args: { sessionId: string; cols: number; rows: number }) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TERMINAL_RESIZE, args),
  workspaceTerminalInterrupt: async (args: { sessionId: string }) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TERMINAL_INTERRUPT, args),
  workspaceTerminalClose: async (args: { sessionId: string }) => ipcRenderer.invoke(ALLOWED_CHANNELS.WORKSPACE_TERMINAL_CLOSE, args),
  onWorkspaceTerminalEvent: (callback: (event: WorkspaceTerminalEvent) => void) => {
    const listener = (_event: unknown, event: WorkspaceTerminalEvent) => callback(event);
    ipcRenderer.on(ALLOWED_CHANNELS.WORKSPACE_TERMINAL_EVENT, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.WORKSPACE_TERMINAL_EVENT, listener);
  },
  onWorkspaceTaskEvent: (callback: (event: WorkspaceTaskEvent) => void) => {
    const listener = (_event: unknown, event: WorkspaceTaskEvent) => callback(event);
    ipcRenderer.on(ALLOWED_CHANNELS.WORKSPACE_TASK_EVENT, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.WORKSPACE_TASK_EVENT, listener);
  },

  /** Tool calls made by the external assistant (Claude Code) via the bridge.
   *  Returns an unsubscribe function. */
  onAssistantToolActivity: (callback: (info: { tool: string; allowed: boolean; error?: string }) => void): (() => void) => {
    const listener = (_event: unknown, info: any) => callback(info);
    ipcRenderer.on(ALLOWED_CHANNELS.ASSISTANT_TOOL_ACTIVITY, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.ASSISTANT_TOOL_ACTIVITY, listener);
  },

  /** Streaming stdout/stderr for a running command. Returns an unsubscribe function. */
  onTerminalOutput: (callback: (chunk: any) => void): (() => void) => {
    const listener = (_event: unknown, chunk: any) => callback(chunk);
    ipcRenderer.on(ALLOWED_CHANNELS.TERMINAL_OUTPUT_PUSH, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.TERMINAL_OUTPUT_PUSH, listener);
  },
  /** Command completion (exit code, duration, resulting cwd). Returns an unsubscribe function. */
  onTerminalExit: (callback: (exit: any) => void): (() => void) => {
    const listener = (_event: unknown, exit: any) => callback(exit);
    ipcRenderer.on(ALLOWED_CHANNELS.TERMINAL_EXIT_PUSH, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.TERMINAL_EXIT_PUSH, listener);
  },

  /** Live batch-execution summary pushes. Returns an unsubscribe function. */
  onBatchSummary: (callback: (summary: any) => void): (() => void) => {
    const listener = (_event: unknown, summary: any) => callback(summary);
    ipcRenderer.on(ALLOWED_CHANNELS.BATCH_SUMMARY_PUSH, listener);
    return () => ipcRenderer.removeListener(ALLOWED_CHANNELS.BATCH_SUMMARY_PUSH, listener);
  },

  clearPermissionAudit: async (): Promise<{ success: boolean; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.CLEAR_PERMISSION_AUDIT);
  },

  exportPermissionAudit: async (): Promise<{ success: boolean; path?: string; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.EXPORT_PERMISSION_AUDIT);
  },

  getAnalyticsSummary: async (): Promise<{ success: boolean; summary?: any; error?: string }> => {
    return await ipcRenderer.invoke('homebot:get-analytics-summary');
  },

  detectGpuVram: async () => {
    return await ipcRenderer.invoke('homebot:detect-gpu-vram');
  },

  runDiagnostics: async () => {
    return await ipcRenderer.invoke('homebot:run-diagnostics');
  },
  createProblemReport: async (note?: string): Promise<{ success: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke('homebot:problem-report:create', note),
  showProblemReport: async (file: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('homebot:problem-report:show', file),

  exportSettings: async () => {
    return await ipcRenderer.invoke('homebot:export-settings');
  },

  importSettings: async (filePath: string) => {
    return await ipcRenderer.invoke('homebot:import-settings', filePath);
  },

  parseDocument: async (filePath: string) => {
    return await ipcRenderer.invoke('homebot:parse-document', filePath);
  },

  writeDocument: async (filePath: string, content: string) => {
    return await ipcRenderer.invoke('homebot:write-document', filePath, content);
  },

  pullModel: async (modelName: string) => {
    return await ipcRenderer.invoke('homebot:pull-model', modelName);
  },

  pullModelStream: async (modelName: string) => {
    return await ipcRenderer.invoke('homebot:pull-model-stream', modelName);
  },

  onPullModelProgress: (cb: (data: { model: string; status: string; percent: number | null; completedMB: number | null; totalMB: number | null }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => cb(data);
    ipcRenderer.on('homebot:pull-model-progress', listener);
    return () => ipcRenderer.removeListener('homebot:pull-model-progress', listener);
  },

  checkOllamaInstalled: async () => {
    return await ipcRenderer.invoke('homebot:check-ollama-installed');
  },

  downloadOllama: async () => {
    return await ipcRenderer.invoke('homebot:download-ollama');
  },

  onOllamaDownloadProgress: (cb: (data: { stage: 'downloading' | 'installing' | 'starting' | 'ready'; percent: number; downloadedMB?: number; totalMB?: number }) => void) => {
    const listener = (_ev: IpcRendererEvent, data: any) => cb(data);
    ipcRenderer.on('homebot:ollama-download-progress', listener);
    return () => { ipcRenderer.removeListener('homebot:ollama-download-progress', listener); };
  },

  startOllama: async () => {
    return await ipcRenderer.invoke('homebot:start-ollama');
  },

  listOllamaModels: async () => {
    return await ipcRenderer.invoke('homebot:list-ollama-models');
  },

  deleteOllamaModel: async (modelName: string) => {
    return await ipcRenderer.invoke('homebot:delete-ollama-model', modelName);
  },

  hasPermission: async (toolName: string): Promise<{ success: boolean; allowed?: boolean; error?: string }> => {
    return await ipcRenderer.invoke(ALLOWED_CHANNELS.HAS_PERMISSION, toolName);
  },

  checkConnection: async (): Promise<ConnectionStatus> => {
    logDebug('[Preload] IPC invoke', 'homebot:check-connection');
    try { pushRendererLog('IPC invoke homebot:check-connection'); } catch (e) { safeCatch(e); }
    return await ipcRenderer.invoke('homebot:check-connection');
  },

  minimizeWindow: () => ipcRenderer.send('window-minimize'),
  maximizeWindow: () => ipcRenderer.send('window-maximize'),
  closeWindow: () => ipcRenderer.send('window-close'),
  toggleWidgetMode: () => ipcRenderer.invoke('homebot:toggle-widget-mode') as Promise<boolean>,
  getWidgetMode: () => ipcRenderer.invoke('homebot:get-widget-mode') as Promise<boolean>,
  onWidgetModeChanged: (callback: (isWidget: boolean) => void) => {
    const handler = (_event: any, isWidget: boolean) => callback(isWidget);
    ipcRenderer.on('homebot:widget-mode-changed', handler);
    return () => ipcRenderer.removeListener('homebot:widget-mode-changed', handler);
  },

  // ============= Memory/Conversation APIs =============

  loadConversations: async (): Promise<MemoryResult<ConversationStore>> => {
    return await ipcRenderer.invoke('homebot:load-conversations');
  },

  getConversation: async (conversationId: string): Promise<MemoryResult<StoredConversation | null>> => {
    return await ipcRenderer.invoke('homebot:get-conversation', conversationId);
  },

  createConversation: async (title?: string): Promise<MemoryResult<StoredConversation>> => {
    return await ipcRenderer.invoke('homebot:create-conversation', title);
  },

  saveConversation: async (conversation: StoredConversation): Promise<MemoryResult> => {
    return await ipcRenderer.invoke('homebot:save-conversation', conversation);
  },

  deleteConversation: async (conversationId: string): Promise<MemoryResult> => {
    return await ipcRenderer.invoke('homebot:delete-conversation', conversationId);
  },

  compactConversation: async (conversationId: string, keepRecent?: number) => {
    return await ipcRenderer.invoke('homebot:compact-conversation', conversationId, keepRecent);
  },

  setActiveConversation: async (conversationId: string | null): Promise<MemoryResult> => {
    return await ipcRenderer.invoke('homebot:set-active-conversation', conversationId);
  },

  addMessage: async (conversationId: string, message: Message): Promise<MemoryResult> => {
    return await ipcRenderer.invoke('homebot:add-message', { conversationId, message });
  },

  updateMessage: async (conversationId: string, messageId: string, updates: Partial<Message>): Promise<MemoryResult> => {
    return await ipcRenderer.invoke('homebot:update-message', { conversationId, messageId, updates });
  },

  // Speech recognition using Windows SAPI (offline capable)
  startSpeechRecognition: async (): Promise<{ success: boolean; text: string; error?: string }> => {
    return await ipcRenderer.invoke('homebot:start-speech-recognition');
  },
  stopSpeechRecognition: async (): Promise<{ success: boolean; error?: string }> => {
    return await ipcRenderer.invoke('homebot:stop-speech-recognition');
  },
  // Whisper voice input (main/speech/whisper-ipc.ts): 16 kHz mono samples in, text out.
  whisperTranscribe: async (args: { modelId: string; language?: string; audio: Float32Array }): Promise<{ success: boolean; text?: string; error?: string }> =>
    ipcRenderer.invoke('homebot:voice:whisper-transcribe', args),
  onWhisperProgress: (cb: (p: { status: 'downloading'; percent: number }) => void) => {
    const listener = (_e: IpcRendererEvent, p: { status: 'downloading'; percent: number }) => cb(p);
    ipcRenderer.on('homebot:voice:whisper-progress', listener);
    return () => ipcRenderer.removeListener('homebot:voice:whisper-progress', listener);
  },

  // TTS (text-to-speech) — uses Web Speech API in renderer via main process
  ttsSpeak: async (text: string, rate?: number): Promise<{ success: boolean; error?: string }> => {
    return await ipcRenderer.invoke('homebot:tts-speak', text, rate);
  },
  ttsStop: async (): Promise<{ success: boolean; error?: string }> => {
    return await ipcRenderer.invoke('homebot:tts-stop');
  },
  // Voice picker: list neural voices and render a sample of one to a file.
  ttsListVoices: async (): Promise<any> => ipcRenderer.invoke('homebot:tts-list-voices'),
  ttsSampleVoice: async (voice: string, sampleText?: string, engine?: 'edge' | 'kokoro'): Promise<{ success: boolean; path?: string; error?: string; engine?: string }> =>
    ipcRenderer.invoke('homebot:tts-sample-voice', voice, sampleText, engine),

  // Scheduler — recurring / daily jobs
  schedulerList: async () => ipcRenderer.invoke('homebot:scheduler-list'),
  schedulerAdd: async (input: any) => ipcRenderer.invoke('homebot:scheduler-add', input),
  schedulerRemove: async (id: string) => ipcRenderer.invoke('homebot:scheduler-remove', id),
  schedulerToggle: async (id: string, enabled: boolean) => ipcRenderer.invoke('homebot:scheduler-toggle', id, enabled),

  // Licensing (Pro entitlement)
  // ---- Media Studio (video pipeline) ----
  moduleList: () => ipcRenderer.invoke('homebot:modules:list'),
  moduleSetEnabled: (id: string, enabled: boolean) => ipcRenderer.invoke('homebot:modules:set-enabled', id, enabled),
  onModulesChanged: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('homebot:modules:changed', listener);
    return () => ipcRenderer.removeListener('homebot:modules:changed', listener);
  },
  mediaList: async () => ipcRenderer.invoke('homebot:media:list'),
  mediaGetExportState: async (id: string) => ipcRenderer.invoke('homebot:media:export-state', id),
  youtubeConnectionStatus: async () => ipcRenderer.invoke('homebot:media:youtube:status'),
  youtubeImportCredentials: async () => ipcRenderer.invoke('homebot:media:youtube:import'),
  youtubeConnect: async () => ipcRenderer.invoke('homebot:media:youtube:connect'),
  youtubeConnectUpload: async () => ipcRenderer.invoke('homebot:media:youtube:connect-upload'),
  youtubeRefresh: async () => ipcRenderer.invoke('homebot:media:youtube:refresh'),
  youtubeCancel: async () => ipcRenderer.invoke('homebot:media:youtube:cancel'),
  youtubeRemove: async () => ipcRenderer.invoke('homebot:media:youtube:remove'),
  youtubeUpload: async (jobId: string, metadata: import('../shared/youtube-connection').YouTubeVideoMetadata) =>
    ipcRenderer.invoke('homebot:media:youtube:upload', jobId, metadata),
  gdriveConnectionStatus: async () => ipcRenderer.invoke('homebot:gdrive:status'),
  gdriveImportCredentials: async () => ipcRenderer.invoke('homebot:gdrive:import'),
  gdriveReuseYouTubeCredentials: async () => ipcRenderer.invoke('homebot:gdrive:reuse-youtube'),
  gdriveConnect: async () => ipcRenderer.invoke('homebot:gdrive:connect'),
  gdriveRefresh: async () => ipcRenderer.invoke('homebot:gdrive:refresh'),
  gdriveCancel: async () => ipcRenderer.invoke('homebot:gdrive:cancel'),
  gdriveRemove: async () => ipcRenderer.invoke('homebot:gdrive:remove'),
  gdriveSearch: async (query?: string, limit?: number) => ipcRenderer.invoke('homebot:gdrive:search', query, limit),
  musicEngineStatus: async (folderOverride?: string) => ipcRenderer.invoke('homebot:music:status', folderOverride),
  musicGenerate: async (opts: import('../shared/music-studio').GenerateMusicOptions) =>
    ipcRenderer.invoke('homebot:music:generate', opts),
  musicPlayTrack: async (trackPath: string) => ipcRenderer.invoke('homebot:music:play', trackPath),
  radioStationStatus: async () => ipcRenderer.invoke('homebot:radio:status'),
  radioStationStart: async () => ipcRenderer.invoke('homebot:radio:start'),
  radioStationStop: async () => ipcRenderer.invoke('homebot:radio:stop'),
  radioStationOpen: async () => ipcRenderer.invoke('homebot:radio:open'),
  hardwareProfile: async () => ipcRenderer.invoke('homebot:hardware:profile'),
  hardwareApplyPreset: async () => ipcRenderer.invoke('homebot:hardware:apply-preset'),
  clipStudioStatus: async () => ipcRenderer.invoke('homebot:clips:status'),
  clipStudioDetectHighlights: async (args: { sourcePath: string; targetClipSec?: number; maxClips?: number }) =>
    ipcRenderer.invoke('homebot:clips:detect-highlights', args),
  clipStudioFetchSource: async (url: string) => ipcRenderer.invoke('homebot:clips:fetch-source', url),
  clipStudioRender: async (opts: import('../shared/clip-studio').ClipRenderOptions) =>
    ipcRenderer.invoke('homebot:clips:render', opts),
  clipStudioListExports: async () => ipcRenderer.invoke('homebot:clips:list-exports'),
  clipStudioInstallYtDlp: async () => ipcRenderer.invoke('homebot:clips:install-ytdlp'),
  clipStudioRenderBatch: async (opts: import('../shared/clip-studio').BatchClipRenderOptions) =>
    ipcRenderer.invoke('homebot:clips:render-batch', opts),
  failoverStatus: async () => ipcRenderer.invoke('homebot:failover:status'),
  packagingGenerate: async (input: import('../shared/youtube-packaging').YouTubePackageInput) =>
    ipcRenderer.invoke('homebot:packaging:generate', input),
  pickVideoFile: async () => ipcRenderer.invoke('homebot:media:pick-video'),
  nbaStudioState: async (projectRoot?: string) =>
    ipcRenderer.invoke('homebot:nba-studio:state', projectRoot),
  nbaStudioAssignClip: async (args: {
    episodeId: string;
    slotId: string;
    sourceVideoPath: string;
    projectRoot?: string;
  }) => ipcRenderer.invoke('homebot:nba-studio:assign-clip', args),
  nbaStudioRemoveClip: async (args: {
    episodeId: string;
    slotId: string;
    projectRoot?: string;
  }) => ipcRenderer.invoke('homebot:nba-studio:remove-clip', args),
  nbaStudioRenderEpisode: async (
    req: import('../shared/nba-studio').NbaRenderRequest,
    projectRoot?: string,
  ) => ipcRenderer.invoke('homebot:nba-studio:render-episode', req, projectRoot),
  nbaStudioQuickOverlay: async (
    opts: import('../shared/nba-studio').NbaQuickOverlayRequest,
    projectRoot?: string,
  ) => ipcRenderer.invoke('homebot:nba-studio:quick-overlay', opts, projectRoot),
  nbaStudioOpenOutputFolder: async (projectRoot?: string) =>
    ipcRenderer.invoke('homebot:nba-studio:open-output-folder', projectRoot),
  nbaStudioCommand: async (
    command: string,
    options?: import('../shared/nba-studio').NbaStudioCommandOptions,
  ) => ipcRenderer.invoke('homebot:nba-studio:command', { command, options }),
  nbaStudioGenerateToday: async (
    options?: import('../shared/nba-studio').NbaStudioCommandOptions,
  ) => ipcRenderer.invoke('homebot:nba-studio:generate-today', options),
  nbaStudioOpenDashboard: async (apiUrl?: string) =>
    ipcRenderer.invoke('homebot:nba-studio:open-dashboard', apiUrl),
  mediaParseFeed: async (url: string) => ipcRenderer.invoke('homebot:media:parse-feed', url),
  mediaCreate: async (input: { title: string; format?: 'short' | 'long'; brief?: string; burnSubtitles?: boolean; outputSpec?: StudioOutputSpec }) =>
    ipcRenderer.invoke('homebot:media:create', input),
  mediaAdvance: async (id: string, to: string, note?: string) =>
    ipcRenderer.invoke('homebot:media:advance', id, to, note),
  mediaRun: async (id: string, action: 'script' | 'narrate' | 'render' | 'output', opts?: { voice?: string; image?: string; visuals?: string; regenerateScenes?: boolean; burnSubtitles?: boolean; captionStyle?: CaptionStyle; outputSpec?: StudioOutputSpec; variantId?: 'landscape' | 'portrait' | 'square' }) =>
    ipcRenderer.invoke('homebot:media:run', id, action, opts),
  mediaApprove: async (id: string, note?: string, expectedRenderPath?: string) =>
    ipcRenderer.invoke('homebot:media:approve', id, note, expectedRenderPath),
  mediaReject: async (id: string, revise: boolean, note?: string) =>
    ipcRenderer.invoke('homebot:media:reject', id, revise, note),
  mediaFfmpegStatus: async () => ipcRenderer.invoke('homebot:media:ffmpeg-status'),
  mediaFfmpegSetup: async () => ipcRenderer.invoke('homebot:media:ffmpeg-setup'),
  onMediaFfmpegProgress: (cb: (p: any) => void) => {
    const listener = (_ev: IpcRendererEvent, p: any) => cb(p);
    ipcRenderer.on('homebot:media:ffmpeg-progress', listener);
    return () => ipcRenderer.removeListener('homebot:media:ffmpeg-progress', listener);
  },
  mediaMarkPublished: async (id: string, videoId: string, note?: string) =>
    ipcRenderer.invoke('homebot:media:mark-published', id, videoId, note),
  mediaDelete: async (id: string, keepFiles?: boolean) =>
    ipcRenderer.invoke('homebot:media:delete', id, keepFiles),
  mediaAncientPathwaysEpisodes: async () => ipcRenderer.invoke('homebot:media:ancient-pathways-episodes'),
  mediaAncientPathwaysStatus: async () => ipcRenderer.invoke('homebot:media:ancient-pathways-status'),
  mediaAncientPathwaysRun: async (episodeId: string) =>
    ipcRenderer.invoke('homebot:media:ancient-pathways-run', episodeId),
  mediaAncientPathwaysDoctor: async (episodeId: string) =>
    ipcRenderer.invoke('homebot:media:ancient-pathways-doctor', episodeId),
  mediaAncientPathwaysShowrunner: async (options: {
    prompt: string;
    duration: number;
    characters: string;
    name: string;
  }) =>
    ipcRenderer.invoke('homebot:media:ancient-pathways-showrunner', options),
  mediaAncientPathwaysGetAnchors: async (character?: string) =>
    ipcRenderer.invoke('homebot:media:ancient-pathways-get-anchors', character),
  mediaAncientPathwaysGetSprite: async (character: string, group: string, pose: string) =>
    ipcRenderer.invoke('homebot:media:ancient-pathways-get-sprite', character, group, pose),
  mediaAncientPathwaysSaveAnchor: async (args: {
    character: string;
    group: string;
    pose: string;
    anchorType: 'mouth' | 'head';
    box: [number, number, number, number];
    confirmOverwrite?: boolean;
  }) => ipcRenderer.invoke('homebot:media:ancient-pathways-save-anchor', args),
  mediaAncientPathwaysSuggestAnchors: async (character?: string) =>
    ipcRenderer.invoke('homebot:media:ancient-pathways-suggest-anchors', character),
  onMediaAncientPathwaysProgress: (cb: (p: any) => void) => {
    const listener = (_ev: IpcRendererEvent, p: any) => cb(p);
    ipcRenderer.on('homebot:media:ancient-pathways-progress', listener);
    return () => ipcRenderer.removeListener('homebot:media:ancient-pathways-progress', listener);
  },
  mediaMovieRun: async (options: {
    projectDir: string;
    freeOnly?: boolean;
    allowDeferred?: boolean;
    allowWatermark?: boolean;
  }) =>
    ipcRenderer.invoke('homebot:media:movie:run', options),
  mediaMovieListProjects: async () =>
    ipcRenderer.invoke('homebot:media:movie:list-projects'),
  mediaMovieListColabJobs: async (args: { projectDir: string }) =>
    ipcRenderer.invoke('homebot:media:movie:colab:list', args),
  mediaMovieCancelColabJob: async (args: { projectDir: string; ticketId: string; expectedAttempts?: number }) =>
    ipcRenderer.invoke('homebot:media:movie:colab:cancel', args),
  mediaMovieRetryColabJob: async (args: { projectDir: string; ticketId: string; expectedAttempts?: number }) =>
    ipcRenderer.invoke('homebot:media:movie:colab:retry', args),
  mediaDeliverToFinished: async (payload: { episodeId?: string; jobId?: string; customDir?: string }) =>
    ipcRenderer.invoke('homebot:media:deliver-finished', payload),
  mediaListMusicTracks: async (folderOverride?: string) =>
    ipcRenderer.invoke('homebot:media:music:list', folderOverride),
  mediaSaveMusicConfig: async (config: { enabled?: boolean; folder?: string }) =>
    ipcRenderer.invoke('homebot:media:music:save-config', config),
  mediaStoryboardCreate: async (data: any) =>
    ipcRenderer.invoke('homebot:media:storyboard:create', data),
  mediaStoryboardList: async () =>
    ipcRenderer.invoke('homebot:media:storyboard:list'),
  mediaStoryboardGet: async (projectId: string) =>
    ipcRenderer.invoke('homebot:media:storyboard:get', projectId),
  mediaStoryboardFrameProviders: async () =>
    ipcRenderer.invoke('homebot:media:storyboard:frame-providers'),
  mediaStoryboardSetFrameProvider: async (args: { projectId: string; frameProvider: StoryboardFrameProviderId }) =>
    ipcRenderer.invoke('homebot:media:storyboard:set-frame-provider', args),
  mediaStoryboardSetVideoModel: async (args: { projectId: string; videoModelRef: string }) =>
    ipcRenderer.invoke('homebot:media:storyboard:set-video-model', args),
  mediaStoryboardConfirmPaidFrames: async (frameProvider: StoryboardFrameProviderId) =>
    ipcRenderer.invoke('homebot:media:storyboard:confirm-paid-frames', frameProvider),
  mediaStoryboardGenerateFrame: async (args: { projectId: string; sceneId?: string; shotId: string; prompt?: string }) =>
    ipcRenderer.invoke('homebot:media:storyboard:generate-frame', args),
  mediaStoryboardSetShotImage: async (args: { projectId: string; sceneId?: string; shotId: string; imagePath: string }) =>
    ipcRenderer.invoke('homebot:media:storyboard:set-shot-image', args),
  mediaStoryboardSave: async (args: { projectId: string; sceneId?: string; shots: any[]; burnSubtitles?: boolean; captionStyle?: CaptionStyle; outputSpec?: StudioOutputSpec; musicEnabled?: boolean; musicVolume?: number }) =>
    ipcRenderer.invoke('homebot:media:storyboard:save', args),
  mediaStoryboardRender: async (args: { projectId: string; sceneId?: string; motion?: boolean; burnSubtitles?: boolean; outputSpec?: StudioOutputSpec; variantId?: 'landscape' | 'portrait' | 'square'; narrationEngine?: NarrationEngine; colorGrade?: string; musicEnabled?: boolean; musicTrack?: string; musicVolume?: number; encoder?: 'auto' | 'nvenc' | 'cpu' }) =>
    ipcRenderer.invoke('homebot:media:storyboard:render', args),
  mediaStoryboardBreakdown: async (args: { script: string; genre?: string; shotCount?: number; title?: string; projectId?: string; autoGenerateFrames?: boolean; frameProvider?: StoryboardFrameProviderId }) =>
    ipcRenderer.invoke('homebot:media:storyboard:breakdown', args),
  mediaStoryboardGenerateScript: async (args: { premise: string; shotCount?: number; genre?: string }) =>
    ipcRenderer.invoke('homebot:media:storyboard:generate-script', args),
  mediaStoryboardSaveScript: async (args: { script: unknown; premise?: string }) =>
    ipcRenderer.invoke('homebot:media:storyboard:save-script', args),
  mediaSeriesSettingsList: async (seriesId: string) =>
    ipcRenderer.invoke('homebot:media:series-settings:list', seriesId),
  mediaSeriesSettingsGet: async (seriesId: string, settingId: string) =>
    ipcRenderer.invoke('homebot:media:series-settings:get', seriesId, settingId),
  mediaSeriesSettingsSave: async (args: {
    seriesId: string;
    manifest: any;
    bgBase64: string;
    fgBase64?: string;
    previewBase64?: string;
  }) =>
    ipcRenderer.invoke('homebot:media:series-settings:save', args),
  mediaSeriesSettingsDelete: async (seriesId: string, settingId: string) =>
    ipcRenderer.invoke('homebot:media:series-settings:delete', seriesId, settingId),
  mediaSeriesSettingsSegment: async (args: { imageBase64?: string; bgPath?: string; preferCpu?: boolean }) =>
    ipcRenderer.invoke('homebot:media:series-settings:segment', args),
  licenseStatus: async () => ipcRenderer.invoke('homebot:license:status'),
  licenseActivate: async (licenseKey: string) => ipcRenderer.invoke('homebot:license:activate', licenseKey),
  licenseDeactivate: async () => ipcRenderer.invoke('homebot:license:deactivate'),

  // Uncensored mode toggle
  setUncensoredMode: async (enabled: boolean): Promise<{ success: boolean; enabled: boolean }> => {
    return await ipcRenderer.invoke('homebot:set-uncensored-mode', enabled);
  },

  getUncensoredMode: async (): Promise<{ enabled: boolean }> => {
    return await ipcRenderer.invoke('homebot:get-uncensored-mode');
  },

  // Restart the app (for settings that require restart)
  restartApp: async (): Promise<void> => {
    return await ipcRenderer.invoke('homebot:restart-app');
  },

  // Clipboard helper — routed through the trusted main process because this
  // window's sandboxed preload cannot access Electron's clipboard module.
  writeClipboard: async (text: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke(ALLOWED_CHANNELS.CLIPBOARD_WRITE, text),

  // Open a file or folder in the system default application
  openFile: async (filePath: string): Promise<{ success: boolean; error?: string }> => {
    return await ipcRenderer.invoke('homebot:open-file', filePath);
  },

  // Open a folder in the system file explorer and select the file
  showInFolder: async (filePath: string): Promise<{ success: boolean; error?: string }> => {
    return await ipcRenderer.invoke('homebot:show-in-folder', filePath);
  },

  openExternalUrl: async (url: string): Promise<{ success: boolean; error?: string }> => {
    return await ipcRenderer.invoke('homebot:open-external-url', url);
  },

  // Export chat history to the Desktop (markdown, docx, or pdf)
  exportChat: async (markdown: string, format?: string): Promise<{ success: boolean; path?: string; error?: string }> => {
    return await ipcRenderer.invoke('homebot:export-chat', markdown, format);
  },

  // List all registered tool definitions
  listTools: async (): Promise<{ success: boolean; tools?: { name: string; description: string; category: string }[]; error?: string }> => {
    return await ipcRenderer.invoke('homebot:list-tools');
  },

  // Fetch a web page and extract its text content
  fetchPageContent: async (url: string) => {
    return await ipcRenderer.invoke('homebot:fetch-page-content', url);
  },

  // RAG: index a local file (or web content when content is provided)
  ragIndex: async (filePath: string, content?: string) => {
    return await ipcRenderer.invoke('homebot:rag-index', filePath, content);
  },

  // RAG: list all indexed documents
  ragList: async () => {
    return await ipcRenderer.invoke('homebot:rag-list');
  },

  // RAG: remove a document from the index by doc_id
  ragClear: async (docId: string) => {
    return await ipcRenderer.invoke('homebot:rag-clear', docId);
  },

  // ── MCP Server Management ──────────────────────────────────────────────────
  mcpListServers: async () => ipcRenderer.invoke('homebot:mcp-list-servers'),
  mcpGetStatus: async () => ipcRenderer.invoke('homebot:mcp-get-status'),
  mcpAddServer: async (config: any) => ipcRenderer.invoke('homebot:mcp-add-server', config),
  mcpRemoveServer: async (name: string) => ipcRenderer.invoke('homebot:mcp-remove-server', name),
  mcpToggleServer: async (name: string, enabled: boolean) => ipcRenderer.invoke('homebot:mcp-toggle-server', name, enabled),

  // Full-text search across all stored conversations
  searchConversations: async (query: string, maxResults?: number) =>
    ipcRenderer.invoke('homebot:search-conversations', query, maxResults),

  // Export a single conversation as Markdown or JSON to Desktop
  exportConversation: async (conversationId: string, format?: string) =>
    ipcRenderer.invoke('homebot:export-conversation', conversationId, format),

  // Auto-generate a conversation title from the first user+assistant exchange
  generateTitle: async (args: { conversationId: string; userMessage: string; assistantReply: string }) =>
    ipcRenderer.invoke('homebot:generate-title', args),

  // Subscribe to title-updated push events from main process
  onTitleUpdated: (cb: (data: { conversationId: string; title: string }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { conversationId: string; title: string }) => cb(data);
    ipcRenderer.on('homebot:title-updated', handler);
    return () => ipcRenderer.removeListener('homebot:title-updated', handler);
  },

  // Feeds panel — reading RSS/Atom sources
  fetchFeeds: async (sources?: string[]) =>
    ipcRenderer.invoke('homebot:fetch-feeds', { sources }),
  listFeedSources: async () =>
    ipcRenderer.invoke('homebot:list-feed-sources'),
  // Feed library — the user's own sources, merged with the built-ins.
  // Same list the news tool reads, so a feed added here is one chat can fetch.
  addFeed: async (input: { url: string; key?: string; description?: string; kind?: 'news' | 'podcast' }) =>
    ipcRenderer.invoke('homebot:add-feed', input),
  removeFeed: async (key: string) =>
    ipcRenderer.invoke('homebot:remove-feed', { key }),
  unhideFeed: async (key: string) =>
    ipcRenderer.invoke('homebot:unhide-feed', { key }),
  listAllFeeds: async () =>
    ipcRenderer.invoke('homebot:list-all-feeds'),
  // Home screen — what works right now and how to fix what does not
  getCapabilityReport: async () =>
    ipcRenderer.invoke('homebot:capability-report'),

  // Sharpen a draft request before sending it
  improvePrompt: async (draft: string) =>
    ipcRenderer.invoke('homebot:improve-prompt', { draft }),

  // Automation Center
  loadAutomations: async () =>
    ipcRenderer.invoke('homebot:load-automations'),
  createAutomation: async (data: any) =>
    ipcRenderer.invoke('homebot:create-automation', data),
  updateAutomation: async (data: any) =>
    ipcRenderer.invoke('homebot:update-automation', data),
  deleteAutomation: async (data: any) =>
    ipcRenderer.invoke('homebot:delete-automation', data),
  runAutomation: async (data: any) =>
    ipcRenderer.invoke('homebot:run-automation', data),
  // Automation Center → Credentials. Responses carry metadata and
  // "is set" flags only — never a secret value or the n8n API key.
  automationCredentialsList: async () =>
    ipcRenderer.invoke('homebot:automation-credentials-list'),
  automationCredentialSave: async (data: any) =>
    ipcRenderer.invoke('homebot:automation-credentials-save', data),
  automationCredentialDelete: async (data: { id: string; force?: boolean }) =>
    ipcRenderer.invoke('homebot:automation-credentials-delete', data),
  automationCredentialTest: async (data: { id: string }) =>
    ipcRenderer.invoke('homebot:automation-credentials-test', data),
  automationN8nKeySave: async (data: { apiKey?: string; clear?: boolean; baseUrl?: string }) =>
    ipcRenderer.invoke('homebot:automation-credentials-n8n-key', data),
  // Project Dashboard: read-only snapshot + settings. No credential values
  // ever cross this bridge; tokens stay in the main-process credential store.
  projectDashboardGet: async () =>
    ipcRenderer.invoke('homebot:project-dashboard-get'),
  projectDashboardRefresh: async () =>
    ipcRenderer.invoke('homebot:project-dashboard-refresh'),
  projectDashboardSaveSettings: async (settings: unknown) =>
    ipcRenderer.invoke('homebot:project-dashboard-save-settings', settings),
  // Test n8n reachability + API-key auth (values may be unsaved Settings input)
  testN8nConnection: async (data: { baseUrl?: string; apiKey?: string }) =>
    ipcRenderer.invoke('homebot:n8n-test-connection', data),

  // Quiz mode
  generateQuiz: async (params: any) =>
    ipcRenderer.invoke('homebot:generate-quiz', params),
  generateQuizFromRag: async (params: any) =>
    ipcRenderer.invoke('homebot:generate-quiz-from-rag', params),
  saveQuizProgress: async (progress: any) =>
    ipcRenderer.invoke('homebot:save-quiz-progress', progress),
  loadQuizProgress: async () =>
    ipcRenderer.invoke('homebot:load-quiz-progress'),

  // Video Editing (FFmpeg-based trim & splice)
  mediaTrimClip: async (args: { videoPath: string; startSec: number; durationSec: number }) =>
    ipcRenderer.invoke(ALLOWED_CHANNELS.MEDIA_TRIM_CLIP, args),
  mediaSpliceVideo: async (args: { clips: string[]; outputPath: string }) =>
    ipcRenderer.invoke(ALLOWED_CHANNELS.MEDIA_SPLICE_VIDEO, args),

  // Multi-Project Orchestrator (aden-hub/projects.yaml)
  projectsSnapshot: async (opts?: { probeHealth?: boolean }) =>
    ipcRenderer.invoke('homebot:projects:snapshot', opts),
  projectsUpdate: async (args: { query: string; patch: any }) =>
    ipcRenderer.invoke('homebot:projects:update', args),
  projectsAdd: async (input: any) =>
    ipcRenderer.invoke('homebot:projects:add', input),
  projectsDispatch: async (args: { action: string; project?: string }) =>
    ipcRenderer.invoke('homebot:projects:dispatch', args),
  projectsBriefing: async () =>
    ipcRenderer.invoke('homebot:projects:briefing'),
};

// Expose the API to the renderer process. Cast to the canonical ElectronAPI to ensure type alignment.
contextBridge.exposeInMainWorld('electron', electronAPI as unknown as ElectronAPI);
// Expose a simple capture API for renderer to forward logs into the main global buffer
contextBridge.exposeInMainWorld('homebotCapture', {
  log: (msg: string) => { try { pushRendererLog(msg); } catch (e) { safeCatch(e); } }
});
// The _webServices bridge and its _webviewPreload stub were removed with the
// Web Services panel — they had exactly one consumer. The main-process
// handlers (homebot:open-web-service etc.) stay: the ChatGPT/Claude/Gemini
// login windows are still reachable, and the docked browser panel is the
// in-app way to browse now.

// Export types for TypeScript consumers
// Re-export the type (forwarded from shared/types)
export type { ElectronAPI };
