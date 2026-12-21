// ── Pro licensing / entitlements (renderer-facing mirror of src/entitlements + src/licensing) ──
import type { StudioOutputSpec, StudioMovieResult } from './media-output';
import type { CaptionStyle } from './caption-style';
import type { DashboardSettings, DashboardSnapshot } from './project-dashboard-types';
import type { StoryboardFrameProviderId, StoryboardFrameProviderStatus } from './storyboard-frame-providers';
import type { MediaCapabilityRegistry } from './media-capability-registry';
import type { WorkspaceDiskSnapshot, WorkspaceFileActionRequest, WorkspaceFileActionResult, WorkspaceProjectResult, WorkspaceRecoveryResult, WorkspaceRecoveryState, WorkspaceSaveOptions } from './workspace-file-types';
import type { WorkspaceLanguageRequest, WorkspaceLanguageResult } from './workspace-language-types';
import type { WorkspaceGitActionRequest, WorkspaceGitActionResult } from './workspace-git-action-types';
import type { WorkspaceDebugRequest, WorkspaceDebugResult } from './workspace-debug-types';
import type { WorkspaceTestRequest, WorkspaceTestResult } from './workspace-test-types';
import type { WorkspaceTaskRequest, WorkspaceTaskEvent } from './workspace-task-types';
import type { WorkspaceTerminalCreateRequest, WorkspaceTerminalEvent, WorkspaceTerminalResult } from './workspace-terminal-types';
import type { WorkspaceAiRequestScope, WorkspaceAiTurn, WorkspaceAiPlan, WorkspaceAiSessionResult, WorkspaceAiRulesResult, WorkspaceAiMcpStatusResult, WorkspaceCodeSearchResult, WorkspaceCodeCompletionResult, WorkspaceCheckpointRow, WorkspaceCheckpointRestoreOptions, WorkspaceCheckpointRestoreResult, WorkspaceCheckpointCompareResult } from './workspace-ai-types';
import type { WorkspaceCheckpointRun, WorkspaceCheckpointRunComparison, WorkspaceCheckpointRunRestoreOptions, WorkspaceCheckpointRunRestoreResult, WorkspaceTrustedFoldersResult } from './workspace-ai-types';

export type LicenseTier = 'free' | 'pro';

export interface UpgradePrompt {
  reason: 'upgrade_required';
  capability: string;
  requiredTier: LicenseTier;
  title: string;
  message: string;
  upgradeUrl: string;
}

/** Shape returned by a Pro-gated IPC handler when the caller is on Free. */
export interface GateBlockedResponse {
  status: 'upgrade_required';
  upgrade: UpgradePrompt;
}

export interface LicenseStatus {
  tier: LicenseTier;
  hasLicense: boolean;
  lastValidatedAt?: number;
  expiresAt?: number;
  upgradeUrl: string;
}

/** Result of an activate/validate/deactivate call against the license provider. */
export interface LicenseActionResult {
  valid: boolean;
  status?: string;
  instanceId?: string;
  activationUsage?: number;
  activationLimit?: number;
  expiresAt?: string | null;
  error?: string;
}

export interface HomeBotRequest {
  user_id: string;
  conversation_id: string;
  message: string;
  timestamp?: string;
  /** Per-conversation system prompt supplied by the renderer (avoids disk read race) */
  conversationPrompt?: string;
  /** Untrusted renderer context; main validates and binds it to this request. */
  workspace?: WorkspaceAiRequestScope;
}

export interface ImageAttachment {
  filename?: string;
  path?: string;
  mimeType?: string;
  size?: number;
  // Payload fields
  data?: string;   // base64 without data URL prefix
  base64?: string; // legacy alias
  dataUrl?: string; // data:<mime>;base64,...
  // Renderer-only preview URL (objectURL or data URL). Main will ignore this field.
  url?: string;
}

export interface DocumentAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  data: string; // base64-encoded content
}

/**
 * HomeBotRequest supports multiple images via `images`.
 * The single `image` field is kept for backward compatibility but is deprecated.
 */
export interface HomeBotRequestWithImages extends HomeBotRequest {
  /** @deprecated Prefer `images` for multiple attachments */
  image?: ImageAttachment;
  images?: ImageAttachment[];
  documents?: DocumentAttachment[];
  /** Optional per-message local-model override used for task-aware auto-routing. */
  modelOverride?: string;
  /** True when resending an earlier turn so the router should not duplicate history. */
  retry?: boolean;
}

export interface HomeBotResponse {
  success: boolean;
  data?: any;
  error?: boolean;
  message?: string;
  details?: string;
  response?: string;
}

export interface Message {
  id?: string;
  /** Assistant request owner; preserves Retry when sends overlap or status rows intervene. */
  replyToId?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  createdAt?: string;
  error?: boolean;
  streamingState?: 'pending' | 'streaming' | 'finished' | 'cancelled' | 'error';
  image?: ImageAttachment | null;
}

// Memory/Conversation types
export interface StoredConversation {
  id: string;
  title: string;
  messages: Message[];
  /** Optional per-conversation system prompt / guidelines */
  systemPrompt?: string;
  /** Optional per-conversation model override (e.g. 'qwen2.5:7b' or 'gpt-4o') */
  model?: string;
  pinned?: boolean;
  archived?: boolean;
  tags?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ConversationSearchResult {
  conversationId: string;
  conversationTitle: string;
  messageId: string;
  role: string;
  snippet: string;
  matchIndex: number;
  updatedAt: string;
}

export interface ConversationStore {
  conversations: StoredConversation[];
  activeConversationId: string | null;
}

export interface MemoryResult<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface ModelMetadata {
  contextWindow: number;
  maxTokens: number;
  supportsTools: boolean;
  supportsVision: boolean;
  supportsStreaming: boolean;
}

/** A tool call the external assistant made through the permission-gated bridge. */
export interface AssistantToolActivity {
  tool: string;
  allowed: boolean;
  error?: string;
  root?: string;
  streamId?: string;
}

/** A file or folder in the Explorer tree. */
/** One changed file in the Workspace Source Control panel. */
export interface WorkspaceGitChange {
  path: string;
  from?: string;
  kind: 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'untracked' | 'conflicted' | 'type-changed';
}

export interface WorkspaceEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
}

/** One package.json script offered by the Workspace Tasks view. */
export interface WorkspacePackageTask {
  name: string;
  command: string;
}

/** A compiler/linter diagnostic whose path was validated by main. */
export interface WorkspaceProblem {
  path: string;
  /** False when a tool reported a missing/out-of-project file. */
  clickable?: boolean;
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  source: 'typescript' | 'eslint';
  code?: string;
  message: string;
}

export interface WorkspaceTaskListResult {
  success: boolean;
  projectDir?: string;
  tasks?: WorkspacePackageTask[];
  error?: string;
}

export interface WorkspaceTaskRunResult {
  /** The request completed. A task may still have a non-zero exitCode. */
  success: boolean;
  cancelled?: boolean;
  /** The command ended, but its owned process tree still needs Stop/retry. */
  cleanupPending?: boolean;
  timedOut?: boolean;
  exitCode?: number | null;
  durationMs?: number;
  problems?: WorkspaceProblem[];
  outputExcerpt?: string;
  error?: string;
}

/** One streamed chunk of output from an interactive terminal session. */
export interface TerminalOutputChunk {
  sessionId: string;
  stream: 'stdout' | 'stderr' | 'system';
  data: string;
}

/** Completion of a terminal command; `cwd` reflects any `cd` that ran. */
export interface TerminalExitEvent {
  sessionId: string;
  code: number | null;
  signal: string | null;
  durationMs: number;
  cwd: string;
}

export interface CustomModelInfo {
  id: string;
  name?: string;
  description?: string;
  provider?: string;
  contextWindow?: number;
  /** Human-readable cost hint shown in the model picker, e.g. "~$0.27/1M" or "Free tier" */
  costHint?: string;
  /**
   * Capability metadata kept SEPARATE from the display name. For discovered
   * Gemini models this is the API's `supportedGenerationMethods` (e.g.
   * "generateContent", "countTokens"); the picker shows `name`, while callers
   * can still reason about what the model can actually do.
   */
  capabilities?: string[];
}

export interface CustomLLMConfig {
  name: string;
  apiUrl: string;
  apiKey?: string;
  provider: 'openai' | 'anthropic' | 'claude-code' | 'codex' | 'antigravity' | 'moonshot' | 'openrouter' | 'tokenrouter' | 'groq' | 'deepseek' | 'google-ai-studio' | 'google-gemini' | 'huggingface' | 'cerebras' | 'sambanova' | 'together' | 'custom';
  model?: string;
  enabled: boolean;
  metadata?: ModelMetadata;
}

