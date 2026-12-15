/**
 * Pure, Electron-free AI provider failover & retry classification helpers.
 *
 * Builds a deterministic, deduplicated priority chain across the active primary
 * provider, configured cloud API key backups, active subscription CLIs, and
 * local Ollama fallback so chat never dead-ends on transient outages or rate limits.
 */

import { apiKeyForProvider, resolveCloudLLM, type CloudLLMSettingsSlice } from './cloud-llm';
import { isCliProvider } from './provider-urls';
import { CURATED_METERED_MODELS, SUBSCRIPTION_CLI_MODELS } from './subscription-models';

export type FailoverProviderKind = 'custom-cloud' | 'subscription-cli' | 'ollama-local';

export interface FailoverTarget {
  id: string;
  kind: FailoverProviderKind;
  label: string;
  provider: string;
  model: string;
  priority: number;
  reason: string;
}

export interface FailoverAttempt {
  targetId: string;
  label: string;
  ok: boolean;
  latencyMs: number;
  error?: string;
  retryable?: boolean;
}

export interface FailoverSummary {
  usedTarget: FailoverTarget;
  failedOver: boolean;
  fallbackFrom?: string;
  attempts: FailoverAttempt[];
}

export interface FailoverEnvironment {
  ollamaReachable?: boolean;
  ollamaModels?: string[];
  activeCliProviders?: string[];
}

interface BackupCloudSpec {
  provider: string;
  label: string;
  legacyKeyField?: string;
  defaultModel: string;
}

const BACKUP_CLOUD_SPECS: readonly BackupCloudSpec[] = [
  {
    provider: 'google-ai-studio',
    label: 'Google Gemini',
    legacyKeyField: 'geminiApiKey',
    defaultModel: CURATED_METERED_MODELS['google-ai-studio']?.[0]?.id || 'gemini-2.5-flash',
  },
  {
    provider: 'openrouter',
    label: 'OpenRouter',
    legacyKeyField: 'openrouterApiKey',
    defaultModel: CURATED_METERED_MODELS.openrouter?.[0]?.id || 'auto',
  },
  {
    provider: 'openai',
    label: 'OpenAI',
    legacyKeyField: 'openaiApiKey',
    defaultModel: CURATED_METERED_MODELS.openai?.[1]?.id || 'gpt-4o-mini',
  },
  {
    provider: 'anthropic',
    label: 'Anthropic',
    legacyKeyField: 'anthropicApiKey',
    defaultModel: CURATED_METERED_MODELS.anthropic?.[0]?.id || 'claude-sonnet-5',
  },
  {
    provider: 'groq',
    label: 'Groq',
    legacyKeyField: 'groqApiKey',
    defaultModel: CURATED_METERED_MODELS.groq?.[0]?.id || 'llama-3.3-70b-versatile',
  },
  {
    provider: 'deepseek',
    label: 'DeepSeek',
    legacyKeyField: 'deepseekApiKey',
    defaultModel: CURATED_METERED_MODELS.deepseek?.[0]?.id || 'deepseek-flash',
  },
  {
    provider: 'moonshot',
    label: 'Moonshot',
    legacyKeyField: 'moonshotApiKey',
    defaultModel: 'moonshot-v1-8k',
  },
];

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  'google-ai-studio': 'Google Gemini',
  'google-gemini': 'Google Gemini',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  groq: 'Groq',
  deepseek: 'DeepSeek',
  moonshot: 'Moonshot',
  tokenrouter: 'TokenRouter',
  huggingface: 'Hugging Face',
  cerebras: 'Cerebras',
  sambanova: 'SambaNova',
  together: 'Together',
  custom: 'Custom Cloud',
  'claude-code': 'Claude Code CLI',
  codex: 'Codex CLI',
  antigravity: 'Antigravity CLI',
  ollama: 'Ollama Local',
};

const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);
const NON_RETRYABLE_HTTP_STATUSES = new Set([401, 403]);
const RETRYABLE_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'ECONNRESET',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

const TIMEOUT_ABORT_PATTERN = /\b(aborted due to timeout|timeout|timed out)\b/i;
const USER_CANCEL_PATTERN = /\b(cancell?ed by user|user cancell?ed|aborted by user|user aborted)\b/i;
const AUTH_ERROR_PATTERN =
  /\b(401|403|unauthorized|forbidden|invalid[\s_-]?api[\s_-]?key|incorrect[\s_-]?api[\s_-]?key|invalid[\s_-]?x-api-key|authentication failed|missing[\s_-]?api[\s_-]?key)\b/i;