export interface Settings {
  /** Saved narration provider used by Studio and the shared speech adapter. */
  narrationEngine?: 'edge' | 'kokoro';
  /** Paid Storyboard frame providers the owner confirmed, id → ISO time. Written only by the Storyboard UI. */
  paidFrameConfirmations?: Record<string, string>;
  alwaysOnTop: boolean;
  n8nUrl: string;
  n8nApiKey?: string;
  /**
   * Where the app looks for Ollama. Every local chat, vision and embedding
   * request goes here, so a user running Ollama on another port or machine needs
   * to change it — and before this field existed there was no UI to do that.
   */
  ollamaUrl?: string;
  // Voice input (speech-to-text)
  voiceEngine?: 'whisper' | 'sapi' | 'webspeech';
  whisperModel?: 'tiny' | 'base' | 'small';
  voiceLanguage?: string;
  voiceSilenceStopSec?: number;
  voiceMicDeviceId?: string;
  widgetHotkey: string;
  globalHotkey?: string;
  voiceHotkey?: string;
  theme?: 'light' | 'dark' | 'system';
  uncensoredMode?: boolean;
  modelRoutingMode?: 'off' | 'prompt' | 'auto';
  chatModel?: string;
  uncensoredModel?: string;
  visionModel?: string;
  // Custom LLM API support
  customLLM?: CustomLLMConfig;
  useCustomLLM?: boolean;
  // First-run / telemetry
  firstRun?: boolean;
  telemetryEnabled?: boolean;
  /**
   * Media Studio publishing kill switch. Off by default — a fresh install
   * cannot put a video on a channel until this is deliberately turned on.
   */
  mediaPublishingEnabled?: boolean;
  /**
   * Allow a rendering proxy (Jina Reader) as the LAST fetch fallback when a
   * page cannot be read locally. Off by default: it is the only fetch tier
   * that sends the URL off this machine.
   */
  webReaderFallbackEnabled?: boolean;
  /** Mix background music under video narration. Off unless a folder is set. */
  mediaMusicEnabled?: boolean;
  /**
   * Folder holding the user's own music tracks. A folder rather than a service:
   * no account, no rate limit, no licence question, and it works offline.
   * One track is chosen per video, seeded by the job id so a re-render reuses it.
   */
  mediaMusicFolder?: string;
  /** Optional custom directory containing the local Streetlight Radio server.js. */
  radioStationDir?: string;
  /**
   * Cloud chat temperature override (0–2). Unset = provider default.
   * Mirrors the main-process Settings key.
   */
  chatTemperature?: number;
  /**
   * Whether chats are written to conversation-history.json. Defaults to true.
   *
   * It was absent from this interface, which is why no control for it could be
   * written: the renderer literally could not see the key. It existed in the
   * main-process Settings, round-tripped through disk and IPC, and no code read
   * it — so setting it to false saved every message anyway.
   */
  saveConversationHistory?: boolean;
  telemetryConsentTimestamp?: string;
  telemetryConsentVersion?: string;
  // Per-tool permissions (keys are tool names)
  permissions?: Record<string, boolean>;
  permissionPromptTimeoutMs?: number;
  // Web search API keys
  /**
   * A self-hosted SearXNG instance, e.g. http://localhost:8080. The only search
   * backend that is free, unmetered, keyless and accountless at once — and not
   * a scraper, so it does not get challenge-paged like the DuckDuckGo endpoints.
   */
  searxngUrl?: string;
  tavilyApiKey?: string;
  serperApiKey?: string;
  // LLM provider API keys
  anthropicApiKey?: string;
  openaiApiKey?: string;
  geminiApiKey?: string;
  /** Moonshot / Kimi — OpenAI-compatible API at api.moonshot.ai. */
  moonshotApiKey?: string;
  /**
   * One API key per cloud provider, keyed by `CustomLLMConfig['provider']`.
   *
   * The four fields above predate this and only cover anthropic, openai,
   * gemini and moonshot — while the picker offers thirteen providers. groq,
   * deepseek, huggingface, cerebras, sambanova, together and custom had
   * nowhere to persist a key, so they shared the single `customLLM.apiKey`
   * slot and configuring a second one destroyed the first.
   *
   * Read through `apiKeyForProvider`, never directly: the legacy fields are
   * still written for the four they cover, so a downgrade does not lose them.
   * Encrypted at rest per value, like every other secret.
   */
  providerApiKeys?: Record<string, string>;
  // Image generation API keys
  stableHordeApiKey?: string;
  // Code model routing
  codeModel?: string;
  codeApiKey?: string;
  codeApiProvider?: 'openai' | 'anthropic' | 'openrouter' | 'groq' | 'deepseek' | 'google-ai-studio' | 'google-gemini' | 'huggingface' | 'cerebras' | 'sambanova' | 'together' | 'custom';
  codeApiUrl?: string;
  // Custom chat guidelines appended to system prompt
  chatGuidelines?: string;
  // Calendar integration
  calendarIcsUrl?: string;
  // Notification preferences
  notificationsEnabled?: boolean;
  notificationSound?: boolean;
  notificationDuration?: number;
  // Morning briefing (weather + calendar + reminders on first message of the day)
  morningBriefing?: boolean;
  // Display density
  messageDensity?: 'compact' | 'comfortable' | 'spacious';
  // Hardware profile for model recommendations
  hardwareProfile?: '4gb' | '8gb' | '16gb+';
  // Active project/workspace directory for dev tools (terminal, grep, tree)
  projectPath?: string;
  // Mixture of Agents (MoA) settings
  moaEnabled?: boolean;
  /** Route chat through the OpenRouter model router (src/model-router). Off by default. */
  modelRouterEnabled?: boolean;
  moaProposers?: string[];
  moaAggregator?: string;
  // Default location for weather queries
  defaultLocation?: string;
}

export interface ConnectionStatus {
  n8n: 'online' | 'offline' | 'checking';
  ollama: 'online' | 'offline' | 'checking';
  lastChecked?: string;
}

export interface ScheduledJob {
  id: string;
  name: string;
  message: string;
  intervalMinutes: number;
  dailyTime?: string;
  enabled: boolean;
  lastFiredAt?: number;
  createdAt: number;
}

export interface PerfStatSummary {
  count: number;
  avg_ms: number;
  p50_ms: number;
  p95_ms: number;
  min_ms: number;
  max_ms: number;
  last_ms: number | null;
}

/** A single recorded permission decision, surfaced in the Permission History UI. */
export interface PermissionAuditEntry {
  id: string;
  timestamp: string;
  permissions: string[];
  reason: string;
  decision: 'allow_once' | 'always_allow' | 'cancel' | 'expired';
  streamId?: string;
}

/** Bounds for the docked browser view, in CSS pixels relative to the window. */
export interface BrowserPanelBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Live state of the docked browser, pushed from main as the user navigates. */
export interface BrowserPanelState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

export interface ColabQueueJobView {
  ticketId: string;
  jobId: string;
  sceneId: string;
  shotId: string;
  createdAt: string;
  attempts: number;
  status: 'AWAITING_WORKER' | 'IMAGE_GENERATED' | 'FAILED' | 'CANCELLED';
  error?: string;
  outputReady: boolean;
  canCancel: boolean;
  canRetry: boolean;
}

export interface ColabQueueMutationArgs {
  projectDir: string;
  ticketId: string;
  expectedAttempts?: number;
}

export interface RadioNowPlaying {
  id?: string;
  title: string;
  artist: string;
  channelId?: string;
  genre?: string;
  durationSec?: number;
  offsetSec?: number;
}

export interface RadioStationStatus {
  running: boolean;
  managed: boolean;
  attachedExternal: boolean;
  url: string | null;
  port: number | null;
  stationName: string;
  trackCount: number;
  channelCount: number;
  listenerCount: number;
  nowPlaying: RadioNowPlaying | null;
  radioDir: string;
  available: boolean;
  error?: string;
}

export interface SubscriptionCliStatus {
  status: 'ready' | 'missing' | 'signed-out' | 'api-key' | 'unknown';
}

export interface ElectronAPI {
  sendMessage: (request: HomeBotRequest) => Promise<HomeBotResponse>;
  getSettings: () => Promise<Settings>;

  /** Skills: markdown recipes in userData/skills, listed in Settings. */
  skillsList: () => Promise<{
    success: boolean;
    dir?: string;
    error?: string;
    skills?: Array<{
      name: string;
      description: string;
      whenToUse: string | null;
      tools: string[] | null;
      path: string;
    }>;
  }>;
  skillsOpenFolder: () => Promise<{ success: boolean; dir?: string; error?: string }>;

  /** App updates — all three listeners return an unsubscribe function. */
  onUpdateAvailable: (cb: (info: { version: string; releaseDate?: string }) => void) => () => void;
  onUpdateProgress: (cb: (p: { percent: number; transferred?: number; total?: number }) => void) => () => void;
  onUpdateDownloaded: (cb: () => void) => () => void;
  downloadUpdate: () => Promise<any>;
  installUpdate: () => Promise<any>;

  /** Review surface: files HomeBot changed, newest first. */
  changesList: () => Promise<{
    success: boolean;
    error?: string;
    changes?: Array<{ id: string; path: string; tool: string; at: number; created: boolean }>;
  }>;
  changesDiff: (id: string) => Promise<{
    success: boolean;
    error?: string;
    path?: string;
    tool?: string;
    created?: boolean;
    stats?: { added: number; removed: number; approximate: boolean };
    hunks?: Array<{
      beforeStart: number;
      afterStart: number;
      lines: Array<{ type: 'equal' | 'add' | 'remove'; before: number | null; after: number | null; text: string }>;
    }>;
  }>;

  /** Router's answer to "which model replies right now?" — drives the header. */
  resolveActiveModel: () => Promise<{
    success: boolean;
    source?: 'cloud' | 'local';
    model?: string;
    provider?: string | null;
    reason?: string | null;
    error?: string;
  }>;