const RETRYABLE_MESSAGE_PATTERN =
  /\b(429|500|502|503|504|529|econnrefused|etimedout|enotfound|econnreset|socket hang up|rate[\s_-]?limit|too many requests|quota exceeded|overloaded|capacity|service unavailable|bad gateway|gateway timeout|internal server error|timeout|timed out|aborted due to timeout)\b/i;

function extractNumericStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const record = error as Record<string, unknown>;
  const candidates: unknown[] = [
    record.status,
    record.statusCode,
    (record.response as Record<string, unknown> | undefined)?.status,
    (record.response as Record<string, unknown> | undefined)?.statusCode,
    (record.cause as Record<string, unknown> | undefined)?.status,
    (record.cause as Record<string, unknown> | undefined)?.statusCode,
  ];
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

function extractErrorFields(error: unknown): { name: string; code: string; message: string } {
  if (typeof error === 'string') {
    return { name: '', code: '', message: error };
  }
  if (!error || typeof error !== 'object') {
    return { name: '', code: '', message: error == null ? '' : String(error) };
  }
  const record = error as Record<string, unknown>;
  const cause = record.cause && typeof record.cause === 'object'
    ? (record.cause as Record<string, unknown>)
    : undefined;

  const name = typeof record.name === 'string'
    ? record.name
    : typeof cause?.name === 'string'
      ? cause.name
      : '';
  const code = typeof record.code === 'string'
    ? record.code
    : typeof cause?.code === 'string'
      ? cause.code
      : '';

  const messageParts: string[] = [];
  if (typeof record.message === 'string' && record.message.trim()) {
    messageParts.push(record.message.trim());
  }
  if (typeof cause?.message === 'string' && cause.message.trim()) {
    messageParts.push(cause.message.trim());
  }
  if (typeof record.error === 'string' && record.error.trim()) {
    messageParts.push(record.error.trim());
  }
  const responseData = (record.response as Record<string, unknown> | undefined)?.data;
  if (typeof responseData === 'string' && responseData.trim()) {
    messageParts.push(responseData.trim());
  } else if (responseData && typeof responseData === 'object') {
    const dataMsg = (responseData as Record<string, unknown>).message
      ?? ((responseData as Record<string, unknown>).error as Record<string, unknown> | undefined)?.message;
    if (typeof dataMsg === 'string' && dataMsg.trim()) {
      messageParts.push(dataMsg.trim());
    }
  }

  return {
    name,
    code,
    message: messageParts.join(' '),
  };
}

/**
 * Classifies whether a provider failure is transient/retryable (and should
 * trigger automatic failover) versus permanent or user-initiated.
 */
export function isRetryableProviderError(error: unknown): boolean {
  if (error == null) return false;

  const status = extractNumericStatus(error);
  const { name, code, message } = extractErrorFields(error);
  const upperCode = code.toUpperCase();

  // Explicit user cancellation must never fail over.
  if (USER_CANCEL_PATTERN.test(message)) {
    return false;
  }

  // Permanent auth / permission failures must stop immediately.
  if (status !== null && NON_RETRYABLE_HTTP_STATUSES.has(status)) {
    return false;
  }
  if (AUTH_ERROR_PATTERN.test(message)) {
    return false;
  }

  // AbortError is retryable ONLY when explicitly caused by a timeout.
  if (name === 'AbortError' || upperCode === 'ABORT_ERR' || upperCode === 'ERR_CANCELED') {
    return TIMEOUT_ABORT_PATTERN.test(message);
  }

  if (status !== null && RETRYABLE_HTTP_STATUSES.has(status)) {
    return true;
  }

  if (upperCode && RETRYABLE_ERROR_CODES.has(upperCode)) {
    return true;
  }

  if (name === 'TimeoutError') {
    return true;
  }

  return RETRYABLE_MESSAGE_PATTERN.test(message);
}

function canonicalProviderKey(provider: string): string {
  const lower = provider.trim().toLowerCase();
  if (lower === 'gemini' || lower === 'google-gemini' || lower === 'google-ai-studio') {
    return 'google-ai-studio';
  }
  return lower;
}

function displayNameForProvider(provider: string): string {
  const lower = provider.trim().toLowerCase();
  return PROVIDER_DISPLAY_NAMES[lower] || provider;
}

function defaultModelForProvider(provider: string): string {
  const canonical = canonicalProviderKey(provider);
  const cliList = SUBSCRIPTION_CLI_MODELS[canonical];
  if (cliList && cliList.length > 0) {
    return canonical === 'claude-code' ? 'sonnet' : cliList[0].id;
  }
  const spec = BACKUP_CLOUD_SPECS.find((item) => item.provider === canonical);
  if (spec) return spec.defaultModel;
  const curated = CURATED_METERED_MODELS[canonical];
  if (curated && curated.length > 0) return curated[0].id;
  return 'default';
}