  /** Browser side panel — a BrowserView docked inside the window. */
  browserAttach: (url?: string, bounds?: BrowserPanelBounds) => Promise<{ success: boolean; error?: string; state?: BrowserPanelState }>;
  browserDetach: () => Promise<{ success: boolean; error?: string }>;
  browserBounds: (bounds: BrowserPanelBounds) => Promise<{ success: boolean; error?: string }>;
  browserNavigate: (url: string) => Promise<{ success: boolean; error?: string }>;
  browserBack: () => Promise<{ success: boolean }>;
  browserForward: () => Promise<{ success: boolean }>;
  browserReload: () => Promise<{ success: boolean }>;
  browserCapture: () => Promise<{ success: boolean; base64?: string; mimeType?: string; url?: string; title?: string; error?: string }>;
  /** Returns an unsubscribe function — call it on unmount or the listener leaks. */
  onBrowserState: (cb: (state: BrowserPanelState) => void) => () => void;
  saveSettings: (settings: Partial<Settings>) => Promise<Settings>;
  moduleList: () => Promise<import('./modules/contracts').ModuleControlResultV1>;
  moduleSetEnabled: (id: string, enabled: boolean) => Promise<import('./modules/contracts').ModuleControlResultV1>;
  onModulesChanged: (callback: () => void) => () => void;
  getMode?: () => Promise<{ demo: boolean }>;
  readConsentLog?: () => Promise<{ success: boolean; data?: string; error?: string }>;
  hasPermission?: (toolName: string) => Promise<{ success: boolean; allowed?: boolean; error?: string }>;
  checkConnection: () => Promise<ConnectionStatus>;
  onShowWindow: (callback: () => void) => void;
  onHideWindow: (callback: () => void) => void;
  removeShowWindowListener: () => void;
  removeHideWindowListener: () => void;
  minimizeWindow?: () => void;
  maximizeWindow?: () => void;
  closeWindow?: () => void;
  toggleWidgetMode?: () => Promise<boolean>;
  getWidgetMode?: () => Promise<boolean>;
  setAlwaysOnTop?: (value: boolean) => void;
  onWidgetModeChanged?: (callback: (isWidget: boolean) => void) => () => void;
  // SSE/stream helpers
  cancelStream?: (streamId?: string) => void;
  sendStreamMessage?: (request: HomeBotRequestWithImages & { streamId?: string }) => Promise<void>;
  onStreamChunk?: (callback: (data: { streamId?: string; chunk: string }) => void) => (() => void) | void;
  onStreamEnd?: (callback: (data: { streamId?: string; cancelled?: boolean }) => void) => (() => void) | void;
  onStreamError?: (callback: (err: { streamId?: string; error?: string }) => void) => (() => void) | void;
  /**
   * Convenience helper: subscribe to a specific streamId and receive
   * chunk/end/error callbacks grouped together. Returns an unsubscribe function.
   */
  subscribeToStream?: (streamId: string, handlers: {
    onStreamChunk?: (data: { streamId?: string; chunk: string }) => void;
    onStreamEnd?: (data: { streamId?: string; cancelled?: boolean }) => void;
    onStreamError?: (err: { streamId?: string; error?: string }) => void;
  }) => (() => void) | void;
  onMessage?: (callback: (data: any) => void) => (() => void) | void;
  
  // Memory/Conversation APIs
  loadConversations?: () => Promise<MemoryResult<ConversationStore>>;
  getConversation?: (conversationId: string) => Promise<MemoryResult<StoredConversation | null>>;
  createConversation?: (title?: string) => Promise<MemoryResult<StoredConversation>>;
  saveConversation?: (conversation: StoredConversation) => Promise<MemoryResult>;
  deleteConversation?: (conversationId: string) => Promise<MemoryResult>;
  compactConversation?: (conversationId: string, keepRecent?: number) => Promise<{ success: boolean; originalCount: number; compactedCount: number; archivePath?: string; error?: string }>;
  setActiveConversation?: (conversationId: string | null) => Promise<MemoryResult>;
  addMessage?: (conversationId: string, message: Message) => Promise<MemoryResult>;
  updateMessage?: (conversationId: string, messageId: string, updates: Partial<Message>) => Promise<MemoryResult>;
  
  // Speech recognition (Windows SAPI - offline capable)
  startSpeechRecognition?: () => Promise<{ success: boolean; text: string; error?: string }>;
  stopSpeechRecognition?: () => Promise<{ success: boolean; error?: string }>;
  whisperTranscribe?: (args: { modelId: string; language?: string; audio: Float32Array }) => Promise<{ success: boolean; text?: string; error?: string }>;
  onWhisperProgress?: (cb: (p: { status: 'downloading'; percent: number }) => void) => () => void;

  // TTS (text-to-speech)
  ttsSpeak?: (text: string, rate?: number) => Promise<{ success: boolean; error?: string }>;
  ttsStop?: () => Promise<{ success: boolean; error?: string }>;
  // Voice picker: list neural voices; render a short sample of one to a file.
  ttsListVoices?: () => Promise<any>;
  ttsSampleVoice?: (voice: string, sampleText?: string, engine?: 'edge' | 'kokoro') => Promise<{ success: boolean; path?: string; error?: string; engine?: string }>;

  // Scheduler (Pro-gated — handlers may resolve to GateBlockedResponse for free users)
  schedulerList?: () => Promise<ScheduledJob[] | GateBlockedResponse>;
  schedulerAdd?: (input: Omit<ScheduledJob, 'id' | 'createdAt'>) => Promise<{ success: boolean; job?: ScheduledJob; error?: string } | GateBlockedResponse>;
  schedulerRemove?: (id: string) => Promise<{ success: boolean } | GateBlockedResponse>;
  schedulerToggle?: (id: string, enabled: boolean) => Promise<{ success: boolean; job?: ScheduledJob; error?: string } | GateBlockedResponse>;

  // Licensing (Pro entitlement — Lemon Squeezy backed)
  // ---- Media Studio ----
  // Every mutation returns { ok, job } or { ok: false, error } so the panel can
  // show the state machine's own refusal text rather than inventing one.
  mediaList?: () => Promise<any[]>;
  mediaGetExportState?: (id: string) => Promise<import('./media-output').StudioExportState>;
  youtubeConnectionStatus?: () => Promise<import('./youtube-connection').YouTubeConnectionReply>;
  youtubeImportCredentials?: () => Promise<import('./youtube-connection').YouTubeConnectionReply>;
  youtubeConnect?: (options?: { upload?: boolean }) => Promise<import('./youtube-connection').YouTubeConnectionReply>;
  youtubeConnectUpload?: () => Promise<import('./youtube-connection').YouTubeConnectionReply>;
  youtubeRefresh?: () => Promise<import('./youtube-connection').YouTubeConnectionReply>;
  youtubeCancel?: () => Promise<import('./youtube-connection').YouTubeConnectionReply>;
  youtubeRemove?: () => Promise<import('./youtube-connection').YouTubeConnectionReply>;
  youtubeUpload?: (jobId: string, metadata: import('./youtube-connection').YouTubeVideoMetadata) => Promise<import('./youtube-connection').YouTubeUploadResult>;
  gdriveConnectionStatus?: () => Promise<import('./gdrive-connection').GoogleDriveConnectionReply>;
  gdriveImportCredentials?: () => Promise<import('./gdrive-connection').GoogleDriveConnectionReply>;
  gdriveReuseYouTubeCredentials?: () => Promise<import('./gdrive-connection').GoogleDriveConnectionReply>;
  gdriveConnect?: () => Promise<import('./gdrive-connection').GoogleDriveConnectionReply>;
  gdriveRefresh?: () => Promise<import('./gdrive-connection').GoogleDriveConnectionReply>;
  gdriveCancel?: () => Promise<import('./gdrive-connection').GoogleDriveConnectionReply>;
  gdriveRemove?: () => Promise<import('./gdrive-connection').GoogleDriveConnectionReply>;
  gdriveSearch?: (query?: string, limit?: number) => Promise<import('./gdrive-connection').GoogleDriveSearchReply>;
  musicEngineStatus?: (folderOverride?: string) => Promise<{ ok: boolean; status?: import('./music-studio').MusicEngineStatus; error?: string }>;
  musicGenerate?: (opts: import('./music-studio').GenerateMusicOptions) => Promise<{ ok: boolean; track?: import('./music-studio').GeneratedMusicTrack; error?: string }>;
  musicPlayTrack?: (trackPath: string) => Promise<{ ok: boolean; error?: string }>;
  radioStationStatus?: () => Promise<{ ok: boolean; status?: RadioStationStatus; error?: string }>;
  radioStationStart?: () => Promise<{ ok: boolean; status?: RadioStationStatus; error?: string }>;
  radioStationStop?: () => Promise<{ ok: boolean; status?: RadioStationStatus; error?: string }>;
  radioStationOpen?: () => Promise<{ ok: boolean; url?: string; status?: RadioStationStatus; error?: string }>;
  hardwareProfile?: () => Promise<{
    ok: boolean;
    snapshot?: import('./hardware-profile').HardwareSnapshot;
    recommendations?: import('./hardware-profile').HardwareRecommendations;
    error?: string;
  }>;
  hardwareApplyPreset?: () => Promise<{
    ok: boolean;
    applied?: boolean;
    patch?: Record<string, unknown>;
    recommendations?: import('./hardware-profile').HardwareRecommendations;
    error?: string;
  }>;
  clipStudioStatus?: () => Promise<{ ok: boolean; status?: import('./clip-studio').ClipStudioStatus; error?: string }>;
  clipStudioDetectHighlights?: (args: {
    sourcePath: string;
    targetClipSec?: number;
    maxClips?: number;
  }) => Promise<{ ok: boolean; highlights?: import('./clip-studio').ClipHighlight[]; error?: string }>;
  clipStudioFetchSource?: (url: string) => Promise<{ ok: boolean; sourcePath?: string; title?: string; error?: string }>;
  clipStudioRender?: (
    opts: import('./clip-studio').ClipRenderOptions,
  ) => Promise<{ ok: boolean; clip?: import('./clip-studio').ClipExportRecord; error?: string }>;
  clipStudioListExports?: () => Promise<{ ok: boolean; clips?: import('./clip-studio').ClipExportRecord[]; error?: string }>;
  clipStudioInstallYtDlp?: () => Promise<{ ok: boolean; path?: string; version?: string; error?: string }>;
  clipStudioRenderBatch?: (
    opts: import('./clip-studio').BatchClipRenderOptions,
  ) => Promise<{ ok: boolean; result?: import('./clip-studio').BatchClipRenderResult; clips?: import('./clip-studio').ClipExportRecord[]; failedCount?: number; errors?: string[]; error?: string }>;
  failoverStatus?: () => Promise<{
    ok: boolean;
    chain?: import('./llm-failover').FailoverTarget[];
    ollamaReachable?: boolean;
    ollamaModels?: string[];
    healthyCount?: number;
    error?: string;
  }>;
  packagingGenerate?: (
    input: import('./youtube-packaging').YouTubePackageInput,
  ) => Promise<{ ok: boolean; result?: import('./youtube-packaging').YouTubePackageResult; error?: string }>;
  pickVideoFile?: () => Promise<{ ok: boolean; cancelled?: boolean; filePath?: string; error?: string }>;
  nbaStudioState?: (projectRoot?: string) => Promise<{
    ok: boolean;
    state?: import('./nba-studio').NbaStudioState;
    error?: string;
  }>;
  nbaStudioAssignClip?: (args: {
    episodeId: string;
    slotId: string;
    sourceVideoPath: string;
    projectRoot?: string;
  }) => Promise<{
    ok: boolean;
    slot?: import('./nba-studio').NbaClipSlot;
    clipsDir?: string;
    error?: string;
  }>;
  nbaStudioRemoveClip?: (args: {
    episodeId: string;
    slotId: string;
    projectRoot?: string;
  }) => Promise<{
    ok: boolean;
    removed?: boolean;
    slot?: import('./nba-studio').NbaClipSlot;
    error?: string;
  }>;
  nbaStudioRenderEpisode?: (
    req: import('./nba-studio').NbaRenderRequest,
    projectRoot?: string,
  ) => Promise<import('./nba-studio').NbaRenderResult>;
  nbaStudioQuickOverlay?: (
    opts: import('./nba-studio').NbaQuickOverlayRequest,
    projectRoot?: string,
  ) => Promise<import('./nba-studio').NbaQuickOverlayResult>;
  nbaStudioOpenOutputFolder?: (projectRoot?: string) => Promise<{
    ok: boolean;
    path?: string;
    error?: string;
  }>;
  nbaStudioCommand?: (
    command: string,
    options?: import('./nba-studio').NbaStudioCommandOptions,
  ) => Promise<import('./nba-studio').NbaStudioCommandResult>;
  nbaStudioGenerateToday?: (
    options?: import('./nba-studio').NbaStudioCommandOptions,
  ) => Promise<import('./nba-studio').NbaStudioCommandResult>;
  nbaStudioOpenDashboard?: (apiUrl?: string) => Promise<{
    ok: boolean;
    url?: string;
    error?: string;
  }>;
  mediaParseFeed?: (url: string) => Promise<{
    ok: boolean;
    feed?: {
      showTitle: string;
      showDescription: string;
      episodes: Array<{ title: string; summary: string; published: string; duration: string }>;
    };
    error?: string;
  }>;
  mediaCreate?: (input: { title: string; format?: 'short' | 'long'; brief?: string; burnSubtitles?: boolean; outputSpec?: StudioOutputSpec }) =>
    Promise<{ ok: boolean; job?: any; error?: string }>;
  mediaAdvance?: (id: string, to: string, note?: string) =>
    Promise<{ ok: boolean; job?: any; error?: string }>;
  mediaRun?: (id: string, action: 'script' | 'narrate' | 'render' | 'output', opts?: { voice?: string; engine?: 'edge' | 'kokoro'; image?: string; visuals?: string; regenerateScenes?: boolean; burnSubtitles?: boolean; captionStyle?: CaptionStyle; outputSpec?: StudioOutputSpec; variantId?: 'landscape' | 'portrait' | 'square' }) =>
    Promise<{ ok: boolean; message?: string; error?: string }>;
  mediaApprove?: (id: string, note?: string, expectedRenderPath?: string) =>
    Promise<{ ok: boolean; job?: any; error?: string }>;
  mediaReject?: (id: string, revise: boolean, note?: string) =>
    Promise<{ ok: boolean; job?: any; error?: string }>;
  /** Whether the video engine is usable, and whether HomeBot installed it. */
  mediaFfmpegStatus?: () => Promise<{
    ready: boolean;
    path: string | null;
    managed: boolean;
    running: boolean;
    supported: boolean;
  }>;
  /** Download and unpack the video engine. Progress arrives on onMediaFfmpegProgress. */
  mediaFfmpegSetup?: () => Promise<{ ok: boolean; path?: string; message?: string; error?: string }>;
  onMediaFfmpegProgress?: (cb: (p: {
    phase: string; note: string; receivedMB?: number; totalMB?: number | null;
  }) => void) => () => void;
  /**
   * Record that a video went out, with the id or link the platform gave it.
   * HomeBot does not upload — this is the user reporting back, which is what
   * makes the "already published" guard able to fire.
   */
  mediaMarkPublished?: (id: string, videoId: string, note?: string) =>
    Promise<{ ok: boolean; job?: any; error?: string }>;
  mediaDelete?: (id: string, keepFiles?: boolean) =>
    Promise<{ ok: boolean; message?: string; error?: string }>;

  mediaDeliverToFinished?: (payload: { episodeId?: string; jobId?: string; customDir?: string }) =>
    Promise<{ ok: boolean; targetDir?: string; targetPath?: string; destPath?: string; error?: string; filesCopied?: string[] }>;
  mediaListMusicTracks?: (folderOverride?: string) =>
    Promise<{ ok: boolean; enabled: boolean; folder: string; tracks: Array<{ path: string; name: string }>; error?: string }>;
  mediaSaveMusicConfig?: (config: { enabled?: boolean; folder?: string }) =>
    Promise<{ ok: boolean; enabled: boolean; folder: string; error?: string }>;

  // ---- Ancient Pathways (Animated Documentary Pipeline) ----
  mediaAncientPathwaysEpisodes?: () => Promise<{
    ok: boolean;
    episodes: Array<{
      id: string;
      code: string;
      season: number;
      title: string;
      era: string;
      mainCharacter: string;
      sceneCount: number;
      thumbnail?: string;
      emoji?: string;
      summary?: string;
      deliverablePath?: string | null;
    }>;
    available: boolean;
    dir?: string | null;
  }>;
  mediaAncientPathwaysStatus?: () => Promise<{
    ok: boolean;
    available: boolean;
    dir: string | null;
    lock: { locked: boolean; pid?: number; ageSec?: number; message?: string };
  }>;
  mediaAncientPathwaysRun?: (episodeId: string) => Promise<{
    ok: boolean;
    job?: any;
    renderPath?: string;
    error?: string;
  }>;
  mediaAncientPathwaysDoctor?: (episodeId: string) => Promise<{
    ok: boolean;
    episodeId: string;
    checks: Array<{ name: string; ok: boolean; detail: string }>;
    failed: number;
    error?: string;
  }>;
  mediaAncientPathwaysShowrunner?: (options: {
    prompt: string;
    duration: number;
    characters: string;
    name: string;
  }) => Promise<{
    ok: boolean;
    renderPath?: string;
    error?: string;
  }>;
  mediaAncientPathwaysGetAnchors?: (character?: string) => Promise<{
    ok: boolean;
    characters?: Array<{
      slug: string;
      name: string;
      totalPoses: number;
      handPlacedMouthAnchors: number;
      headBoxes: number;
      suggestedMouthAnchors: number;
      missingMouthAnchors: number;
    }>;
    selected?: {
      slug: string;
      name: string;
      manifest: any;
      groups: string[];
      mouthVisemes: Record<string, string>;
      stats: {
        totalPoses: number;
        handPlacedMouthAnchors: number;
        headBoxes: number;
        suggestedMouthAnchors: number;
        missingMouthAnchors: number;
      };
    };
    error?: string;
  }>;
  mediaAncientPathwaysGetSprite?: (character: string, group: string, pose: string) => Promise<{
    ok: boolean;
    dataUrl?: string;
    character?: string;
    group?: string;
    pose?: string;
    error?: string;
  }>;
  /** Replacing an existing hand-placed box returns code CONFIRM_OVERWRITE unless confirmOverwrite is true. */
  mediaAncientPathwaysSaveAnchor?: (args: {
    character: string;
    group: string;
    pose: string;
    anchorType: 'mouth' | 'head';
    box: [number, number, number, number];
    confirmOverwrite?: boolean;
  }) => Promise<{
    ok: boolean;
    message?: string;
    box?: [number, number, number, number];
    code?: 'CONFIRM_OVERWRITE';
    existingBox?: [number, number, number, number];
    error?: string;
  }>;
  mediaAncientPathwaysSuggestAnchors?: (character?: string) => Promise<{
    ok: boolean;
    message?: string;
    error?: string;
  }>;
  onMediaAncientPathwaysProgress?: (cb: (p: {
    jobId: string;
    episodeId: string;
    stage: string;
    note: string;
  }) => void) => () => void;