function readBackupApiKey(settings: Record<string, unknown>, spec: BackupCloudSpec): string {
  const viaShared = apiKeyForProvider(settings as unknown as CloudLLMSettingsSlice, spec.provider);
  if (viaShared) return viaShared;

  if (spec.provider === 'google-ai-studio') {
    const geminiAlt = apiKeyForProvider(settings as unknown as CloudLLMSettingsSlice, 'google-gemini');
    if (geminiAlt) return geminiAlt;
  }

  if (spec.legacyKeyField) {
    const direct = settings[spec.legacyKeyField];
    if (typeof direct === 'string' && direct.trim()) {
      return direct.trim();
    }
  }

  const map = settings.providerApiKeys;
  if (map && typeof map === 'object') {
    const fromMap = (map as Record<string, unknown>)[spec.provider];
    if (typeof fromMap === 'string' && fromMap.trim()) {
      return fromMap.trim();
    }
  }

  return '';
}

function isEmbeddingOnlyModel(modelName: string): boolean {
  return /(^|[:/_-])(embed|embedding|nomic-embed|mxbai-embed|bge-|all-minilm|snowflake-arctic-embed)/i.test(
    modelName,
  );
}

function selectPreferredOllamaModel(
  settings: Record<string, unknown>,
  availableModels: string[],
): string | null {
  const cleaned = availableModels
    .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
    .map((m) => m.trim());
  if (cleaned.length === 0) return null;

  const configuredChatModel =
    typeof settings.chatModel === 'string' ? settings.chatModel.trim() : '';

  if (configuredChatModel) {
    const exact = cleaned.find((m) => m.toLowerCase() === configuredChatModel.toLowerCase());
    if (exact) return exact;
    const withoutLatest = configuredChatModel.replace(/:latest$/i, '').toLowerCase();
    const loose = cleaned.find(
      (m) => m.replace(/:latest$/i, '').toLowerCase() === withoutLatest,
    );
    if (loose) return loose;
  }

  const chatCandidates = cleaned.filter((m) => !isEmbeddingOnlyModel(m));
  const pool = chatCandidates.length > 0 ? chatCandidates : cleaned;

  for (const familyPattern of [/\bqwen/i, /\bllama/i, /\bgemma/i]) {
    const match = pool.find((m) => familyPattern.test(m));
    if (match) return match;
  }

  return pool[0];
}

function hydrateSettingsForCloudResolution(
  settings: Record<string, unknown>,
): CloudLLMSettingsSlice {
  const existingMap =
    settings.providerApiKeys && typeof settings.providerApiKeys === 'object'
      ? ({ ...(settings.providerApiKeys as Record<string, string>) } as Record<string, string>)
      : {};

  for (const spec of BACKUP_CLOUD_SPECS) {
    if (!existingMap[spec.provider] && spec.legacyKeyField) {
      const legacyVal = settings[spec.legacyKeyField];
      if (typeof legacyVal === 'string' && legacyVal.trim()) {
        existingMap[spec.provider] = legacyVal.trim();
      }
    }
  }

  const geminiKey =
    existingMap['google-ai-studio'] ||
    existingMap['google-gemini'] ||
    (typeof settings.geminiApiKey === 'string' ? settings.geminiApiKey.trim() : '');
  if (geminiKey) {
    if (!existingMap['google-ai-studio']) existingMap['google-ai-studio'] = geminiKey;
    if (!existingMap['google-gemini']) existingMap['google-gemini'] = geminiKey;
    if (!existingMap.gemini) existingMap.gemini = geminiKey;
  }

  return {
    ...(settings as unknown as CloudLLMSettingsSlice),
    providerApiKeys: existingMap,
  };
}

/**
 * Builds a deterministic, deduplicated AI provider failover chain:
 *  1. Active primary provider from settings (Cloud API / Subscription CLI / Local Ollama)
 *  2. Secondary configured cloud API keys & active subscription CLIs
 *  3. Local Ollama fallback (when reachable and at least one local model is installed)
 */