  mediaMovieRun?: (options: {
    projectDir: string;
    freeOnly?: boolean;
    allowDeferred?: boolean;
    allowWatermark?: boolean;
  }) => Promise<{
    ok: boolean;
    report?: {
      projectId: string;
      totalShots: number;
      completedShots: number;
      deferredShots: number;
      failedShots: number;
      skippedShots: number;
      results: Array<{
        shotId: string;
        sceneId: string;
        status: string;
        provider: string;
        files?: string[];
        ticket?: string;
        error?: string;
      }>;
    };
    error?: string;
  }>;
  mediaMovieListProjects?: () => Promise<{
    ok: boolean;
    projects?: Array<Record<string, unknown>>;
    error?: string;
  }>;
  mediaMovieListColabJobs?: (args: { projectDir: string }) => Promise<{
    ok: boolean;
    jobs?: ColabQueueJobView[];
    error?: string;
  }>;
  mediaMovieCancelColabJob?: (args: ColabQueueMutationArgs) => Promise<{
    ok: boolean;
    job?: ColabQueueJobView;
    error?: string;
  }>;
  mediaMovieRetryColabJob?: (args: ColabQueueMutationArgs) => Promise<{
    ok: boolean;
    job?: ColabQueueJobView;
    error?: string;
  }>;
  mediaStoryboardCreate?: (data: any) => Promise<{
    ok: boolean;
    result?: any;
    error?: string;
  }>;
  mediaStoryboardList?: () => Promise<{
    ok: boolean;
    storyboards?: Array<Record<string, any>>;
    error?: string;
  }>;
  mediaStoryboardGet?: (projectId: string) => Promise<{
    ok: boolean;
    result?: any;
    error?: string;
  }>;
  /** Each way to make Storyboard frames, checked now; never generates. */
  mediaStoryboardFrameProviders?: () => Promise<{ ok: boolean; providers?: StoryboardFrameProviderStatus[]; error?: string }>;
  /** Save this project's frame provider choice. */
  mediaStoryboardSetFrameProvider?: (args: { projectId: string; frameProvider: StoryboardFrameProviderId }) => Promise<{ ok: boolean; frameProvider?: StoryboardFrameProviderId; error?: string }>;
  /** Save the live-listed video model future generated shots will use. */
  mediaStoryboardSetVideoModel?: (args: { projectId: string; videoModelRef: string }) => Promise<{ ok: boolean; videoModelRef?: string; error?: string }>;
  /** Record the owner's first-use confirmation for a paid frame provider. */
  mediaStoryboardConfirmPaidFrames?: (frameProvider: StoryboardFrameProviderId) => Promise<{ ok: boolean; error?: string }>;
  mediaStoryboardGenerateFrame?: (args: { projectId: string; sceneId?: string; shotId: string; prompt?: string }) => Promise<{
    ok: boolean;
    result?: any;
    error?: string;
  }>;
  mediaStoryboardSetShotImage?: (args: { projectId: string; sceneId?: string; shotId: string; imagePath: string }) => Promise<{
    ok: boolean;
    result?: any;
    error?: string;
  }>;
  mediaStoryboardSave?: (args: { projectId: string; sceneId?: string; shots: any[]; burnSubtitles?: boolean; captionStyle?: CaptionStyle; outputSpec?: StudioOutputSpec; musicEnabled?: boolean; musicVolume?: number }) => Promise<{
    ok: boolean;
    message?: string;
    error?: string;
  }>;
  mediaStoryboardRender?: (args: { projectId: string; sceneId?: string; motion?: boolean; burnSubtitles?: boolean; outputSpec?: StudioOutputSpec; variantId?: 'landscape' | 'portrait' | 'square'; narrationEngine?: import('./narration').NarrationEngine; colorGrade?: string; musicEnabled?: boolean; musicTrack?: string; musicVolume?: number; encoder?: 'auto' | 'nvenc' | 'cpu' }) => Promise<StudioMovieResult>;
  mediaStoryboardBreakdown?: (args: {
    script: string;
    genre?: string;
    shotCount?: number;
    title?: string;
    projectId?: string;
    autoGenerateFrames?: boolean;
    frameProvider?: StoryboardFrameProviderId;
  }) => Promise<{
    ok: boolean;
    projectId?: string;
    title?: string;
    genre?: string;
    shots?: Array<Record<string, any>>;
    totalDurationSec?: number;
    projectDir?: string;
    framesGenerated?: number;
    framesSkipped?: string;
    error?: string;
  }>;
  /** Premise → episode script JSON via the owner's OpenAI-compatible provider (main process). Writes nothing. */
  mediaStoryboardGenerateScript?: (args: { premise: string; shotCount?: number; genre?: string }) => Promise<{
    ok: boolean;
    script?: GeneratedEpisodeScript;
    code?: string;
    error?: string;
  }>;
  /** Save a generated (or pasted) episode script as a new storyboard project. */
  mediaStoryboardSaveScript?: (args: { script: unknown; premise?: string }) => Promise<{
    ok: boolean;
    projectId?: string;
    title?: string;
    genre?: string;
    shots?: Array<Record<string, any>>;
    totalDurationSec?: number;
    code?: string;
    error?: string;
  }>;
  mediaSeriesSettingsList?: (seriesId: string) => Promise<{
    ok: boolean;
    settings?: any[];
    error?: string;
  }>;
  mediaSeriesSettingsGet?: (seriesId: string, settingId: string) => Promise<{
    ok: boolean;
    bundle?: any;
    error?: string;
  }>;
  mediaSeriesSettingsSave?: (args: {
    seriesId: string;
    manifest: any;
    bgBase64: string;
    fgBase64?: string;
    previewBase64?: string;
  }) => Promise<{
    ok: boolean;
    bundle?: any;
    error?: string;
  }>;
  mediaSeriesSettingsDelete?: (seriesId: string, settingId: string) => Promise<{
    ok: boolean;
    deleted?: boolean;
    error?: string;
  }>;
  mediaSeriesSettingsSegment?: (args: { imageBase64?: string; bgPath?: string; preferCpu?: boolean }) => Promise<{
    ok: boolean;
    bgBase64?: string;
    fgBase64?: string;
    engineUsed?: string;
    error?: string;
  }>;

  licenseStatus?: () => Promise<LicenseStatus>;
  licenseActivate?: (licenseKey: string) => Promise<LicenseActionResult>;
  licenseValidate?: () => Promise<LicenseActionResult>;
  licenseDeactivate?: () => Promise<LicenseActionResult>;

  // Uncensored mode toggle
  setUncensoredMode?: (enabled: boolean) => Promise<{ success: boolean; enabled: boolean }>;
  getUncensoredMode?: () => Promise<{ enabled: boolean }>;
  
  // Restart app
  restartApp?: () => Promise<void>;
  
  // Confirmation for dangerous operations
  onConfirmationRequest?: (cb: (data: { confirmationId: string; message: string; streamId: string; title?: string; confirmLabel?: string; rejectLabel?: string }) => void) => () => void;
  sendConfirmationResponse?: (confirmationId: string, confirmed: boolean) => void;
  // Permission escalation flow
  onPermissionRequest?: (cb: (data: { requestId: string; missingPermissions: string[]; reason: string; streamId?: string; timeoutMs?: number }) => void) => () => void;
  sendPermissionResponse?: (requestId: string, decision: 'allow_once'|'always_allow'|'cancel', missingPermissions?: string[]) => void;
  exportTelemetryConsent?: () => Promise<{ success: boolean; path?: string; error?: string }>;
  resetPermissions?: () => Promise<Settings>;
  // Debug helper exposed for dev/E2E: returns main + renderer log buffers and conversation store snapshot
  readDebugLogs?: () => Promise<{ success: boolean; rendererLogs?: string[]; mainLogs?: string[]; conversationStore?: any; error?: string }>;

  // Diagnostic: baseline perf aggregates (startup + first-token/TTFT) for the Settings Diagnostics section
  getPerfAggregates?: () => Promise<{ startup: PerfStatSummary; firstToken: PerfStatSummary }>;
  // Diagnostic: recent raw perf samples (chronological) for the Diagnostics trend sparklines
  getPerfHistory?: (limit?: number) => Promise<{ startup: number[]; firstToken: number[] }>;
  
  // Diagnostic: get env info
  getEnv?: () => Promise<{ isE2E: boolean; isPackagedBuild: boolean; isReleaseBuild: boolean; userDataPath: string }>;
  
  // Diagnostic: get config file path
  getConfigPath?: () => Promise<string>;
  // Capture logs helper (write runtime snapshot and return path)
  captureScreen?: () => Promise<{ success: boolean; dataUrl?: string; error?: string }>;
  captureLogs?: () => Promise<{ success: boolean; path?: string; error?: string }>;
  // Test-only: invoke arbitrary IPC channels (E2E only)
  invoke?: (channel: string, ...args: any[]) => Promise<any>;

  listCustomLLMModels?: (config: { apiUrl: string; apiKey?: string; provider?: CustomLLMConfig['provider'] }) => Promise<{ success: boolean; models?: CustomModelInfo[]; error?: string }>;
  checkSubscriptionCli?: (provider: 'codex' | 'claude-code' | 'antigravity') => Promise<SubscriptionCliStatus>;
  listMediaCapabilities?: (options?: { refresh?: boolean }) => Promise<{ success: boolean; registry?: MediaCapabilityRegistry; error?: string }>;

  // Image generation helper
  executeImageGenerate?: (params: { action: string; payload?: any }) => Promise<any>;
  getGeneratedImage?: (filename: string) => Promise<string | null>;
  // Local image-gen backend (stable-diffusion.cpp) status + one-time setup.
  // Neither IPC handler (ipc-handlers.ts) ever returns null on any path, so
  // this is not Optional/nullable — see the fix note where the stray
  // duplicate declaration further down used to claim otherwise.
  sdCppStatus?: () => Promise<{ ready: boolean; hasBinary: boolean; hasModel: boolean; dir: string; modelsDir: string }>;
  sdCppAutoSetup?: () => Promise<{ success: boolean; message?: string; error?: string }>;
  onSdCppSetupProgress?: (cb: (p: { phase: string; note: string; receivedMB?: number; totalMB?: number | null }) => void) => () => void;
  sdCppSetup?: () => Promise<{ success: boolean; message?: string; dir?: string; modelsDir?: string; instructions?: string[] }>;
  // Full system/connectivity diagnostics report
  runDiagnostics?: () => Promise<{ success: boolean; error?: string; [key: string]: any }>;
  /** Settings → Report a problem (main/problem-report-ipc.ts). */
  createProblemReport?: (note?: string) => Promise<{ success: boolean; path?: string; error?: string }>;
  showProblemReport?: (file: string) => Promise<{ success: boolean; error?: string }>;

  // Clipboard helper routed through the trusted main process.
  writeClipboard?: (text: string) => Promise<{ success: boolean; error?: string }>;
  exportChat?: (markdown: string, format?: 'markdown' | 'docx' | 'pdf') => Promise<{ success: boolean; path?: string; error?: string }>;
  listTools?: () => Promise<{ success: boolean; tools?: { name: string; description: string; category: string }[]; error?: string }>;
  onReminderFired?: (cb: (data: { message: string; label: string }) => void) => () => void;
  onVoiceWake?: (cb: () => void) => () => void;
  onHardwareProfileApplied?: (cb: (data: { profile: string; vramGB: number; gpuName: string | null }) => void) => () => void;
  onConfigRecovered?: (cb: (data: { reason: string; backupPath: string | null; timestamp: string }) => void) => () => void;
  onProactiveBriefing?: (cb: (data: { content: string }) => void) => () => void;
  /** Rewrite a draft request so the assistant can act on it. */
  improvePrompt?: (draft: string) => Promise<{
    success: boolean;
    improved?: string;
    source?: 'cloud' | 'local';
    error?: string;
  }>;
  /** Fetch RSS/Atom feeds for the Feeds panel. */
  fetchFeeds?: (sources?: string[]) => Promise<{
    success: boolean;
    items: import('./feed-search').FeedItem[];
    failures: Array<{ source: string; reason: string }>;
    error?: string;
  }>;
  /**
   * The named feed sources HomeBot knows about — built-ins the user has not
   * hidden, plus their own. This is the same list the news tool reads, so a
   * source shown here is a source chat can fetch.
   */
  listFeedSources?: () => Promise<{
    sources: Array<{ id: string; description: string; builtin: boolean }>;
  }>;
  /** Add a feed by URL. The key is derived from the host when not given. */
  addFeed?: (input: {
    url: string; key?: string; description?: string; kind?: 'news' | 'podcast';
  }) => Promise<{
    success: boolean;
    feed?: { key: string; url: string; description: string; builtin: boolean };
    error?: string;
  }>;
  /**
   * Remove a user feed, or hide a built-in.
   *
   * `hidden: true` means it was a built-in and is still there — built-ins are
   * never deleted, because deleting a constant cannot be undone from the UI.
   * Say "hidden" and offer to restore it; do not report it as deleted.
   */
  removeFeed?: (key: string) => Promise<{
    success: boolean; removed?: boolean; hidden?: boolean; error?: string;
  }>;
  /** Restore a hidden built-in. */
  unhideFeed?: (key: string) => Promise<{ success: boolean; restored?: boolean; error?: string }>;
  /** Everything including hidden built-ins, for a manage-feeds view. */
  listAllFeeds?: () => Promise<{
    success: boolean;
    feeds: Array<{
      key: string; url: string; description: string; kind: 'news' | 'podcast';
      builtin: boolean; hidden: boolean;
      addedAt?: string; lastFetchedAt?: string; lastItemCount?: number;
    }>;
    error?: string;
  }>;
  /** What HomeBot can do right now, with a fix for anything that is not working. */
  getCapabilityReport?: () => Promise<{
    success: boolean;
    capabilities?: import('./capability-report').Capability[];
    summary?: { ready: number; total: number; needsAttention: import('./capability-report').Capability[] };
    error?: string;
  }>;
  /** The assistant moving the user to another panel, carrying context with them. */
  onNavigate?: (cb: (request: import('./navigation').NavRequest) => void) => () => void;