export function buildProviderFailoverChain(
  settings: Record<string, unknown>,
  env?: FailoverEnvironment,
): FailoverTarget[] {
  const safeSettings = (settings && typeof settings === 'object' ? settings : {}) as Record<
    string,
    unknown
  >;
  const targets: Omit<FailoverTarget, 'priority'>[] = [];
  const seenKeys = new Set<string>();

  const pushTarget = (target: Omit<FailoverTarget, 'priority'>): void => {
    const dedupKey = `${target.kind}:${canonicalProviderKey(target.provider)}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    targets.push(target);
  };

  const cloud = resolveCloudLLM(hydrateSettingsForCloudResolution(safeSettings));
  const uncensoredMode = Boolean(safeSettings.uncensoredMode);
  const rawCustomLLM =
    safeSettings.customLLM && typeof safeSettings.customLLM === 'object'
      ? (safeSettings.customLLM as Record<string, unknown>)
      : null;

  const availableOllamaModels = Array.isArray(env?.ollamaModels)
    ? env.ollamaModels.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
    : [];

  // 1. Active primary provider
  if (cloud.active && cloud.config) {
    const provider = cloud.config.provider;
    const kind: FailoverProviderKind = isCliProvider(provider)
      ? 'subscription-cli'
      : 'custom-cloud';
    const model = (cloud.config.model || '').trim() || defaultModelForProvider(provider);
    const label = `${displayNameForProvider(provider)} (${model})`;
    pushTarget({
      id: `${kind}:${canonicalProviderKey(provider)}:${model}`,
      kind,
      label,
      provider,
      model,
      reason: 'Active primary provider from settings',
    });
  } else {
    const primaryLocalModel = uncensoredMode
      ? (typeof safeSettings.uncensoredModel === 'string' && safeSettings.uncensoredModel.trim())
        || 'dolphin-mistral:7b'
      : (typeof safeSettings.chatModel === 'string' && safeSettings.chatModel.trim())
        || selectPreferredOllamaModel(safeSettings, availableOllamaModels)
        || 'qwen2.5:7b';

    pushTarget({
      id: `ollama-local:ollama:${primaryLocalModel}`,
      kind: 'ollama-local',
      label: `Ollama Local (${primaryLocalModel})`,
      provider: 'ollama',
      model: primaryLocalModel,
      reason: uncensoredMode
        ? 'Active primary local uncensored model'
        : 'Active primary local Ollama model',
    });
  }

  // Respect uncensoredMode privacy promise: never silently fail over to hosted cloud providers.
  if (!uncensoredMode) {
    // 2a. Secondary configured cloud API keys
    const customProvider =
      typeof rawCustomLLM?.provider === 'string' ? canonicalProviderKey(rawCustomLLM.provider) : '';
    const customModel =
      typeof rawCustomLLM?.model === 'string' ? rawCustomLLM.model.trim() : '';
    const customKey =
      typeof rawCustomLLM?.apiKey === 'string' ? rawCustomLLM.apiKey.trim() : '';

    for (const spec of BACKUP_CLOUD_SPECS) {
      let apiKey = readBackupApiKey(safeSettings, spec);
      if (!apiKey && customProvider === spec.provider && customKey) {
        apiKey = customKey;
      }
      if (!apiKey) continue;

      const model =
        customProvider === spec.provider && customModel ? customModel : spec.defaultModel;
      pushTarget({
        id: `custom-cloud:${spec.provider}:${model}`,
        kind: 'custom-cloud',
        label: `${spec.label} (${model})`,
        provider: spec.provider,
        model,
        reason: `Backup cloud provider (${spec.label} API key configured)`,
      });
    }

    // 2b. Secondary active subscription CLIs discovered in environment
    const activeClis = Array.isArray(env?.activeCliProviders) ? env.activeCliProviders : [];
    for (const rawCli of activeClis) {
      if (typeof rawCli !== 'string') continue;
      const cli = rawCli.trim().toLowerCase();
      if (!isCliProvider(cli)) continue;

      const model =
        customProvider === cli && customModel ? customModel : defaultModelForProvider(cli);
      pushTarget({
        id: `subscription-cli:${cli}:${model}`,
        kind: 'subscription-cli',
        label: `${displayNameForProvider(cli)} (${model})`,
        provider: cli,
        model,
        reason: `Backup subscription CLI (${displayNameForProvider(cli)} available)`,
      });
    }
  }

  // 3. Local Ollama fallback (when primary was cloud/CLI and local Ollama is reachable with models)
  if (env?.ollamaReachable === true && availableOllamaModels.length > 0) {
    const fallbackModel = selectPreferredOllamaModel(safeSettings, availableOllamaModels);
    if (fallbackModel) {
      pushTarget({
        id: `ollama-local:ollama:${fallbackModel}`,
        kind: 'ollama-local',
        label: `Ollama Local (${fallbackModel})`,
        provider: 'ollama',
        model: fallbackModel,
        reason: 'Local Ollama fallback when cloud providers are down or rate-limited',
      });
    }
  }

  return targets.map((target, index) => ({
    ...target,
    priority: index + 1,
  }));
}