  // Fetch a web page and extract its text content
  fetchPageContent?: (url: string) => Promise<{ success: boolean; result?: { url: string; content: string; length: number; truncated: boolean }; error?: string }>;
  // RAG: index a local file path (or web content when content is provided)
  ragIndex?: (filePath: string, content?: string) => Promise<{ success: boolean; result?: { doc_id: string; filename: string; chunks_indexed: number; message: string }; error?: string }>;
  // RAG: list all indexed documents
  ragList?: () => Promise<{ success: boolean; result?: { total_documents: number; total_chunks: number; documents: Array<{ doc_id: string; filename: string; chunk_count: number }> }; error?: string }>;
  // RAG: remove a document from the index by doc_id
  ragClear?: (docId: string) => Promise<{ success: boolean; result?: { removed_chunks: number; message: string }; error?: string }>;
  // Full-text search across all stored conversations
  searchConversations?: (query: string, maxResults?: number) => Promise<{ success: boolean; data: ConversationSearchResult[]; error?: string }>;
  // Auto-generate a short title for a conversation from the first exchange
  generateTitle?: (args: { conversationId: string; userMessage: string; assistantReply: string }) => Promise<{ success: boolean; title?: string; error?: string }>;
  // Push event: fires when main process updates a conversation title
  onTitleUpdated?: (cb: (data: { conversationId: string; title: string }) => void) => () => void;
  // Telemetry event log
  readTelemetryEvents?: () => Promise<{ success: boolean; events?: any[]; error?: string }>;
  // Permission decision audit log (transparency history for the PermissionModal)
  readPermissionAudit?: () => Promise<{ success: boolean; events?: PermissionAuditEntry[]; error?: string }>;
  // Trust panel (Phase 2): read-only health + activity
  getSupervisorStatus?: () => Promise<{ success: boolean; status?: unknown; error?: string }>;
  getCrmActivity?: (limit?: number) => Promise<{ success: boolean; items?: unknown[]; error?: string }>;
  onSupervisorStatus?: (callback: (change: unknown) => void) => () => void;
  getBatchSummaries?: () => Promise<{ success: boolean; summaries?: unknown[]; error?: string }>;
  // Interactive terminal panel
  terminalCreate?: (cwd?: string) => Promise<{ success: boolean; id?: string; cwd?: string; error?: string }>;
  terminalRun?: (id: string, command: string) => Promise<{ success: boolean; error?: string }>;
  terminalKill?: (id: string) => Promise<{ success: boolean; error?: string }>;
  terminalClose?: (id: string) => Promise<{ success: boolean; error?: string }>;
  onTerminalOutput?: (callback: (chunk: TerminalOutputChunk) => void) => () => void;
  onTerminalExit?: (callback: (exit: TerminalExitEvent) => void) => () => void;
  // Workspace (Explorer + editor)
  workspaceRoot?: () => Promise<{ success: boolean; path: string }>;
  workspaceList?: (dirPath: string, options?: { showHidden?: boolean }) => Promise<{ success: boolean; path?: string; entries?: WorkspaceEntry[]; error?: string }>;
  workspaceRead?: (filePath: string) => Promise<{ success: boolean; path?: string; content?: string; language?: string; version?: string; eol?: 'lf' | 'crlf'; bom?: boolean; error?: string }>;
  workspaceSave?: (filePath: string, content: string, options?: WorkspaceSaveOptions) => Promise<{ success: boolean; version?: string; eol?: 'lf' | 'crlf'; bom?: boolean; conflict?: boolean; disk?: WorkspaceDiskSnapshot; error?: string }>;
  workspaceChooseProject?: () => Promise<WorkspaceProjectResult>;
  workspaceRecentProjects?: (folder?: string) => Promise<{ success: boolean; paths?: string[]; error?: string }>;
  workspaceFileAction?: (request: WorkspaceFileActionRequest) => Promise<WorkspaceFileActionResult>;
  workspaceRecoveryLoad?: (root: string) => Promise<WorkspaceRecoveryResult>;
  workspaceRecoverySave?: (root: string, state: WorkspaceRecoveryState) => Promise<{ success: boolean; error?: string }>;
  workspaceLanguage?: (request: WorkspaceLanguageRequest) => Promise<WorkspaceLanguageResult>;
  workspaceIdeSettings?: (request: { action: 'get' | 'read' | 'save'; which?: 'settings' | 'keybindings'; text?: string }) => Promise<any>;
  workspaceLsp?: (request: import('./workspace-lsp-types').LspRequest) => Promise<import('./workspace-lsp-types').LspResult>;
  workspaceProjectTools?: (request: import('./workspace-project-tools-types').ProjectToolsRequest) => Promise<import('./workspace-project-tools-types').ProjectToolsResult>;
  workspaceGitAction?: (request: WorkspaceGitActionRequest) => Promise<WorkspaceGitActionResult>;
  workspaceDebug?: (request: WorkspaceDebugRequest) => Promise<WorkspaceDebugResult>;
  workspaceTests?: (request: WorkspaceTestRequest) => Promise<WorkspaceTestResult>;
  workspaceTerminalProfiles?: () => Promise<WorkspaceTerminalResult>;
  workspaceTerminalList?: (request: { projectDir: string }) => Promise<WorkspaceTerminalResult>;
  workspaceTerminalCreate?: (request: WorkspaceTerminalCreateRequest) => Promise<WorkspaceTerminalResult>;
  workspaceTerminalWrite?: (request: { sessionId: string; data: string }) => Promise<WorkspaceTerminalResult>;
  workspaceTerminalResize?: (request: { sessionId: string; cols: number; rows: number }) => Promise<WorkspaceTerminalResult>;
  workspaceTerminalInterrupt?: (request: { sessionId: string }) => Promise<WorkspaceTerminalResult>;
  workspaceTerminalClose?: (request: { sessionId: string }) => Promise<WorkspaceTerminalResult>;
  onWorkspaceTerminalEvent?: (callback: (event: WorkspaceTerminalEvent) => void) => () => void;
  workspaceAiSession?: (root: string) => Promise<WorkspaceAiSessionResult>;
  workspaceAiSaveSession?: (root: string, turns: WorkspaceAiTurn[]) => Promise<{ success: boolean; error?: string }>;
  workspaceAiPreparePlan?: (root: string, text: string) => Promise<WorkspaceAiPlan>;
  workspaceAiApprovePlan?: (root: string, id: string) => Promise<WorkspaceAiPlan>;
  workspaceAiRules?: (root: string) => Promise<WorkspaceAiRulesResult>;
  workspaceCodeSearch?: (root: string, query: string, semantic?: boolean) => Promise<WorkspaceCodeSearchResult>;
  workspaceCodeComplete?: (root: string, prefix: string, suffix: string) => Promise<WorkspaceCodeCompletionResult>;
  workspaceCodeCompleteSetup?: () => Promise<{ success: boolean; installed?: boolean; model?: string; reason?: string; error?: string }>;
  workspaceCheckpointList?: (root: string) => Promise<{ success: boolean; checkpoints?: WorkspaceCheckpointRow[]; runs?: WorkspaceCheckpointRun[]; error?: string }>;
  workspaceCheckpointCompare?: (root: string, id: string) => Promise<WorkspaceCheckpointCompareResult>;
  workspaceCheckpointRestore?: (root: string, id: string, options?: WorkspaceCheckpointRestoreOptions) => Promise<WorkspaceCheckpointRestoreResult>;
  workspaceCheckpointCompareRun?: (root: string, id: string) => Promise<WorkspaceCheckpointRunComparison>;
  workspaceCheckpointRestoreRun?: (root: string, id: string, options?: WorkspaceCheckpointRunRestoreOptions) => Promise<WorkspaceCheckpointRunRestoreResult>;
  workspaceTrustedFolders?: () => Promise<WorkspaceTrustedFoldersResult>;
  workspaceRevokeFolder?: (root: string) => Promise<WorkspaceTrustedFoldersResult>;
  workspaceAiMcpStatus?: () => Promise<WorkspaceAiMcpStatusResult>;
  /** IDE-9: search across files, and the line-exact replace. */
  workspaceSearch?: (opts: {
    pattern: string;
    directory?: string;
    file_pattern?: string;
    case_sensitive?: boolean;
  }) => Promise<{
    success: boolean;
    pattern?: string;
    directory?: string;
    match_count?: number;
    matches?: Array<{ file: string; path: string; line: number; text: string }>;
    error?: string;
  }>;
  workspaceReplace?: (
    filePath: string,
    edits: Array<{ line: number; oldText: string; newText: string }>,
  ) => Promise<{
    success: boolean;
    applied?: number;
    skipped?: Array<{ line: number; reason: string }>;
    error?: string;
  }>;
  /** IDE-11: package scripts and parsed compiler/linter Problems. */
  workspaceTaskList?: (args: { projectDir: string }) => Promise<WorkspaceTaskListResult>;
  workspaceTaskRun?: (args: WorkspaceTaskRequest) => Promise<WorkspaceTaskRunResult>;
  workspaceTaskStop?: (args: { taskId: string }) => Promise<{ success: boolean; error?: string }>;
  workspaceTaskStatus?: (args: { projectDir: string }) => Promise<{ success: boolean; task?: WorkspaceTaskEvent | null; error?: string }>;
  onWorkspaceTaskEvent?: (callback: (event: WorkspaceTaskEvent) => void) => () => void;
  // Source Control panel (main/workspace-git.ts). Paths are repository-relative with forward slashes.
  workspaceGitStatus?: (folder: string) => Promise<{ success: boolean; error?: string; isRepo?: boolean; root?: string; branch?: string;
    staged?: WorkspaceGitChange[]; unstaged?: WorkspaceGitChange[] }>;
  workspaceGitStage?: (folder: string, files: string[]) => Promise<{ success: boolean; error?: string }>;
  workspaceGitUnstage?: (folder: string, files: string[]) => Promise<{ success: boolean; error?: string }>;
  workspaceGitCommit?: (folder: string, message: string) => Promise<{ success: boolean; error?: string; hash?: string }>;
  workspaceGitBranches?: (folder: string) => Promise<{ success: boolean; error?: string; current?: string; branches?: string[] }>;
  workspaceGitCheckout?: (folder: string, branch: string) => Promise<{ success: boolean; error?: string }>;
  /** IDE-3: assistant edits waiting for review, and the accept/reject decisions. */
  workspaceProposals?: (root?: string) => Promise<{ success: boolean; proposals?: Array<{ id: string; path: string; tool: string; at: number; created: boolean;
    stats: { added: number; removed: number; approximate: boolean };
    hunks: Array<{ beforeStart: number; afterStart: number; lines: Array<{ type: 'equal' | 'add' | 'remove'; before: number | null; after: number | null; text: string }> }> }>; error?: string }>;
  workspaceProposalAccept?: (id: string, hunkIndexes: number[]) => Promise<{ success: boolean; path?: string; applied?: number; error?: string }>;
  workspaceProposalReject?: (id: string) => Promise<{ success: boolean; error?: string }>;
  onAssistantToolActivity?: (callback: (info: AssistantToolActivity) => void) => () => void;
  getCrmDashboard?: () => Promise<{ success: boolean; summary?: {
    openDealCount: number;
    openPipelineValueCents: number;
    pipelineValueFormatted: string;
    staleDealCount: number;
    tasksDueTodayCount: number;
    tasksOverdueCount: number;
    isEmpty: boolean;
  } | null; error?: string }>;
  onBatchSummary?: (callback: (summary: unknown) => void) => () => void;
  clearPermissionAudit?: () => Promise<{ success: boolean; error?: string }>;
  exportPermissionAudit?: () => Promise<{ success: boolean; path?: string; error?: string }>;
  // Analytics summary (aggregated conversation + event stats)
  getAnalyticsSummary?: () => Promise<{ success: boolean; summary?: any; error?: string }>;
  // Shell file helpers
  showInFolder?: (filePath: string) => Promise<{ success: boolean; error?: string }>;
  openFile?: (filePath: string) => void;
  openExternalUrl?: (url: string) => Promise<{ success: boolean; error?: string }>;
  // MCP server management
  mcpListServers?: () => Promise<any>;
  mcpGetStatus?: () => Promise<any>;
  mcpAddServer?: (config: any) => Promise<any>;
  mcpRemoveServer?: (name: string) => Promise<any>;
  mcpToggleServer?: (name: string, enabled: boolean) => Promise<any>;

  exportSettings?: () => Promise<{ success: boolean; path?: string; error?: string }>;
  importSettings?: (filePath: string) => Promise<{ success: boolean; restoredAt?: string; error?: string }>;

  parseDocument?: (filePath: string) => Promise<{
    success: boolean;
    text?: string;
    html?: string;
    fileName?: string;
    pageCount?: number;
    type?: string;
    error?: string;
  }>;
  writeDocument?: (filePath: string, content: string) => Promise<{ success: boolean; error?: string }>;

  // GPU VRAM detection and hardware-aware model recommendations
  detectGpuVram?: () => Promise<{
    success: boolean;
    vramGB?: number | null;
    gpuName?: string | null;
    method?: string;
    recommendation?: {
      mode: 'moa' | 'single';
      preset?: string | null;
      model?: string | null;
      reason: string;
    } | null;
    error?: string;
  }>;

  // Pull an Ollama model by name
  pullModel?: (modelName: string) => Promise<{
    success: boolean;
    model?: string;
    status?: string;
    error?: string;
  }>;

  // Pull an Ollama model with streaming progress events
  pullModelStream?: (modelName: string) => Promise<{
    success: boolean;
    model?: string;
    error?: string;
  }>;

  // Subscribe to model pull progress events (fired during pullModelStream)
  onPullModelProgress?: (cb: (data: {
    model: string;
    status: string;
    percent: number | null;
    completedMB: number | null;
    totalMB: number | null;
  }) => void) => () => void;

  // Check if Ollama is installed on the system (checks PATH and common locations)
  checkOllamaInstalled?: () => Promise<{ installed: boolean; path: string | null }>;

  // Download and silently install Ollama, then start the server
  downloadOllama?: () => Promise<{ success: boolean; error?: string }>;

  // Subscribe to Ollama download/install progress events
  onOllamaDownloadProgress?: (cb: (data: {
    stage: 'downloading' | 'installing' | 'starting' | 'ready';
    percent: number;
    downloadedMB?: number;
    totalMB?: number;
  }) => void) => () => void;

  // Attempt to start Ollama (`ollama serve`) detached. Resolves once the
  // server responds on /api/tags, or with an error if it can't be launched.
  startOllama?: () => Promise<{
    success: boolean;
    alreadyRunning?: boolean;
    error?: string;
  }>;

  // List installed Ollama models
  listOllamaModels?: () => Promise<{
    success: boolean;
    models: Array<{ name: string; size: number; modifiedAt: string; details: any }>;
    error?: string;
  }>;

  // Delete an Ollama model
  deleteOllamaModel?: (modelName: string) => Promise<{
    success: boolean;
    model?: string;
    error?: string;
  }>;

  // Push event: fires when main process determines Ollama reachability on startup
  onOllamaStatus?: (cb: (data: { online: boolean; url: string }) => void) => () => void;
  onModelFallback?: (cb: (data: { from: string; to: string }) => void) => () => void;
  onConversationCompacted?: (cb: (data: { conversationId: string; originalCount: number; compactedCount: number }) => void) => () => void;

  // Export a single conversation to disk as Markdown or JSON
  exportConversation?: (conversationId: string, format?: 'markdown' | 'json' | 'docx' | 'pdf') => Promise<{
    success: boolean;
    path?: string;
    error?: string;
  }>;

  // Quiz mode: generate quiz questions via LLM
  generateQuiz?: (params: QuizRequest) => Promise<QuizResponse>;
  // Quiz mode: generate quiz from RAG-indexed documents (Study Buddy)
  generateQuizFromRag?: (params: { topic: string; difficulty: string; questionCount: number }) => Promise<QuizResponse>;
  // Quiz mode: save progress to disk
  saveQuizProgress?: (progress: QuizProgress) => Promise<{ success: boolean; error?: string }>;
  // Quiz mode: load saved progress
  loadQuizProgress?: () => Promise<{ success: boolean; data?: QuizProgress; error?: string }>;

  // Automation Center
  loadAutomations?: () => Promise<{ automations: SavedAutomation[] }>;
  createAutomation?: (data: { name: string; description: string; instructions: string; trigger: string; scheduleMinutes?: number; watchPath?: string; watchPattern?: string; n8nWebhookUrl?: string; deployToN8n?: boolean }) => Promise<{ automation: SavedAutomation; error?: string }>;
  updateAutomation?: (data: { id: string; enabled?: boolean; name?: string; description?: string; instructions?: string; trigger?: string; scheduleMinutes?: number; watchPath?: string; watchPattern?: string; n8nWebhookUrl?: string }) => Promise<{ success: boolean; error?: string }>;
  /**
   * Removes the automation and the n8n workflow it deployed. Without `force`
   * this refuses when the workflow cannot be deleted, keeping the automation so
   * the workflow is never left running with nothing pointing at it; `warning`
   * reports a workflow that outlived a forced delete.
   */
  deleteAutomation?: (data: { id: string; force?: boolean }) => Promise<{
    success: boolean;
    error?: string;
    warning?: string;
    n8nWorkflowId?: string;
  }>;
  runAutomation?: (data: { id: string }) => Promise<{ success: boolean; result?: string; error?: string }>;
  testN8nConnection?: (data: { baseUrl?: string; apiKey?: string }) => Promise<{ reachable: boolean; authenticated: boolean | null; error?: string }>;

  // Automation Center → Credentials. Metadata only: no response ever carries
  // a secret value or the n8n API key (it is reported as hasApiKey).
  automationCredentialsList?: () => Promise<AutomationCredentialListResponse>;
  automationCredentialSave?: (data: AutomationCredentialSaveInput) => Promise<{ success: boolean; credential?: AutomationCredential; error?: string; status?: string; upgrade?: unknown }>;
  automationCredentialDelete?: (data: { id: string; force?: boolean }) => Promise<{ success: boolean; error?: string; warning?: string; remoteFailed?: boolean; status?: string; upgrade?: unknown }>;
  automationCredentialTest?: (data: { id: string }) => Promise<{ success: boolean; credential?: AutomationCredential; error?: string; status?: string; upgrade?: unknown }>;
  automationN8nKeySave?: (data: { apiKey?: string; clear?: boolean; baseUrl?: string }) => Promise<{ success: boolean; n8n?: { baseUrl: string; hasApiKey: boolean }; error?: string; status?: string; upgrade?: unknown }>;

  // Project Dashboard (read-only; snapshot and settings carry no secrets).
  projectDashboardGet?: () => Promise<{ success: boolean; settings: DashboardSettings; snapshot: DashboardSnapshot | null }>;
  projectDashboardRefresh?: () => Promise<{ success: boolean; snapshot?: DashboardSnapshot; error?: string; cacheError?: string }>;
  projectDashboardSaveSettings?: (settings: DashboardSettings) => Promise<{ success: boolean; settings?: DashboardSettings; error?: string }>;

  // Video Editing (FFmpeg-based trim & splice)
  mediaTrimClip?: (args: { videoPath: string; startSec: number; durationSec: number }) => Promise<{
    success: boolean;
    result?: {
      path: string;
      originalPath: string;
      originalSize: number;
      trimmedSize: number;
    };
    error?: string;
  }>;
  mediaSpliceVideo?: (args: { clips: string[]; outputPath: string }) => Promise<{
    success: boolean;
    result?: {
      path: string;
      clipCount: number;
      originalTotalSize: number;
      outputSize: number;
    };
    error?: string;
  }>;

  // Multi-Project Orchestrator (aden-hub/projects.yaml)
  projectsSnapshot?: (opts?: { probeHealth?: boolean }) => Promise<{
    ok: boolean;
    snapshot?: import('./project-orchestrator').ProjectOrchestratorSnapshot;
    error?: string;
  }>;
  projectsUpdate?: (args: {
    query: string;
    patch: import('./project-orchestrator').ProjectUpdatePatch;
  }) => Promise<{
    ok: boolean;
    project?: import('./project-orchestrator').ProjectRecord;
    error?: string;
  }>;
  projectsAdd?: (
    input: Partial<import('./project-orchestrator').ProjectRecord> & { id: string; name: string },
  ) => Promise<{
    ok: boolean;
    project?: import('./project-orchestrator').ProjectRecord;
    error?: string;
  }>;
  projectsDispatch?: (args: {
    action: import('./project-orchestrator').ProjectOrchestratorAction;
    project?: string;
  }) => Promise<import('./project-orchestrator').ProjectActionResult>;
  projectsBriefing?: () => Promise<{
    ok: boolean;
    snapshot?: import('./project-orchestrator').ProjectOrchestratorSnapshot;
    briefing?: string;
    error?: string;
  }>;
}

// ── Quiz Types ──────────────────────────────────────────────────────────────

export type QuizDifficulty = 'beginner' | 'intermediate' | 'advanced';
export type QuizQuestionType = 'multiple-choice' | 'code-output' | 'bug-fix' | 'fill-blank' | 'concept';

export interface QuizRequest {
  topic: string;
  difficulty: QuizDifficulty;
  questionCount: number;
  questionTypes?: QuizQuestionType[];
  language?: string;
}

export interface QuizQuestion {
  id: string;
  type: QuizQuestionType;
  question: string;
  code?: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

export interface QuizResponse {
  success: boolean;
  questions?: QuizQuestion[];
  error?: string;
}

export interface QuizProgress {
  totalQuizzes: number;
  totalCorrect: number;
  totalAnswered: number;
  topicScores: Record<string, { correct: number; total: number }>;
  streak: number;
  bestStreak: number;
  lastQuizDate?: string;
}

// ── Automation Types ────────────────────────────────────────────────────────

export interface SavedAutomation {
  id: string;
  name: string;
  description: string;
  instructions: string;
  /** "file" = runs when a new file appears in watchPath */
  trigger: 'manual' | 'schedule' | 'file';
  scheduleMinutes?: number;
  /** For trigger="file": the watched folder (inside the user folder). */
  watchPath?: string;
  /** For trigger="file": optional filename filter like "*.csv". */
  watchPattern?: string;
  n8nWebhookUrl?: string;
  n8nWorkflowId?: string;
  enabled: boolean;
  lastRun?: string;
  lastResult?: string;
  lastStatus?: 'success' | 'error';
  createdAt: string;
}

/** Episode script returned by the Media Studio generator (mirrors main/movie/episode-script-generator). */
export interface GeneratedEpisodeScript {
  schemaVersion: number;
  title: string;
  logline: string;
  genre: string;
  totalDurationSec: number;
  shots: Array<{
    shotId: string;
    order: number;
    title: string;
    prompt: string;
    framing: string;
    lens: string;
    movement: string;
    durationSec: number;
    narration: string;
    characters: string[];
    beatType: string;
  }>;
}

// ── Automation Center → Credentials (renderer-facing shapes) ──
export type AutomationCredentialKind = 'apiKeyHeader' | 'basicAuth' | 'oauth2' | 'smtp' | 'generic';
export type AutomationCredentialStatus = 'not_synced' | 'connected' | 'failed';

export interface AutomationCredentialFieldSpec {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  input: 'text' | 'url' | 'number' | 'checkbox' | 'select';
  options?: Array<{ value: string; label: string }>;
  defaultValue?: string | number | boolean;
  placeholder?: string;
  tooltip: string;
  n8nKey?: string;
}

export interface AutomationCredentialKindSpec {
  kind: AutomationCredentialKind;
  label: string;
  n8nType: string;
  tooltip: string;
  fields: AutomationCredentialFieldSpec[];
}

export interface AutomationCredential {
  id: string;
  name: string;
  kind: AutomationCredentialKind;
  n8nType: string;
  fields: Record<string, string | number | boolean>;
  secretFieldsSet: string[];
  genericFields?: Array<{ key: string; secret: boolean }>;
  status: AutomationCredentialStatus;
  lastError?: string;
  statusNote?: string;
  n8nCredentialId?: string;
  syncedAt?: string;
  testedAt?: string;
  dirty: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationCredentialSaveInput {
  id?: string;
  name: string;
  kind: AutomationCredentialKind;
  n8nType?: string;
  fields?: Record<string, unknown>;
  secrets?: Record<string, string>;
  clearSecrets?: string[];
  genericFields?: Array<{ key: string; secret: boolean }>;
}

export interface AutomationCredentialListResponse {
  success: boolean;
  error?: string;
  credentials: AutomationCredential[];
  kinds: AutomationCredentialKindSpec[];
  n8n: { baseUrl: string; hasApiKey: boolean };
  encryptionAvailable: boolean;
}
