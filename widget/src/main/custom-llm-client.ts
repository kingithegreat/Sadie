/**
 * Custom LLM API client supporting multiple providers (OpenAI, Anthropic, OpenRouter, Custom)
 * Includes function calling support, retry logic, and provider auto-detection
 */
import axios from 'axios';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { StringDecoder } from 'string_decoder';
import type { CustomLLMConfig, CustomModelInfo, ModelMetadata } from '../shared/types';
// Subscription-CLI model lists live in shared/ so the renderer can offer them
// without a network round-trip — see the note in that file for why that
// mattered enough to move them.
import { ANTIGRAVITY_MODELS, CLAUDE_CODE_MODELS, CODEX_MODELS } from '../shared/subscription-models';
import type { ToolDefinition } from './tools/types';
import { toOpenAITool, toAnthropicTool } from './tools/types';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | Array<{ type: string; text?: string; image_url?: { url: string }; source?: { type: string; media_type: string; data: string } }>;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

/** Loopback MCP endpoint exposing HomeBot's permission-gated tools. */
export interface AssistantBridgeRef {
  url: string;
  token: string;
  /**
   * Fully-qualified MCP names of the tools the bridge exposes, e.g.
   * `mcp__homebot__read_file`. Required because Claude Code gates MCP tools
   * behind its OWN permission prompt, and headless mode has no channel to
   * answer one — so without an explicit allow-list every call comes back
   * "requested permissions ... but you haven't granted it yet" and the bridge
   * is visible but unusable.
   */
  toolNames: string[];
  /**
   * Working directory for the CLI. Without it the spawn inherits Electron's
   * cwd — the install directory in a packaged build — so Claude Code resolves
   * project settings and any relative path against somewhere the user never
   * chose. Set to their project folder.
   */
  cwd?: string;
}

/**
 * Supplies the live bridge, set once by the main process at startup.
 *
 * A hook rather than a direct import of assistant-bridge: that module pulls in
 * the whole tool registry (and Electron with it), which would drag a heavyweight
 * import chain into every test that touches this client. Unset in tests, so the
 * claude-code provider stays chat-only there unless a bridge is passed
 * explicitly.
 */
let assistantBridgeProvider: (() => AssistantBridgeRef | null) | null = null;

export function setAssistantBridgeProvider(fn: (() => AssistantBridgeRef | null) | null): void {
  assistantBridgeProvider = fn;
  // A bridge arriving late should be able to re-announce itself if it drops.
  bridgeWarningShown = false;
}

/** Once per session: warn in-chat when the assistant has no HomeBot tools. */
let bridgeWarningShown = false;

interface StreamOptions {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  apiConfig: CustomLLMConfig;
  tools?: ToolDefinition[];
  onChunk: (text: string) => void;
  onToolCall?: (toolCall: { name: string; arguments: any; id?: string }) => void;
  onEnd: () => void;
  onError: (err: any) => void;
  signal?: AbortSignal;
  /** When present, the claude-code provider gets HomeBot's gated toolset. */
  assistantBridge?: AssistantBridgeRef;
}

// Model metadata database
const MODEL_METADATA: Record<string, Partial<ModelMetadata>> = {
  'gpt-4': { contextWindow: 8192, maxTokens: 4096, supportsTools: true, supportsVision: false, supportsStreaming: true },
  'gpt-4-turbo': { contextWindow: 128000, maxTokens: 4096, supportsTools: true, supportsVision: true, supportsStreaming: true },
  'gpt-4o': { contextWindow: 128000, maxTokens: 4096, supportsTools: true, supportsVision: true, supportsStreaming: true },
  'gpt-4o-mini': { contextWindow: 128000, maxTokens: 4096, supportsTools: true, supportsVision: true, supportsStreaming: true },
  'gpt-3.5-turbo': { contextWindow: 16385, maxTokens: 4096, supportsTools: true, supportsVision: false, supportsStreaming: true },
  // Current generation. Explicit entries are required: the partial-match
  // fallback below would not match these IDs, and the defaults set
  // supportsTools:false — which silently disables tool calling.
  'claude-opus-5': { contextWindow: 1000000, maxTokens: 64000, supportsTools: true, supportsVision: true, supportsStreaming: true },
  'claude-sonnet-5': { contextWindow: 1000000, maxTokens: 64000, supportsTools: true, supportsVision: true, supportsStreaming: true },
  'claude-haiku-4-5': { contextWindow: 200000, maxTokens: 32000, supportsTools: true, supportsVision: true, supportsStreaming: true },
  'claude-opus-4': { contextWindow: 200000, maxTokens: 16384, supportsTools: true, supportsVision: true, supportsStreaming: true },
  'claude-sonnet-4': { contextWindow: 200000, maxTokens: 16384, supportsTools: true, supportsVision: true, supportsStreaming: true },
  'claude-3-5-sonnet': { contextWindow: 200000, maxTokens: 8192, supportsTools: true, supportsVision: true, supportsStreaming: true }, // Increased from 4096
  'claude-3-5-haiku': { contextWindow: 200000, maxTokens: 8192, supportsTools: true, supportsVision: true, supportsStreaming: true }, // Increased from 4096
  'claude-3-opus': { contextWindow: 200000, maxTokens: 4096, supportsTools: true, supportsVision: true, supportsStreaming: true },
  'claude-3-sonnet': { contextWindow: 200000, maxTokens: 4096, supportsTools: true, supportsVision: true, supportsStreaming: true },
  'claude-3-haiku': { contextWindow: 200000, maxTokens: 4096, supportsTools: true, supportsVision: false, supportsStreaming: true },
};

/**
 * Anthropic model IDs are dated and get RETIRED — a retired ID returns 404,
 * so a stale list here breaks every customer who picks Claude. The previous
 * list shipped six IDs that had all passed their retirement dates.
 *
 * Prefer undated aliases (`claude-opus-5`) over dated snapshots
 * (`claude-opus-5-20260115`): aliases track the current model in that tier and
 * don't expire. Re-check this list against Anthropic's model lifecycle page
 * whenever the app is released.
 */
const ANTHROPIC_MODELS: CustomModelInfo[] = [
  { id: 'claude-opus-5', name: 'Claude Opus 5', description: 'Most capable — complex reasoning and agentic work', provider: 'anthropic', contextWindow: 1000000, costHint: '~$5/1M in · $25/1M out' },
  { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', description: 'Best balance of speed and intelligence', provider: 'anthropic', contextWindow: 1000000, costHint: '~$3/1M in · $15/1M out' },
  { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', description: 'Fastest and most affordable', provider: 'anthropic', contextWindow: 200000, costHint: '~$1/1M in · $5/1M out' },
];

/**
 * Models reachable through a local Claude Code CLI running on the user's own
 * Claude subscription. These are CLI aliases, not API model IDs — Claude Code
 * resolves each to the current model in that tier, so they don't go stale.
 * No API key is involved; usage draws on the user's subscription limits.
 */
const OPENAI_MODELS: CustomModelInfo[] = [
  { id: 'gpt-4o', name: 'GPT-4o', description: 'Most capable, multimodal', provider: 'openai', costHint: '~$5/1M in' },
  { id: 'gpt-4o-mini', name: 'GPT-4o Mini', description: 'Fast & affordable', provider: 'openai', costHint: '~$0.15/1M in' },
  // gpt-4-turbo, gpt-4 and gpt-3.5-turbo are retired/pointless next to 4o and
  // were removed from the picker. Saved settings that still name one are
  // remapped at load by model-lifecycle.ts; their MODEL_METADATA entries stay
  // as the fallback for anything that skips migration.
  { id: 'o1-preview', name: 'o1 Preview', description: 'Advanced reasoning', provider: 'openai', costHint: '~$15/1M in' },
  { id: 'o1-mini', name: 'o1 Mini', description: 'Fast reasoning', provider: 'openai', costHint: '~$3/1M in' },
];

// Groq — free tier, extremely fast inference for open-source models
const GROQ_MODELS: CustomModelInfo[] = [
  { id: 'llama-3.3-70b-versatile', name: 'Llama 3.3 70B', description: 'Best quality on Groq', provider: 'groq', contextWindow: 128000, costHint: 'Free tier' },
  { id: 'llama-3.1-8b-instant', name: 'Llama 3.1 8B Instant', description: 'Fastest inference', provider: 'groq', contextWindow: 128000, costHint: 'Free tier' },
  { id: 'gemma2-9b-it', name: 'Gemma 2 9B', description: 'Google model, strong reasoning', provider: 'groq', contextWindow: 8192, costHint: 'Free tier' },
  { id: 'mistral-saba-24b', name: 'Mistral Saba 24B', description: 'Fast Mistral, multilingual', provider: 'groq', contextWindow: 32768, costHint: 'Free tier' },
  { id: 'mixtral-8x7b-32768', name: 'Mixtral 8x7B', description: '32K context, MoE architecture', provider: 'groq', contextWindow: 32768, costHint: 'Free tier' },
  { id: 'llama-3.1-70b-versatile', name: 'Llama 3.1 70B', description: 'High quality', provider: 'groq', contextWindow: 128000, costHint: 'Free tier' },
];

// DeepSeek — small safe FALLBACK list for when /models discovery is
// unreachable. The real ids (deepseek-flash / deepseek-v4-pro) are
// discovered dynamically; these just keep the picker usable offline. No stale
// version names or pricing hints we can no longer vouch for.
const DEEPSEEK_MODELS: CustomModelInfo[] = [
  { id: 'deepseek-flash', name: 'DeepSeek Flash', description: 'Fast chat model', provider: 'deepseek' },
  { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', description: 'Stronger reasoning', provider: 'deepseek' },
];

// Google AI Studio — Gemini models with generous free tier
const GOOGLE_AI_MODELS: CustomModelInfo[] = [
  { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', description: 'Latest — thinking + tools, free tier', provider: 'google-ai-studio', contextWindow: 1048576, costHint: 'Free tier' },
  // gemini-2.0-flash was shut down on 1 June 2026; saved settings naming it are
  // remapped at load by model-lifecycle.ts.
];

// Gemini native API (generateContent endpoint)
const GOOGLE_GEMINI_NATIVE_MODELS: CustomModelInfo[] = [
  { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', description: 'Latest & best free model — thinking + tools', provider: 'google-gemini', contextWindow: 1048576, costHint: 'Free tier' },
];

// Hugging Face Inference API — free tier, huge open-source model catalog
const HUGGINGFACE_MODELS: CustomModelInfo[] = [
  { id: 'meta-llama/Llama-3.3-70B-Instruct', name: 'Llama 3.3 70B', description: 'Best open-source quality', provider: 'huggingface', contextWindow: 128000, costHint: 'Free tier' },
  { id: 'Qwen/Qwen2.5-72B-Instruct', name: 'Qwen 2.5 72B', description: 'Strong multilingual reasoning', provider: 'huggingface', contextWindow: 128000, costHint: 'Free tier' },
  { id: 'mistralai/Mistral-Small-24B-Instruct-2501', name: 'Mistral Small 24B', description: 'Fast, efficient', provider: 'huggingface', contextWindow: 32768, costHint: 'Free tier' },
  { id: 'microsoft/Phi-4', name: 'Phi-4 14B', description: 'Compact, strong reasoning', provider: 'huggingface', contextWindow: 16384, costHint: 'Free tier' },
  { id: 'google/gemma-2-27b-it', name: 'Gemma 2 27B', description: 'Google model, strong quality', provider: 'huggingface', contextWindow: 8192, costHint: 'Free tier' },
];

// Cerebras — free tier, fastest inference (up to ~2000 tok/s)
const CEREBRAS_MODELS: CustomModelInfo[] = [
  { id: 'qwen-3-235b-a22b-instruct-2507', name: 'Qwen 3 235B', description: 'Best quality on Cerebras', provider: 'cerebras', contextWindow: 128000, costHint: 'Free tier' },
  { id: 'llama3.1-8b', name: 'Llama 3.1 8B', description: 'Ultra-fast inference', provider: 'cerebras', contextWindow: 128000, costHint: 'Free tier' },
  { id: 'gpt-oss-120b', name: 'GPT-OSS 120B', description: 'Strong general-purpose model', provider: 'cerebras', contextWindow: 128000, costHint: 'Free tier' },
];

// SambaNova — free tier, fast Llama and DeepSeek models
const SAMBANOVA_MODELS: CustomModelInfo[] = [
  { id: 'Meta-Llama-3.3-70B-Instruct', name: 'Llama 3.3 70B', description: 'Best quality on SambaNova', provider: 'sambanova', contextWindow: 128000, costHint: 'Free tier' },
  { id: 'DeepSeek-R1-Distill-Llama-70B', name: 'DeepSeek R1 Distill 70B', description: 'Reasoning model', provider: 'sambanova', contextWindow: 128000, costHint: 'Free tier' },
  { id: 'Meta-Llama-3.1-8B-Instruct', name: 'Llama 3.1 8B', description: 'Fast inference', provider: 'sambanova', contextWindow: 128000, costHint: 'Free tier' },
  { id: 'Qwen2.5-72B-Instruct', name: 'Qwen 2.5 72B', description: 'Strong multilingual', provider: 'sambanova', contextWindow: 128000, costHint: 'Free tier' },
];

// Together AI — $5 free credits on signup, 200+ models
const TOGETHER_MODELS: CustomModelInfo[] = [
  { id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', name: 'Llama 3.3 70B Turbo', description: 'Best quality', provider: 'together', contextWindow: 128000, costHint: '~$0.88/1M in' },
  { id: 'meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo', name: 'Llama 3.1 8B Turbo', description: 'Fast & cheap', provider: 'together', contextWindow: 128000, costHint: '~$0.18/1M in' },
  { id: 'Qwen/Qwen2.5-72B-Instruct-Turbo', name: 'Qwen 2.5 72B Turbo', description: 'Strong multilingual', provider: 'together', contextWindow: 128000, costHint: '~$1.20/1M in' },
  { id: 'deepseek-ai/DeepSeek-R1-Distill-Llama-70B', name: 'DeepSeek R1 Distill 70B', description: 'Reasoning model', provider: 'together', contextWindow: 128000, costHint: '~$0.88/1M in' },
  { id: 'mistralai/Mixtral-8x22B-Instruct-v0.1', name: 'Mixtral 8x22B', description: '65K context, MoE', provider: 'together', contextWindow: 65536, costHint: '~$1.20/1M in' },
];

// Canonical API base URLs for each named provider
// Single definition, in shared/, because the renderer needs the same map and
// the two copies had already drifted. Re-exported here so every existing
// importer and test keeps working unchanged.
export { PROVIDER_API_URLS } from '../shared/provider-urls';
// Also imported for use within this file — a re-export does not bind the name
// in local scope.
import { PROVIDER_API_URLS } from '../shared/provider-urls';

function trimTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/** Accept either a service base or the complete OpenAI-compatible endpoint. */
function openAIEndpoint(apiUrl: string, resource: 'models' | 'chat/completions'): string {
  const base = trimTrailingSlash(apiUrl).replace(/\/(?:chat\/completions|models)$/i, '');
  return `${base}/${resource}`;
}

/** Network chunks can split both SSE lines and individual UTF-8 characters. */
function readSSELines(
  stream: NodeJS.ReadableStream,
  onData: (data: string, stop: () => void) => void,
  onEnd: () => void,
  onError: (error: Error) => void,
): void {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let dataLines: string[] = [];
  let stopped = false;
  const stop = (destroy = true) => {
    if (stopped) return;
    stopped = true;
    stream.removeListener('data', data);
    stream.removeListener('end', end);
    stream.removeListener('close', close);
    // Explicit terminal frames finish the turn even if the provider leaves
    // the HTTP connection open. Release the actual response socket as well.
    const readable = stream as import('stream').Readable;
    if (destroy && typeof readable.destroy === 'function') readable.destroy();
  };
  const dispatch = () => {
    if (!dataLines.length) return;
    const data = dataLines.join('\n');
    dataLines = [];
    // Compatible services may send an empty data event as a keepalive.
    // It carries no JSON payload and must not terminate a healthy reply.
    if (!data.trim()) return;
    onData(data, stop);
  };
  const line = (value: string) => {
    if (!value) { dispatch(); return; }
    // SSE permits both `data: value` and `data:value`.
    if (value.startsWith('data:')) dataLines.push(value.slice(5).replace(/^ /, ''));
  };
  const append = (text: string) => {
    buffer += text;
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const value of lines) { if (stopped) break; line(value.replace(/\r$/, '')); }
  };
  const data = (chunk: Buffer | string) => { if (!stopped) append(typeof chunk === 'string' ? chunk : decoder.write(chunk)); };
  const end = () => {
    if (stopped) return;
    append(decoder.end());
    if (buffer) line(buffer.replace(/\r$/, ''));
    dispatch();
    stop(false);
    onEnd();
  };
  const close = () => {
    if (stopped) return;
    stop(false);
    onError(new Error('The model connection closed before the response was complete.'));
  };
  stream.on('data', data);
  stream.on('end', end);
  stream.on('close', close);
}

function normalizeModelsPayload(payload: any): any[] {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.data)) return payload.data;
  if (Array.isArray(payload.models)) return payload.models;
  if (payload.data && Array.isArray(payload.data.data)) return payload.data.data;
  if (typeof payload === 'object') return Object.values(payload);
  return [];
}

/**
 * Auto-detect provider from model name
 */
function detectProvider(modelName: string): CustomLLMConfig['provider'] {
  const lower = modelName.toLowerCase();
  if (lower.includes('gpt') || lower.startsWith('o1')) return 'openai';
  if (lower.includes('claude')) return 'anthropic';
  if (lower.includes('deepseek')) return 'deepseek';
  if (lower.includes('gemini')) return 'google-ai-studio';
  return 'custom';
}

/**
 * Get model metadata with defaults
 */
export function getModelMetadata(modelName: string): ModelMetadata {
  const defaults: ModelMetadata = {
    contextWindow: 8192,
    maxTokens: 4096,
    supportsTools: false,
    supportsVision: false,
    supportsStreaming: true
  };

  // Check exact match
  if (MODEL_METADATA[modelName]) {
    return { ...defaults, ...MODEL_METADATA[modelName] };
  }

  // Check partial match — sort keys longest-first so "gpt-4o-mini" matches
  // before "gpt-4o" which matches before "gpt-4"
  const sortedKeys = Object.keys(MODEL_METADATA).sort((a, b) => b.length - a.length);
  for (const key of sortedKeys) {
    if (modelName.includes(key)) {
      return { ...defaults, ...MODEL_METADATA[key] };
    }
  }

  // Heuristic: most cloud models on free-tier providers have large contexts
  const lower = modelName.toLowerCase();
  if (lower.includes('llama') || lower.includes('qwen') || lower.includes('mixtral') ||
      lower.includes('gemma') || lower.includes('deepseek') || lower.includes('mistral') ||
      lower.includes('phi')) {
    return { ...defaults, contextWindow: 128000, maxTokens: 4096, supportsStreaming: true };
  }

  return defaults;
}

/**
 * Retry with exponential backoff
 */
async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3,
  baseDelay: number = 1000,
  signal?: AbortSignal,
): Promise<T> {
  let lastError: any;
  
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    signal?.throwIfAborted();
    try {
      return await fn();
    } catch (error: any) {
      lastError = error;
      if (signal?.aborted || axios.isCancel(error)) throw error;
      
      // Don't retry on certain errors
      if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        // Don't retry 4xx errors except 429 (rate limit)
        if (status && status >= 400 && status < 500 && status !== 429) {
          throw error;
        }
      }
      
      // Don't retry on last attempt
      if (attempt === maxRetries) {
        throw error;
      }
      
      // Exponential backoff with jitter
      const delay = baseDelay * Math.pow(2, attempt) + Math.random() * 1000;
      console.log(`[Custom LLM] Retry attempt ${attempt + 1}/${maxRetries} after ${delay}ms`);
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(signal?.reason || new Error('Cancelled')); };
        const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, delay);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
      });
    }
  }
  
  throw lastError;
}

/**
 * Stream from OpenAI-compatible API with function calling support
 */
/**
 * Creates a stateful filter that strips reasoning blocks from streamed text.
 * Supports: <think>, <thinking>, <THINK>, <THINKING> (case-insensitive).
 * Handles tags split across arbitrary SSE chunks.
 * Call `flush()` at stream end to recover any buffered partial-tag content.
 */
export function createThinkTagStripper(): ((text: string) => string) & { flush: () => string } {
  let insideThink = false;
  let buf = ''; // accumulates characters that might be part of a tag

  // Opening tags we recognise (lowercase for comparison)
  const OPEN_TAGS = ['<think>', '<thinking>'];
  // Matching close tags (same index)
  const CLOSE_TAGS = ['</think>', '</thinking>'];
  let activeCloseTag = ''; // set when we enter a think block

  function couldBeOpenTag(s: string): boolean {
    const lower = s.toLowerCase();
    return OPEN_TAGS.some(tag => tag.startsWith(lower));
  }
  function matchesOpenTag(s: string): number {
    const lower = s.toLowerCase();
    return OPEN_TAGS.findIndex(tag => tag === lower);
  }
  function couldBeCloseTag(s: string): boolean {
    const lower = s.toLowerCase();
    return activeCloseTag.startsWith(lower);
  }
  function matchesCloseTag(s: string): boolean {
    return s.toLowerCase() === activeCloseTag;
  }

  function strip(text: string): string {
    let output = '';
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (buf.length > 0) {
        buf += ch;
        if (!insideThink) {
          if (couldBeOpenTag(buf)) {
            const idx = matchesOpenTag(buf);
            if (idx >= 0) { insideThink = true; activeCloseTag = CLOSE_TAGS[idx]; buf = ''; }
          } else {
            // Not a think tag — flush buffer as regular text
            output += buf;
            buf = '';
          }
        } else {
          if (couldBeCloseTag(buf)) {
            if (matchesCloseTag(buf)) { insideThink = false; activeCloseTag = ''; buf = ''; }
          } else {
            buf = ''; // discard (inside think block)
          }
        }
      } else if (ch === '<') {
        buf = '<';
      } else if (!insideThink) {
        output += ch;
      }
    }
    return output;
  }

  /** Call at stream end to flush any buffered partial-tag content. */
  strip.flush = function flush(): string {
    if (!buf) return '';
    // If we're outside a think block, the pending text is real content
    const out = insideThink ? '' : buf;
    buf = '';
    return out;
  };

  return strip;
}

async function streamOpenAI(options: StreamOptions): Promise<void> {
  const { apiConfig, messages, model, temperature = 0.5, maxTokens = 2000, tools, onChunk, onToolCall, onEnd, onError, signal } = options;
  
  // Convert tools to OpenAI format
  const openaiTools = tools?.map(tool => toOpenAITool(tool));
  
  try {
    const response = await retryWithBackoff(() => axios.post(
      openAIEndpoint(apiConfig.apiUrl, 'chat/completions'),
      {
        model: model || apiConfig.model,
        messages,
        temperature,
        ...(apiConfig.provider !== 'google-ai-studio' ? { max_tokens: maxTokens } : {}),
        stream: true,
        ...(openaiTools && openaiTools.length > 0 ? { tools: openaiTools, tool_choice: 'auto' } : {})
      },
      {
        headers: {
          'Content-Type': 'application/json',
          ...(apiConfig.apiKey?.trim() ? { 'Authorization': `Bearer ${apiConfig.apiKey.trim()}` } : {}),
          ...(apiConfig.provider === 'openrouter' ? {
            'HTTP-Referer': 'https://homebot-app.local',
            'X-Title': 'HomeBot Desktop Assistant'
          } : {}),
          // Google AI Studio requires the API key both as Bearer and as a query param
          // when using its OpenAI-compatible endpoint; Bearer alone is sufficient.
          // No extra headers needed for groq/deepseek — standard Bearer auth.
        },
        responseType: 'stream',
        timeout: 0,
        signal
      }
    ), 3, 1000, signal); // 3 retries, 1 second base delay

    const stream = response.data as NodeJS.ReadableStream;
    const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();
    let ended = false;

    // Strip <think>/<thinking> reasoning blocks (DeepSeek R1, Qwen, etc.)
    const stripThinkTags = createThinkTagStripper();

    const fail = (error: any) => {
      if (ended) return;
      ended = true;
      onError(error);
    };

    const safeEnd = () => {
      if (!ended) {
        // Providers may end the body without a [DONE] frame. Emit tools only
        // once the complete response has arrived, keeping parallel indices apart.
        for (const [, call] of [...toolCalls.entries()].sort(([a], [b]) => a - b)) {
          try {
            const args = JSON.parse(call.arguments || '{}');
            if (!call.name) throw new Error('The model returned a tool call without a name.');
            onToolCall?.({ id: call.id, name: call.name, arguments: args });
          } catch (error) { fail(error); return; }
        }
        ended = true;
        // Flush any partial tag content buffered by the think-tag stripper
        const remainder = stripThinkTags.flush();
        if (remainder) onChunk(remainder);
        onEnd();
      }
    };

    const processResponse = (parsed: any) => {
      if (ended || signal?.aborted) return;
      if (parsed.error) { fail(new Error(parsed.error.message || 'The model could not complete this reply.')); return; }
      const choice = parsed.choices?.[0];
      const delta = choice?.delta || choice?.message;
      if (typeof delta?.content === 'string') {
        const cleaned = stripThinkTags(delta.content);
        if (cleaned) onChunk(cleaned);
      }
      for (const [position, call] of (delta?.tool_calls || []).entries()) {
        const index = call.index ?? position;
        const current = toolCalls.get(index) || { id: '', name: '', arguments: '' };
        if (call.id) current.id = call.id;
        if (call.function?.name) current.name += call.function.name;
        if (call.function?.arguments) current.arguments += call.function.arguments;
        toolCalls.set(index, current);
      }
      if (choice?.finish_reason === 'length') {
        onChunk('\n\n_[Reply reached the model’s output limit. Ask to continue.]_');
      }
    };
    if (/application\/json/i.test(String(response.headers?.['content-type'] || ''))) {
      const decoder = new StringDecoder('utf8');
      let body = '';
      stream.on('data', (chunk: Buffer) => { body += decoder.write(chunk); });
      stream.on('end', () => {
        try { processResponse(JSON.parse(body + decoder.end())); safeEnd(); } catch (error) { fail(error); }
      });
      stream.on('close', () => { if (!ended) fail(new Error('The model connection closed before the response was complete.')); });
    } else {
      readSSELines(stream, (data, stop) => {
        if (ended || signal?.aborted) return;
        if (data === '[DONE]') { safeEnd(); stop(); return; }
        try { processResponse(JSON.parse(data)); } catch (error) { fail(error); }
      }, safeEnd, fail);
    }
    stream.on('error', fail);
  } catch (err: any) {
    onError(err);
  }
}

/**
 * Convert a messages array from OpenAI format to Anthropic format.
 * - System messages are separated out.
 * - tool (tool_result) messages are grouped into user content arrays.
 * - assistant messages with tool_calls are converted to tool_use content arrays.
 */
/**
 * A second cache breakpoint, on the conversation itself.
 *
 * The first one sits at the end of the system block and covers tools + system
 * — the static prefix. Everything after it was re-read at full price on every
 * turn, and in an agentic loop that is the part that grows: each round adds an
 * assistant tool_use and a tool_result, so by round five the uncached portion
 * dwarfs the schemas the first breakpoint saves.
 *
 * The marker goes on the SECOND-TO-LAST message. That makes the cached prefix
 * "everything except the turn we are adding", which is exactly the part that
 * will repeat next time; the newest message stays uncached because it has
 * never been seen before. Next turn the marker moves forward and the older
 * prefix is still a prefix, so it still hits.
 *
 * Anthropic allows four breakpoints. This brings the total to two.
 */
export function withConversationCacheBreakpoint(msgs: any[], cacheControl: any): any[] {
  // Below three messages there is no repeating prefix worth marking, and the
  // minimum cacheable length would ignore it anyway.
  if (!Array.isArray(msgs) || msgs.length < 3) return msgs;

  const index = msgs.length - 2;
  const target = msgs[index];
  if (!target) return msgs;

  const blocks = Array.isArray(target.content)
    ? target.content.map((b: any) => (typeof b === 'string' ? { type: 'text', text: b } : { ...b }))
    : [{ type: 'text', text: String(target.content ?? '') }];

  const last = blocks[blocks.length - 1];
  // An empty text block is rejected outright, so a message with no content is
  // left exactly as it was rather than marked.
  if (!last || (last.type === 'text' && !String(last.text || '').trim())) return msgs;

  blocks[blocks.length - 1] = { ...last, cache_control: cacheControl };
  const copy = msgs.slice();
  copy[index] = { ...target, content: blocks };
  return copy;
}

function toAnthropicMessages(messages: ChatMessage[]): { system: string; messages: any[] } {
  const rawSystem = messages.find(m => m.role === 'system')?.content || '';
  const system = typeof rawSystem === 'string' ? rawSystem : rawSystem.map(b => b.text || '').join('\n');
  const result: any[] = [];

  for (const msg of messages) {
    if (msg.role === 'system') continue;

    if (msg.role === 'tool') {
      // Anthropic tool results go as user messages with content array.
      // Merge consecutive tool results into one user message.
      const last = result[result.length - 1];
      const resultBlock = {
        type: 'tool_result',
        tool_use_id: msg.tool_call_id || '',
        content: msg.content
      };
      if (last && last.role === 'user' && Array.isArray(last.content)) {
        last.content.push(resultBlock);
      } else {
        result.push({ role: 'user', content: [resultBlock] });
      }
      continue;
    }

    if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
      // Convert OpenAI tool_calls to Anthropic tool_use content blocks.
      const content: any[] = [];
      if (msg.content) content.push({ type: 'text', text: msg.content });
      for (const tc of msg.tool_calls) {
        let input: Record<string, any> = {};
        try { input = JSON.parse(tc.function.arguments || '{}'); } catch { /* ignore */ }
        content.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.function.name,
          input
        });
      }
      result.push({ role: 'assistant', content });
      continue;
    }

    if (msg.role === 'user' && Array.isArray(msg.content)) {
      const anthropicContent = msg.content.map(block => {
        if (block.type === 'image_url' && block.image_url?.url) {
          const match = block.image_url.url.match(/^data:([^;]+);base64,(.+)$/);
          if (match) {
            return { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } };
          }
        }
        if (block.type === 'text') return { type: 'text', text: block.text || '' };
        return block;
      });
      result.push({ role: 'user', content: anthropicContent });
    } else {
      result.push({ role: msg.role === 'assistant' ? 'assistant' : 'user', content: msg.content });
    }
  }

  return { system, messages: result };
}

/**
 * Stream from Anthropic API with tool calling support.
 */
/**
 * Whether a Claude model still accepts `temperature` / `top_p` / `top_k`.
 *
 * Sampling parameters were REMOVED on Opus 4.7 and later and on Sonnet 5:
 * sending one returns a 400, it is not ignored. Steer these models by
 * prompting instead. Older models (Opus 4.6, Sonnet 4.6, Haiku 4.5, Claude 3.x)
 * still accept them, and unknown/custom IDs default to accepting so a
 * self-hosted Anthropic-compatible endpoint keeps working.
 */
export function acceptsSamplingParams(model: string): boolean {
  const m = (model || '').toLowerCase();
  if (/claude-(opus|sonnet|fable|mythos)-5/.test(m)) return false;
  if (/claude-opus-4-[78]/.test(m)) return false;
  return true;
}

/**
 * Usage from the most recent Anthropic call, for Diagnostics.
 *
 * `cacheRead > 0` is the only proof that prompt caching is actually working —
 * a cache_control marker that silently never hits looks identical to no
 * caching at all from the outside.
 */
export type AnthropicUsage = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreation: number;
  cacheRead: number;
  stopReason: string | null;
};
let lastAnthropicUsage: AnthropicUsage | null = null;
export function getLastAnthropicUsage(): AnthropicUsage | null { return lastAnthropicUsage; }

async function streamAnthropic(options: StreamOptions): Promise<void> {
  const { apiConfig, messages, model, temperature = 0.7, maxTokens: requestedMaxTokens,
          tools, onChunk, onToolCall, onEnd, onError, signal } = options;

  const { system, messages: anthropicMessages } = toAnthropicMessages(messages);
  const anthropicTools = tools && tools.length > 0 ? tools.map(toAnthropicTool) : undefined;

  // Undated alias as the fallback — a dated snapshot here eventually retires
  // and starts 404-ing for every user who never picked a model explicitly.
  //
  // The guard is not paranoia: the dispatcher fills an empty model with
  // 'gpt-3.5-turbo', so an Anthropic config that never had a model picked
  // arrived here with an OpenAI ID and sent it straight to Anthropic, which
  // rejects it. That also made the fallback on this line unreachable — it could
  // never fire, because the string it checks for emptiness was already filled
  // in with the wrong provider's default.
  const requestedModel = model || apiConfig.model || '';
  const resolvedModel = /claude/i.test(requestedModel) ? requestedModel : 'claude-sonnet-5';

  // The old default was a flat 2000 — so a long code answer on Sonnet 5 was cut
  // off at 2000 tokens and handed back looking finished, even though the model
  // supports 64000. Take the ceiling from the metadata table we already keep,
  // and treat an explicit caller value as a request that still cannot exceed
  // what the model actually allows. Safe to be generous: this path streams, so
  // a large ceiling costs nothing until it is used and never trips the
  // non-streaming HTTP timeout.
  const modelCeiling = getModelMetadata(resolvedModel).maxTokens;
  const maxTokens = Math.max(1, Math.min(requestedMaxTokens ?? modelCeiling, modelCeiling));

  // Prompt caching. Blocks render tools → system → messages, so ONE breakpoint
  // at the end of the system block covers the tool schemas as well — that is
  // the expensive part, since HomeBot ships dozens of them on every turn.
  // Cache reads cost about a tenth of normal input.
  //
  // Below a model's minimum cacheable prefix (512–4096 tokens depending on the
  // model) the marker is ignored rather than rejected, so it is always safe to
  // send. Verify with cacheRead in the usage above rather than assuming.
  const CACHE: any = { type: 'ephemeral' };
  const systemBlocks = system
    ? [{ type: 'text', text: system, cache_control: CACHE }]
    : undefined;
  // With no system prompt there is no block to mark, so fall back to the last
  // tool — otherwise the schemas would go uncached on every request.
  const cachedTools = anthropicTools && anthropicTools.length > 0
    ? (systemBlocks
        ? anthropicTools
        : anthropicTools.map((t, i) =>
            i === anthropicTools.length - 1 ? { ...t, cache_control: CACHE } : t))
    : undefined;

  try {
    const response = await axios.post(
      `${trimTrailingSlash(apiConfig.apiUrl).replace(/\/messages$/i, '')}/messages`,
      {
        model: resolvedModel,
        max_tokens: maxTokens,
        // Omitted entirely on models that reject sampling parameters (400).
        ...(acceptsSamplingParams(resolvedModel) ? { temperature } : {}),
        ...(systemBlocks ? { system: systemBlocks } : {}),
        messages: withConversationCacheBreakpoint(anthropicMessages, CACHE),
        stream: true,
        ...(cachedTools ? { tools: cachedTools } : {})
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiConfig.apiKey,
          'anthropic-version': '2023-06-01'
        },
        responseType: 'stream',
        timeout: 0,
        signal
      }
    );

    const stream = response.data as NodeJS.ReadableStream;
    let ended = false;
    const fail = (err: any) => { if (!ended) { ended = true; onError(err); } };

    // Track in-progress tool_use blocks by index
    type ToolUseBlock = { id: string; name: string; jsonBuf: string };
    const toolBlocks = new Map<number, ToolUseBlock>();
    const safeEnd = () => {
      if (ended) return;
      if (toolBlocks.size) { fail(new Error('The model connection ended before its tool request was complete.')); return; }
      ended = true;
      onEnd();
    };

    readSSELines(stream, (data, stop) => {
      if (ended || signal?.aborted) return;
      try {
          let parsed: any;
          try { parsed = JSON.parse(data); } catch (error) { fail(error); return; }

          switch (parsed.type) {
            case 'message_start': {
              // Input-side usage, including the cache counters. This is the
              // only place they appear.
              const u = parsed.message?.usage || {};
              lastAnthropicUsage = {
                model: resolvedModel,
                inputTokens: u.input_tokens || 0,
                outputTokens: 0,
                cacheCreation: u.cache_creation_input_tokens || 0,
                cacheRead: u.cache_read_input_tokens || 0,
                stopReason: null,
              };
              break;
            }
            case 'content_block_start': {
              const cb = parsed.content_block;
              if (cb?.type === 'tool_use') {
                toolBlocks.set(parsed.index, { id: cb.id, name: cb.name, jsonBuf: '' });
              }
              break;
            }
            case 'message_delta': {
              // Output tokens and the stop reason arrive here, and nowhere else.
              if (lastAnthropicUsage) {
                lastAnthropicUsage.outputTokens = parsed.usage?.output_tokens || 0;
                lastAnthropicUsage.stopReason = parsed.delta?.stop_reason ?? null;
                const u = lastAnthropicUsage;
                console.log(
                  `[Custom LLM] Anthropic ${u.model}: in=${u.inputTokens} out=${u.outputTokens} ` +
                  `cacheWrite=${u.cacheCreation} cacheRead=${u.cacheRead} stop=${u.stopReason}`
                );
              }
              // A reply cut off at the token ceiling used to end mid-sentence
              // and look finished. Say so instead of handing back a truncated
              // answer as though it were complete.
              if (parsed.delta?.stop_reason === 'max_tokens') {
                onChunk(`\n\n_[Reply cut off at the ${maxTokens.toLocaleString()}-token limit for ${resolvedModel}.]_`);
              }
              break;
            }
            case 'content_block_delta': {
              const delta = parsed.delta;
              if (delta?.type === 'text_delta' && delta.text) {
                onChunk(delta.text);
              } else if (delta?.type === 'input_json_delta' && delta.partial_json) {
                const block = toolBlocks.get(parsed.index);
                if (block) block.jsonBuf += delta.partial_json;
              }
              break;
            }
            case 'content_block_stop': {
              const block = toolBlocks.get(parsed.index);
              if (block && onToolCall) {
                let input: Record<string, any> = {};
                try { input = JSON.parse(block.jsonBuf || '{}'); } catch (error) {
                  fail(error);
                  return;
                }
                onToolCall({ id: block.id, name: block.name, arguments: input });
                toolBlocks.delete(parsed.index);
              }
              break;
            }
            case 'error': {
              // Anthropic reports mid-stream failures — overloaded_error, a
              // rate limit hit after the headers were already sent — as an SSE
              // frame, not an HTTP status. With no case here they fell through
              // to stream 'end', so the turn stopped early and the truncated
              // answer looked like a clean short one. Surface it as the error
              // it is. (Caught by HomeBot reviewing this file, not by me.)
              const e = parsed.error || {};
              const msg = e.message || e.type || 'Anthropic stream error';
              console.error('[Custom LLM] Anthropic mid-stream error:', msg);
              if (lastAnthropicUsage) lastAnthropicUsage.stopReason = `error:${e.type || 'unknown'}`;
              fail(new Error(msg));
              break;
            }
            case 'message_stop':
              safeEnd();
              stop();
              break;
          }
      } catch (e) {
        console.error('[Custom LLM] Error processing Anthropic chunk:', e);
      }
    }, safeEnd, fail);

    stream.on('error', fail);
  } catch (err: any) {
    onError(err);
  }
}

/**
 * Claude Code's own tools, denied so the CLI acts as a plain text generator.
 * HomeBot runs its own agentic loop and permission gate; letting Claude Code
 * touch the filesystem or shell would bypass both. Denying them also strips
 * their schemas from the prompt, which is most of the token saving below.
 */
const CLAUDE_CODE_DENIED_TOOLS = [
  'Task', 'Artifact', 'Bash', 'CronCreate', 'CronDelete', 'CronList', 'DesignSync',
  'Edit', 'EnterWorktree', 'ExitWorktree', 'Glob', 'Grep', 'Monitor', 'NotebookEdit',
  'PowerShell', 'PushNotification', 'Read', 'RemoteTrigger', 'ReportFindings',
  'ScheduleWakeup', 'SendMessage', 'Skill', 'TaskOutput', 'TaskStop', 'TodoWrite',
  'ToolSearch', 'WebFetch', 'WebSearch', 'Workflow', 'Write',
].join(' ');

/** Flatten a conversation into a single prompt. Each CLI invocation is stateless. */
function toClaudeCodeTranscript(messages: ChatMessage[]): { system: string; prompt: string } {
  const systemParts: string[] = [];
  const turns: string[] = [];

  for (const msg of messages) {
    const text = typeof msg.content === 'string'
      ? msg.content
      : msg.content.map(p => (p.type === 'text' ? (p.text || '') : '')).filter(Boolean).join('\n');

    if (msg.role === 'system') {
      if (text.trim()) systemParts.push(text);
      continue;
    }

    if (msg.role === 'tool') {
      if (text.trim()) turns.push(`Tool Result: ${text}`);
      continue;
    }

    if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
      const callSummary = msg.tool_calls
        .map(tc => `${tc.function.name}(${tc.function.arguments})`)
        .join(', ');
      const body = text.trim() ? `${text.trim()}\n[Called HomeBot tools: ${callSummary}]` : `[Called HomeBot tools: ${callSummary}]`;
      turns.push(`Assistant: ${body}`);
      continue;
    }

    if (!text.trim()) continue;
    turns.push(`${msg.role === 'assistant' ? 'Assistant' : 'User'}: ${text}`);
  }

  // Only the final user turn is unprefixed — a bare prompt reads more naturally
  // to the model than a transcript when there is no prior history.
  const prompt = turns.length === 1 && turns[0].startsWith('User: ')
    ? turns[0].slice(6)
    : turns.join('\n\n');

  return { system: systemParts.join('\n\n'), prompt };
}

/**
 * Stream from a local Claude Code CLI authenticated with the user's own Claude
 * subscription (Pro/Max) — no API key, no per-token billing.
 *
 * Trade-offs, verified by measurement rather than assumed:
 *  - Passing --system-prompt (replacing Claude Code's coding persona), denying
 *    its tools, and clearing MCP servers cuts per-call context from ~32.8k
 *    tokens to ~780. Without those flags this is unusably expensive against
 *    subscription rate limits.
 *  - Claude Code's OWN tools stay denied. Measured, not assumed: in -p mode it
 *    executes them with `permission_denials: 0` — a non-interactive session has
 *    no approval step, so allowing them would mean an assistant that touches
 *    the machine unprompted. When an assistantBridge is supplied it instead
 *    receives HomeBot's tools over loopback MCP, so every call runs through
 *    assertPermission + the confirmation modal + the destructive blocklist.
 *    Without a bridge this stays chat-only.
 *  - `--bare` would trim more, but it explicitly disables OAuth and forces an
 *    API key, defeating the entire point of this provider. Do not add it.
 */
async function streamClaudeCode(options: StreamOptions): Promise<void> {
  const { apiConfig, messages, model, onChunk, onEnd, onError, signal } = options;

  const { system, prompt } = toClaudeCodeTranscript(messages);

  if (!prompt.trim()) {
    onError(new Error('Nothing to send to Claude Code.'));
    return;
  }

  // apiUrl doubles as an optional override for the CLI location; most users
  // leave it blank and we resolve `claude` from PATH.
  const configuredPath = apiConfig.apiUrl?.trim();
  const bin = configuredPath || (process.platform === 'win32' ? 'claude.exe' : 'claude');

  // Claude Code's native tools are ALWAYS denied. With a bridge, HomeBot's own
  // gated tools are offered in their place over loopback MCP.
  const bridge = options.assistantBridge ?? assistantBridgeProvider?.() ?? undefined;
  const mcpServers = bridge
    ? { homebot: { type: 'http', url: bridge.url, headers: { Authorization: `Bearer ${bridge.token}` } } }
    : {};

  // No bridge means `--mcp-config {"mcpServers":{}}` — a VALID config that
  // registers nothing. The assistant then arrives with a system prompt
  // describing read_file, grep_code and run_terminal_command, and none of them
  // callable. Observed live: it listed four unrelated tools and reported "no
  // permission errors", which looks like success from every angle.
  //
  // Silence is the bug. Say it in the chat, once per session, the same way a
  // cloud misconfiguration is surfaced — a crippled assistant the user cannot
  // see is worse than one that admits it.
  // Only when a bridge was EXPECTED. The main process registers a provider
  // either way — returning null on failure — so "provider set but returns
  // null" means it genuinely failed, while "no provider at all" is a caller
  // that never wanted one (tests, or a non-Electron host) and stays quiet.
  const bridgeExpected = !!assistantBridgeProvider;
  if (!bridge && bridgeExpected && !bridgeWarningShown) {
    bridgeWarningShown = true;
    onChunk(
      '⚠️ HomeBot\'s tools are not connected to this assistant, so it can only talk — '
      + 'it cannot read files, search code, or run commands. The assistant bridge did not '
      + 'start; check Diagnostics for the reason.\n\n',
    );
  }

  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--include-partial-messages',
    '--verbose',
    '--model', model || 'sonnet',
    '--disallowed-tools', CLAUDE_CODE_DENIED_TOOLS,
    '--mcp-config', JSON.stringify({ mcpServers }),
    // Without this, Claude Code MERGES the user's own global MCP config into
    // the session. Observed live: the assistant listed Gmail, Notion, Asana and
    // Calendar among its tools — the user's personal claude.ai connectors,
    // reachable with no involvement from HomeBot's permission gate. HomeBot's
    // assistant must see HomeBot's gated tools and nothing else; inheriting a
    // path to someone's email is not a feature we get to ship by accident.
    //
    // It also makes the bridge's state unambiguous: with strict mode on, the
    // absence of mcp__homebot__* tools means the bridge did not attach, rather
    // than being lost in a merged list.
    '--strict-mcp-config',
  ];
  // Pre-approve exactly the bridge's tools. Claude Code asks permission for
  // MCP tools, and in headless mode there is nobody to ask — measured: -p runs
  // report permission_denials: 0 because no approval channel exists at all. So
  // every bridged call failed with "requested permissions ... but you haven't
  // granted it yet", which is what a live test showed.
  //
  // Enumerated rather than a wildcard: this grants VISIBILITY to 18 named
  // tools, not blanket MCP access. Authority still rests with HomeBot's own
  // permission gate, which runs per call and raises the confirmation modal for
  // anything destructive — so a pre-approval here cannot bypass it.
  if (bridge?.toolNames?.length) {
    args.push('--allowed-tools', ...bridge.toolNames);
  }

  if (system.trim()) args.push('--system-prompt', system);

  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(bin, args, { windowsHide: true, cwd: bridge?.cwd || undefined });
  } catch (err: any) {
    onError(new Error(`Could not start Claude Code (${bin}): ${err?.message || err}`));
    return;
  }

  let ended = false;
  const safeEnd = () => { if (!ended) { ended = true; onEnd(); } };
  const safeError = (err: any) => { if (!ended) { ended = true; onError(err); } };

  const onAbort = () => { try { child.kill(); } catch { /* already gone */ } };
  signal?.addEventListener('abort', onAbort, { once: true });
  const cleanup = () => signal?.removeEventListener('abort', onAbort);

  let stdoutBuf = '';
  let stderrBuf = '';
  let sawText = false;

  child.stdout?.on('data', (chunk: Buffer) => {
    stdoutBuf += chunk.toString('utf8');

    // NDJSON: complete lines only; keep any trailing partial for the next chunk.
    const lines = stdoutBuf.split('\n');
    stdoutBuf = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let evt: any;
      try { evt = JSON.parse(trimmed); } catch { continue; }

      if (evt.type === 'stream_event') {
        const inner = evt.event;
        // text_delta only — thinking_delta is internal reasoning and must not
        // be surfaced as assistant output.
        if (inner?.type === 'content_block_delta' && inner.delta?.type === 'text_delta') {
          const text = inner.delta.text;
          if (text) { sawText = true; onChunk(text); }
        }
        continue;
      }

      if (evt.type === 'result') {
        if (evt.is_error) {
          safeError(new Error(evt.result || evt.api_error_status || 'Claude Code reported an error.'));
        } else {
          // Fallback for a non-streaming result (no partial deltas arrived).
          if (!sawText && typeof evt.result === 'string' && evt.result) onChunk(evt.result);
          safeEnd();
        }
      }
    }
  });

  child.stderr?.on('data', (chunk: Buffer) => { stderrBuf += chunk.toString('utf8'); });

  child.on('error', (err: any) => {
    cleanup();
    if (err?.code === 'ENOENT') {
      safeError(new Error(
        'Claude Code was not found. Install it and sign in with your Claude subscription, ' +
        'or set the CLI path in Settings.'
      ));
    } else {
      safeError(err);
    }
  });

  child.on('close', (code: number | null) => {
    cleanup();
    if (ended) return;
    if (code === 0) { safeEnd(); return; }
    if (signal?.aborted) { safeEnd(); return; }
    const detail = stderrBuf.trim().split('\n').slice(-3).join(' ').slice(0, 400);
    safeError(new Error(`Claude Code exited with code ${code}${detail ? `: ${detail}` : ''}`));
  });

  try {
    child.stdin?.write(prompt);
    child.stdin?.end();
  } catch (err: any) {
    safeError(new Error(`Could not send the prompt to Claude Code: ${err?.message || err}`));
  }
}

/**
 * Stream from OpenAI's Codex CLI, signed in with a ChatGPT account so usage
 * draws on the user's plan instead of a metered API key. Sibling of
 * streamClaudeCode above.
 *
 * Two deliberate differences from the Claude path:
 *
 *  - No tool bridge. Codex has a known bug where `--json` output goes
 *    malformed once MCP servers are active (openai/codex#15451), and a
 *    corrupted stream is worse than no tools. Codex is chat-only until that
 *    is fixed; Claude keeps HomeBot's gated tools.
 *  - Text arrives per ITEM, not per token: the `--json` stream emits
 *    `item.completed` events carrying a finished `agent_message`. So replies
 *    land in one or two chunks rather than typing out. That is the CLI's
 *    granularity, not a bug here.
 */
async function streamCodex(options: StreamOptions): Promise<void> {
  const { apiConfig, messages, onChunk, onEnd, onError, signal } = options;

  // Codex has no --system-prompt flag, so the system text is folded into the
  // prompt body. toClaudeCodeTranscript already does exactly that shaping.
  const { system, prompt } = toClaudeCodeTranscript(messages);
  if (!prompt.trim()) {
    onError(new Error('Nothing to send to Codex.'));
    return;
  }
  const fullPrompt = system.trim() ? `${system.trim()}\n\n---\n\n${prompt}` : prompt;

  // apiUrl doubles as an optional override for the CLI location.
  const configuredPath = apiConfig.apiUrl?.trim();
  const bin = configuredPath || (process.platform === 'win32' ? 'codex.cmd' : 'codex');

  const args = [
    'exec',
    '--json',
    // HomeBot chats are not necessarily inside a git repo; without this Codex
    // refuses to run at all.
    '--skip-git-repo-check',
    // Don't leave session files behind for what is a chat turn.
    '--ephemeral',
    // Codex with a ChatGPT account does not accept -m/--model; any explicit
    // model id returns 400. Omit it entirely and let the CLI pick the entitled model.
  ];
  // Sandbox is left at the CLI default (read-only). HomeBot's own permission
  // gate is the authority on side effects; a chat provider must not be able to
  // write files on its own.
  //
  // '-' makes Codex read the PROMPT from stdin. That is the security-critical
  // choice: on Windows the CLI installs as codex.cmd, and modern Node refuses
  // to spawn .cmd without shell:true (spawn EINVAL — CVE-2024-27980). With a
  // shell, anything in argv is concatenated unescaped, so a prompt containing
  // & or | would execute commands. Sending the prompt over stdin keeps every
  // untrusted byte off the command line; only our own literal flags remain.
  args.push('-');

  const needsShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);

  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(bin, args, { windowsHide: true, shell: needsShell });
  } catch (err: any) {
    onError(new Error(`Could not start Codex (${bin}): ${err?.message || err}`));
    return;
  }

  // Write the prompt, then CLOSE stdin. Codex waits on stdin ("Reading
  // additional input from stdin...") and never finishes the turn while the
  // pipe is open — invisible from a terminal, where the shell had already
  // closed it for us.
  try {
    child.stdin?.write(fullPrompt);
    child.stdin?.end();
  } catch (err: any) {
    onError(new Error(`Could not send the prompt to Codex: ${err?.message || err}`));
    return;
  }

  let ended = false;
  const safeEnd = () => { if (!ended) { ended = true; onEnd(); } };
  const safeError = (err: any) => { if (!ended) { ended = true; onError(err); } };

  const onAbort = () => { try { child.kill(); } catch { /* already gone */ } };
  signal?.addEventListener('abort', onAbort, { once: true });
  const cleanup = () => signal?.removeEventListener('abort', onAbort);

  let stdoutBuf = '';
  let stderrBuf = '';
  let sawText = false;

  child.stdout?.on('data', (chunk: Buffer) => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split('\n');
    stdoutBuf = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let evt: any;
      try { evt = JSON.parse(trimmed); } catch { continue; }

      // Assistant text lands as a completed item of type agent_message.
      if (evt.type === 'item.completed' && evt.item?.type === 'agent_message') {
        const text = typeof evt.item.text === 'string' ? evt.item.text : '';
        if (text) { sawText = true; onChunk(text); }
      } else if (evt.type === 'turn.failed' || evt.type === 'error') {
        const msg = evt.error?.message || evt.message || 'Codex reported an error.';
        safeError(new Error(String(msg)));
      }
    }
  });

  child.stderr?.on('data', (chunk: Buffer) => { stderrBuf += chunk.toString('utf8'); });

  child.on('error', (err: any) => {
    cleanup();
    safeError(new Error(
      err?.code === 'ENOENT'
        ? `Codex CLI not found (${bin}). Install it with: npm install -g @openai/codex`
        : `Codex failed to start: ${err?.message || err}`,
    ));
  });

  child.on('close', (code: number | null) => {
    cleanup();
    if (sawText) { safeEnd(); return; }
    const detail = stderrBuf.trim().slice(0, 400);
    if (code === 0) {
      safeError(new Error(`Codex returned no output.${detail ? ` ${detail}` : ''}`));
    } else {
      // The most common first-run failure is simply not being signed in.
      const hint = /not.*(logged|signed) in|auth/i.test(detail)
        ? ' Run `codex login` once to sign in with your ChatGPT account.'
        : '';
      safeError(new Error(`Codex exited with code ${code}.${detail ? ` ${detail}` : ''}${hint}`));
    }
  });
}

function resolveAntigravityBin(configuredPath?: string): string {
  const custom = configuredPath?.trim();
  if (custom) return custom;
  if (process.platform === 'win32') {
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (!dir) continue;
      for (const name of ['agy.exe', 'agy.cmd']) {
        const candidate = path.join(dir, name);
        try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* next */ }
      }
    }
    if (process.env.LOCALAPPDATA) {
      const fallback = path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
      try { if (fs.statSync(fallback).isFile()) return fallback; } catch { /* fallback to PATH */ }
    }
    return 'agy.exe';
  }
  return 'agy';
}

/**
 * Stream from Google's Antigravity CLI (`agy`), signed in with a personal
 * Google AI Pro / Ultra subscription so usage draws on the user's plan instead
 * of a metered Gemini API key. Sibling of streamClaudeCode and streamCodex.
 *
 * Uses `--input-format stream-json --output-format stream-json`:
 *  - Prompts travel over stdin as NDJSON (`{"event":"user","message":{"content":...}}`),
 *    keeping untrusted prompt text off argv and avoiding Windows command-line limits.
 *  - `--settings '{"toolPermission":"strict"}'` requires approval for every
 *    built-in tool; in headless mode unapproved tools are soft-denied so the
 *    CLI cannot touch files or run commands behind HomeBot's back.
 *  - Streams live `text_delta` chunks from `step_update` (`agent_response`) events.
 */
const ANTIGRAVITY_TOOL_OPEN = '```homebot_tool_call';
const ANTIGRAVITY_TOOL_CLOSE = '```';

/**
 * Formats HomeBot's focused tool catalog for the Antigravity CLI subscription route.
 * Because `agy` runs with `toolPermission: "strict"` (blocking its own host tools),
 * HomeBot exposes its permission-gated tools via a structured fenced block that
 * `createAntigravityToolStreamParser` intercepts and routes through `createCustomToolRoundTrip`.
 */
export function formatAntigravityToolsPrompt(tools: ToolDefinition[]): string {
  if (!tools.length) return '';
  const catalog = tools.map((t) => {
    const props = t.parameters?.properties || {};
    const required = new Set(t.parameters?.required || []);
    const params = Object.entries(props)
      .map(([k, v]: [string, any]) => {
        const typeStr = v?.enum ? v.enum.map((e: any) => JSON.stringify(e)).join('|') : (v?.type || 'any');
        const desc = typeof v?.description === 'string' ? ` — ${v.description.slice(0, 120)}` : '';
        return `  - ${k}${required.has(k) ? ' (required)' : ''}: ${typeStr}${desc}`;
      })
      .join('\n');
    return `• ${t.name}: ${(t.description || '').slice(0, 220)}${params ? `\n${params}` : ''}`;
  }).join('\n');

  return [
    '## HomeBot Desktop Tools (Executed by HomeBot)',
    'You have access to these HomeBot tools. Do NOT use any built-in CLI tools; use ONLY this exact fenced block when you want HomeBot to execute a tool:',
    '```homebot_tool_call',
    '{"name": "tool_name", "arguments": { ... }}',
    '```',
    'Rules:',
    '- Emit a `homebot_tool_call` block ONLY when ready to run an action (creating/running an automation, creating/updating a Media Studio project, navigating, searching, reading/writing files, etc.).',
    '- If you are still asking the user clarifying questions before creating/deploying, reply in plain English with NO `homebot_tool_call` block.',
    '- When emitting a tool call, keep arguments strictly valid JSON matching the schema below. You may emit multiple blocks if needed.',
    '',
    catalog,
  ].join('\n');
}

/**
 * Streaming parser that strips ```homebot_tool_call ... ``` blocks from visible
 * assistant text while dispatching validated tool calls to HomeBot's round-trip loop.
 */
export function createAntigravityToolStreamParser(
  allowedToolNames: Set<string>,
  onText: (text: string) => void,
  onToolCall: (call: { name: string; arguments: any }) => void,
) {
  let buffer = '';
  let inBlock = false;
  let blockBody = '';
  let emittedToolCall = false;

  const dispatchBlock = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const name = typeof item.name === 'string' ? item.name.trim() : '';
        if (!name || !allowedToolNames.has(name)) continue;
        const args = item.arguments && typeof item.arguments === 'object' ? item.arguments : {};
        emittedToolCall = true;
        onToolCall({ name, arguments: args });
      }
    } catch {
      // Ignore malformed tool JSON rather than leaking raw blocks into chat.
    }
  };

  const processBuffer = (final: boolean) => {
    while (buffer.length > 0) {
      if (!inBlock) {
        const idx = buffer.indexOf(ANTIGRAVITY_TOOL_OPEN);
        if (idx !== -1) {
          if (idx > 0) onText(buffer.slice(0, idx));
          buffer = buffer.slice(idx + ANTIGRAVITY_TOOL_OPEN.length);
          // Trim optional immediate newline after opening fence
          if (buffer.startsWith('\r\n')) buffer = buffer.slice(2);
          else if (buffer.startsWith('\n')) buffer = buffer.slice(1);
          inBlock = true;
          blockBody = '';
          continue;
        }
        if (final) {
          onText(buffer);
          buffer = '';
          break;
        }
        // Hold back a potential partial prefix of ```homebot_tool_call
        let keep = 0;
        const maxPrefix = Math.min(buffer.length, ANTIGRAVITY_TOOL_OPEN.length - 1);
        for (let len = maxPrefix; len > 0; len--) {
          if (ANTIGRAVITY_TOOL_OPEN.startsWith(buffer.slice(buffer.length - len))) {
            keep = len;
            break;
          }
        }
        const safeLen = buffer.length - keep;
        if (safeLen > 0) {
          onText(buffer.slice(0, safeLen));
          buffer = buffer.slice(safeLen);
        }
        break;
      } else {
        const closeIdx = buffer.indexOf(ANTIGRAVITY_TOOL_CLOSE);
        if (closeIdx !== -1) {
          blockBody += buffer.slice(0, closeIdx);
          buffer = buffer.slice(closeIdx + ANTIGRAVITY_TOOL_CLOSE.length);
          if (buffer.startsWith('\r\n')) buffer = buffer.slice(2);
          else if (buffer.startsWith('\n')) buffer = buffer.slice(1);
          inBlock = false;
          dispatchBlock(blockBody);
          blockBody = '';
          continue;
        }
        if (final) {
          blockBody += buffer;
          buffer = '';
          inBlock = false;
          dispatchBlock(blockBody);
          blockBody = '';
          break;
        }
        const keep = Math.min(buffer.length, ANTIGRAVITY_TOOL_CLOSE.length - 1);
        const safeLen = buffer.length - keep;
        if (safeLen > 0) {
          blockBody += buffer.slice(0, safeLen);
          buffer = buffer.slice(safeLen);
        }
        break;
      }
    }
  };

  return {
    push: (chunk: string) => {
      if (!chunk) return;
      buffer += chunk;
      processBuffer(false);
    },
    flush: () => {
      processBuffer(true);
    },
    hadToolCall: () => emittedToolCall,
  };
}

async function streamAntigravity(options: StreamOptions): Promise<void> {
  const { apiConfig, messages, model, tools, onChunk, onToolCall, onEnd, onError, signal } = options;

  const { system, prompt } = toClaudeCodeTranscript(messages);
  if (!prompt.trim()) {
    onError(new Error('Nothing to send to Gemini (Antigravity CLI).'));
    return;
  }
  const hasTools = !!(tools && tools.length > 0 && onToolCall);
  const toolsBlock = hasTools ? formatAntigravityToolsPrompt(tools!) : '';
  const combinedSystem = [system.trim(), toolsBlock].filter(Boolean).join('\n\n');
  const fullPrompt = combinedSystem ? `${combinedSystem}\n\n---\n\n${prompt}` : prompt;

  const bin = resolveAntigravityBin(apiConfig.apiUrl);

  const args = [
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--disable-slash-commands',
    '--settings', JSON.stringify({ toolPermission: 'strict' }),
  ];
  const chosenModel = (model || apiConfig.model || '').trim();
  if (chosenModel && chosenModel !== 'default') {
    args.push('--model', chosenModel);
  }

  const needsShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);

  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(bin, args, { windowsHide: true, shell: needsShell });
  } catch (err: any) {
    onError(new Error(`Could not start Antigravity CLI (${bin}): ${err?.message || err}`));
    return;
  }

  let ended = false;
  let stdoutBuf = '';
  let stderrBuf = '';
  let sawText = false;
  const toolParser = hasTools
    ? createAntigravityToolStreamParser(
        new Set(tools!.map(t => t.name)),
        (cleanText) => { if (cleanText) { sawText = true; onChunk(cleanText); } },
        (call) => { onToolCall!(call); },
      )
    : null;

  const safeEnd = () => {
    if (!ended) {
      ended = true;
      toolParser?.flush();
      onEnd();
    }
  };
  const safeError = (err: any) => { if (!ended) { ended = true; onError(err); } };

  const onAbort = () => { try { child.kill(); } catch { /* already gone */ } };
  signal?.addEventListener('abort', onAbort, { once: true });
  const cleanup = () => signal?.removeEventListener('abort', onAbort);

  const emitDelta = (delta: string) => {
    if (!delta) return;
    if (toolParser) {
      toolParser.push(delta);
    } else {
      sawText = true;
      onChunk(delta);
    }
  };

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let evt: any;
    try { evt = JSON.parse(trimmed); } catch { return; }

    if (evt.event === 'step_update' && evt.step_update?.step_type === 'agent_response') {
      const delta = evt.step_update.text_delta;
      if (typeof delta === 'string' && delta) {
        emitDelta(delta);
      }
      return;
    }

    if (evt.event === 'result') {
      const res = evt.result;
      if (res?.status === 'SUCCESS') {
        if (!sawText && !(toolParser?.hadToolCall()) && typeof res.response === 'string' && res.response) {
          emitDelta(res.response);
        }
        safeEnd();
      } else {
        const msg = res?.error || `Gemini (Antigravity CLI) ended with status ${res?.status || 'ERROR'}.`;
        safeError(new Error(String(msg)));
      }
    }
  };

  child.stdout?.on('data', (chunk: Buffer) => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split('\n');
    stdoutBuf = lines.pop() ?? '';
    for (const line of lines) processLine(line);
  });

  child.stderr?.on('data', (chunk: Buffer) => { stderrBuf += chunk.toString('utf8'); });

  child.on('error', (err: any) => {
    cleanup();
    safeError(new Error(
      err?.code === 'ENOENT'
        ? `Antigravity CLI not found (${bin}). Install Antigravity CLI (agy) and sign in with your Google AI subscription, or set the CLI path in Settings.`
        : `Antigravity CLI failed to start: ${err?.message || err}`,
    ));
  });

  child.on('close', (code: number | null) => {
    cleanup();
    if (stdoutBuf.trim()) processLine(stdoutBuf);
    if (ended) return;
    if (signal?.aborted) { safeEnd(); return; }
    toolParser?.flush();
    if ((sawText || toolParser?.hadToolCall()) && code === 0) { safeEnd(); return; }
    const detail = stderrBuf.trim().split('\n').slice(-3).join(' ').slice(0, 400);
    if (code === 0) {
      safeError(new Error(`Gemini (Antigravity CLI) returned no output.${detail ? ` ${detail}` : ''}`));
    } else {
      const hint = /auth|login|sign.?in|credential/i.test(detail)
        ? ' Run `agy` once in a terminal to sign in with your Google AI subscription.'
        : '';
      safeError(new Error(`Gemini (Antigravity CLI) exited with code ${code}.${detail ? ` ${detail}` : ''}${hint}`));
    }
  });

  try {
    child.stdin?.write(JSON.stringify({ event: 'user', message: { content: fullPrompt } }) + '\n');
    child.stdin?.end();
  } catch (err: any) {
    safeError(new Error(`Could not send the prompt to Antigravity CLI: ${err?.message || err}`));
  }
}

type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };

/**
 * Convert chat messages to Gemini `contents`. Image parts (OpenAI-style
 * `image_url` data URLs, which is how streamFromCustomLLM packs attachments)
 * become `inlineData` parts. Before this, every image was silently dropped on
 * the Gemini Native route and the model answered as if none was attached.
 */
export function toGeminiContents(messages: ChatMessage[]): Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> {
  const out: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];
  for (const msg of messages) {
    if (msg.role === 'system') continue;
    const role: 'user' | 'model' = msg.role === 'assistant' ? 'model' : 'user';
    const parts: GeminiPart[] = [];
    if (typeof msg.content === 'string') {
      if (msg.content.trim()) parts.push({ text: msg.content });
    } else {
      const text = msg.content
        .map((part) => (part.type === 'text' ? (part.text || '') : ''))
        .filter(Boolean)
        .join('\n');
      if (text.trim()) parts.push({ text });
      for (const part of msg.content) {
        if (part.type !== 'image_url' || !part.image_url?.url) continue;
        const match = part.image_url.url.match(/^data:([^;]+);base64,(.+)$/);
        if (match) parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
      }
    }
    if (parts.length === 0) continue;
    out.push({ role, parts });
  }
  return out;
}

async function streamGoogleGeminiNative(options: StreamOptions): Promise<void> {
  const { apiConfig, messages, model, temperature = 0.5, maxTokens = 2000, onChunk, onEnd, onError, signal } = options;
  try {
    const baseUrl = trimTrailingSlash(apiConfig.apiUrl || PROVIDER_API_URLS['google-gemini']);
    const selectedModel = model || apiConfig.model || 'gemini-2.5-flash';
    const endpoint = `${baseUrl}/models/${encodeURIComponent(selectedModel)}:streamGenerateContent?alt=sse`;

    const systemText = messages
      .filter((m) => m.role === 'system')
      .map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text || '').join('\n')))
      .join('\n\n')
      .trim();

    const payload: any = {
      contents: toGeminiContents(messages),
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens
      }
    };

    if (systemText) {
      payload.systemInstruction = { parts: [{ text: systemText }] };
    }

    const response = await axios.post(
      endpoint,
      payload,
      {
        headers: {
          'Content-Type': 'application/json',
          'X-goog-api-key': apiConfig.apiKey || ''
        },
        timeout: 120000,
        responseType: 'stream',
        signal
      }
    );

    const stream = response.data as NodeJS.ReadableStream;
    let ended = false;
    const fail = (err: any) => { if (!ended) { ended = true; onError(err); } };
    const finish = () => { if (!ended) { ended = true; onEnd(); } };
    readSSELines(stream, (json, stop) => {
      if (ended || signal?.aborted) return;
      if (json === '[DONE]') { finish(); stop(); return; }
          try {
            const parsed = JSON.parse(json);
            if (parsed.error) { fail(new Error(parsed.error.message || 'The model could not complete this reply.')); return; }
            const parts = parsed?.candidates?.[0]?.content?.parts;
            if (Array.isArray(parts)) {
              for (const p of parts) {
                if (typeof p?.text === 'string' && p.text) onChunk(p.text);
              }
            }
          } catch (error) { fail(error); }
    }, finish, fail);
    stream.on('error', fail);
  } catch (err: any) {
    onError(err);
  }
}

/**
 * Auto-configure API settings based on model name
 */
export function autoConfigureCustomLLM(config: CustomLLMConfig): CustomLLMConfig {
  const validated = { ...config };
  if (validated.apiUrl) validated.apiUrl = validated.apiUrl.trim();
  if (validated.apiKey) validated.apiKey = validated.apiKey.trim();
  if (validated.model) validated.model = validated.model.trim();

  // Auto-detect provider if not set
  if (config.model && !config.provider) {
    validated.provider = detectProvider(config.model);
  }

  // Auto-fill canonical API URL for named providers that don't have one yet
  if (!validated.apiUrl && validated.provider && PROVIDER_API_URLS[validated.provider]) {
    validated.apiUrl = PROVIDER_API_URLS[validated.provider];
  }

  // Add metadata if not present
  if (!validated.metadata && validated.model) {
    validated.metadata = getModelMetadata(validated.model);
  }

  return validated;
}

// ── DeepSeek dynamic model discovery ────────────────────────────────────────
//
// DeepSeek rotates model ids (deepseek-chat / deepseek-reasoner became
// deepseek-v4-flash, then deepseek-flash / deepseek-v4-pro). Its OpenAI-compatible /models endpoint
// is the only truthful source of "what can this key actually call"; the static
// list above is a small safe fallback for when discovery is unreachable.

const DEEPSEEK_MODELS_ENDPOINT = 'https://api.deepseek.com/models';
const DEEPSEEK_DISCOVERY_TTL_MS = 5 * 60 * 1000;

/** Where a DeepSeek model list came from, so callers never present a stale
 *  fallback as a freshly verified connection. */
export type ModelDiscoverySource = 'live' | 'cached' | 'fallback';

export interface ModelDiscoveryResult {
  models: CustomModelInfo[];
  source: ModelDiscoverySource;
}

/** Discovery failures that must surface as errors, never as a quiet fallback. */
export class ModelDiscoveryError extends Error {
  code: 'AUTH_FAILED' | 'ONLINE_DISABLED';
  constructor(code: 'AUTH_FAILED' | 'ONLINE_DISABLED', message: string) {
    super(message);
    this.name = 'ModelDiscoveryError';
    this.code = code;
  }
}

// Fingerprint of an API key so a key change invalidates the cache, without ever
// storing the key itself (djb2 — good enough for cache-keying, not security).
function keyFingerprint(apiKey: string): string {
  let h = 5381;
  for (let i = 0; i < apiKey.length; i++) h = ((h << 5) + h + apiKey.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

// Bound the discovery caches so a long session with many rotated keys cannot
// grow without limit; evict the oldest entry once past this size.
const MAX_DISCOVERY_CACHE_ENTRIES = 10;
function cacheModels(
  cache: Map<string, { at: number; models: CustomModelInfo[] }>,
  key: string,
  models: CustomModelInfo[],
): void {
  cache.set(key, { at: Date.now(), models });
  if (cache.size > MAX_DISCOVERY_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

const deepseekDiscoveryCache = new Map<string, { at: number; models: CustomModelInfo[] }>();

/**
 * Discover the DeepSeek models the given key can call via its OpenAI-compatible
 * /models endpoint. The API's ids are preserved exactly and are also the
 * display name — the endpoint reports no marketing name, and none is invented.
 *
 * Throws ModelDiscoveryError (AUTH_FAILED) on 401/403, and a plain Error on
 * transient/parse failures; the caller decides whether to fall back.
 */
export async function discoverDeepseekModels(apiKey: string): Promise<CustomModelInfo[]> {
  let response: any;
  try {
    response = await axios.get(DEEPSEEK_MODELS_ENDPOINT, {
      headers: { Authorization: `Bearer ${apiKey}` },
      timeout: 10000,
      maxRedirects: 0,
    });
  } catch (err: any) {
    const status = err?.response?.status;
    if (status === 401 || status === 403) {
      throw new ModelDiscoveryError('AUTH_FAILED', 'Your DeepSeek API key was rejected. Check the key in Settings.');
    }
    throw err;
  }

  const list = normalizeModelsPayload(response.data);
  const seen = new Set<string>();
  const models: CustomModelInfo[] = [];

  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue; // reject malformed + duplicate ids
    seen.add(id);
    models.push({
      id,
      name: id,
      description: typeof item.owned_by === 'string' ? item.owned_by : '',
      provider: 'deepseek',
    });
  }

  if (models.length === 0) throw new Error('DeepSeek returned no usable models.');
  return models;
}

/**
 * Discovery with a short in-memory cache scoped to provider + endpoint + key
 * fingerprint, a safe fallback, and an explicit refresh. No key means no
 * network call — the static fallback is returned unchanged. Online consent is
 * enforced by the caller-supplied gate before any network I/O; auth failures
 * are re-thrown rather than concealed behind the fallback.
 */
export async function resolveDeepseekModels(
  apiKey?: string,
  opts: { onlineAccess?: () => void; forceRefresh?: boolean } = {},
): Promise<ModelDiscoveryResult> {
  const key = (apiKey || '').trim();
  if (!key) return { models: DEEPSEEK_MODELS, source: 'fallback' };

  if (opts.onlineAccess) opts.onlineAccess();

  const cacheKey = `deepseek:${DEEPSEEK_MODELS_ENDPOINT}:${keyFingerprint(key)}`;
  if (!opts.forceRefresh) {
    const cached = deepseekDiscoveryCache.get(cacheKey);
    if (cached && Date.now() - cached.at < DEEPSEEK_DISCOVERY_TTL_MS) {
      return { models: cached.models, source: 'cached' };
    }
  }

  try {
    const models = await discoverDeepseekModels(key);
    cacheModels(deepseekDiscoveryCache, cacheKey, models);
    return { models, source: 'live' };
  } catch (err) {
    if (err instanceof ModelDiscoveryError && err.code === 'AUTH_FAILED') throw err;
    console.warn('[DeepSeek] model discovery failed, using fallback list:', (err as any)?.message || err);
    return { models: DEEPSEEK_MODELS, source: 'fallback' };
  }
}

// ── Gemini dynamic model discovery ──────────────────────────────────────────
//
// Google's `models.list` endpoint is the only truthful source of "which Gemini
// models can this API key actually call". The static lists above are a small
// safe FALLBACK for when discovery is unreachable — they are not, and must not
// be read as, a claim about the account's entitlement or tier.

const GEMINI_MODELS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_DISCOVERY_TTL_MS = 5 * 60 * 1000;

const geminiDiscoveryCache = new Map<string, { at: number; models: CustomModelInfo[] }>();

/**
 * Discover the Gemini models the given key can call, straight from Google.
 * Filters to models whose `supportedGenerationMethods` include `generateContent`.
 * `supportedGenerationMethods` is kept as `capabilities`, separate from the
 * marketing `name`. Throws ModelDiscoveryError (AUTH_FAILED) on 401/403.
 */
export async function discoverGeminiModels(
  apiKey: string,
  provider: 'google-ai-studio' | 'google-gemini'
): Promise<CustomModelInfo[]> {
  const url = `${GEMINI_MODELS_ENDPOINT}?key=${encodeURIComponent(apiKey)}&pageSize=1000`;
  let response: any;
  try {
    response = await axios.get(url, { timeout: 10000, maxRedirects: 0 });
  } catch (err: any) {
    const status = err?.response?.status;
    // Google's Generative Language API rejects an invalid key with HTTP 400
    // (reason API_KEY_INVALID), not 401/403 — verified directly against the
    // live endpoint. Treating only 401/403 as "key rejected" meant a genuinely
    // bad key silently fell through to the fallback list with no explanation.
    const details: any[] = Array.isArray(err?.response?.data?.error?.details)
      ? err.response.data.error.details
      : [];
    const isInvalidKey = details.some((d) => d?.reason === 'API_KEY_INVALID');
    if (status === 401 || status === 403 || (status === 400 && isInvalidKey)) {
      throw new ModelDiscoveryError('AUTH_FAILED', 'Your Google AI Studio key was rejected. Check the key in Settings.');
    }
    throw err;
  }

  const raw = Array.isArray(response?.data?.models) ? response.data.models : [];
  const seen = new Set<string>();
  const models: CustomModelInfo[] = [];

  for (const item of raw as any[]) {
    if (!item || typeof item !== 'object') continue;
    const methods: string[] = Array.isArray(item?.supportedGenerationMethods)
      ? item.supportedGenerationMethods
      : [];
    if (!methods.includes('generateContent')) continue;

    const id = String(item?.name || '').replace(/^models\//, '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    models.push({
      id,
      name: item?.displayName || id,
      description: item?.description || '',
      provider,
      contextWindow: typeof item?.inputTokenLimit === 'number' ? item.inputTokenLimit : undefined,
      capabilities: methods,
    });
  }

  if (models.length === 0) throw new Error('No callable Gemini models were returned.');
  return models;
}

/**
 * Gemini discovery with a short cache, a safe fallback, an explicit refresh and
 * an Online-consent gate — the same contract as DeepSeek discovery.
 */
export async function resolveGeminiModels(
  provider: 'google-ai-studio' | 'google-gemini',
  apiKey?: string,
  opts: { onlineAccess?: () => void; forceRefresh?: boolean } = {},
): Promise<ModelDiscoveryResult> {
  const fallback = provider === 'google-ai-studio' ? GOOGLE_AI_MODELS : GOOGLE_GEMINI_NATIVE_MODELS;
  const key = (apiKey || '').trim();
  if (!key) return { models: fallback, source: 'fallback' };

  if (opts.onlineAccess) opts.onlineAccess();

  const cacheKey = `${provider}:${GEMINI_MODELS_ENDPOINT}:${keyFingerprint(key)}`;
  if (!opts.forceRefresh) {
    const cached = geminiDiscoveryCache.get(cacheKey);
    if (cached && Date.now() - cached.at < GEMINI_DISCOVERY_TTL_MS) {
      return { models: cached.models, source: 'cached' };
    }
  }

  try {
    const models = await discoverGeminiModels(key, provider);
    cacheModels(geminiDiscoveryCache, cacheKey, models);
    return { models, source: 'live' };
  } catch (err) {
    if (err instanceof ModelDiscoveryError && err.code === 'AUTH_FAILED') throw err;
    console.warn('[Gemini] model discovery failed, using fallback list:', (err as any)?.message || err);
    return { models: fallback, source: 'fallback' };
  }
}

export async function fetchAvailableCustomModels(config: Partial<CustomLLMConfig>): Promise<CustomModelInfo[]> {
  // Claude Code is a local CLI — it has no /models endpoint and needs no apiUrl,
  // so answer before the apiUrl guard below.
  if (config?.provider === 'claude-code') return CLAUDE_CODE_MODELS;
  if (config?.provider === 'codex') return CODEX_MODELS;
  if (config?.provider === 'antigravity') return ANTIGRAVITY_MODELS;

  if (!config || !config.apiUrl) {
    throw new Error('Enter an API URL to fetch models.');
  }

  const provider = config.provider || 'openai';

  // Return curated model lists for known providers
  if (provider === 'anthropic') return ANTHROPIC_MODELS;
  if (provider === 'openai') return OPENAI_MODELS;
  if (provider === 'groq') return GROQ_MODELS;
  if (provider === 'deepseek') return (await resolveDeepseekModels(config.apiKey)).models;
  if (provider === 'google-ai-studio') return (await resolveGeminiModels('google-ai-studio', config.apiKey)).models;
  if (provider === 'google-gemini') return (await resolveGeminiModels('google-gemini', config.apiKey)).models;
  if (provider === 'huggingface') return HUGGINGFACE_MODELS;
  if (provider === 'cerebras') return CEREBRAS_MODELS;
  if (provider === 'sambanova') return SAMBANOVA_MODELS;
  if (provider === 'together') return TOGETHER_MODELS;

  const endpoint = openAIEndpoint(config.apiUrl, 'models');

  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };

  const needsApiKey = provider !== 'custom';
  const apiKey = config.apiKey?.trim();

  if (needsApiKey && !apiKey) {
    throw new Error('Add your API key to connect to this provider.');
  }

  if (apiKey) {
    const authHeader = provider === 'openrouter' ? `Bearer ${apiKey}` : `Bearer ${apiKey}`;
    headers['Authorization'] = authHeader;
  }

  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://homebot-desktop.local';
    headers['X-Title'] = 'HomeBot Desktop';
  }

  try {
    const response = await axios.get(endpoint, {
      headers,
      timeout: 10000,
      maxRedirects: 0
    });

    let list = normalizeModelsPayload(response.data);
    if (!Array.isArray(list) || list.length === 0) {
      throw new Error('No models were returned — double-check your endpoint.');
    }

    const mapped = list.map((item: any) => {
      const id = item?.id || item?.model || item?.slug || item?.name;
      if (!id) return null;
      const contextWindow = item?.context_window || item?.context_length;
      return {
        id,
        name: item?.display_name || item?.name || id,
        description: item?.description || item?.owned_by || item?.organization || '',
        provider,
        contextWindow
      } as CustomModelInfo;
    }).filter(Boolean) as CustomModelInfo[];

    if (mapped.length === 0) {
      throw new Error('Models response could not be parsed.');
    }

    const seen = new Set<string>();
    return mapped.filter(model => {
      if (seen.has(model.id)) return false;
      seen.add(model.id);
      return true;
    });
  } catch (err: any) {
    if (axios.isAxiosError(err)) {
      const detail = (err.response?.data as any)?.error?.message || err.response?.statusText || err.message;
      throw new Error(detail || 'Failed to reach custom API.');
    }
    throw err;
  }
}

/**
 * Main streaming function that routes to the appropriate provider
 * Now supports tool calling for OpenAI-compatible APIs
 */
export const DEFAULT_IMAGE_PROMPT = 'Describe this image.';

/** Providers whose route in this client carries image parts to a vision-capable model. */
export const CLOUD_VISION_PROVIDERS: ReadonlySet<string> = new Set([
  'google-gemini', 'google-ai-studio', 'openai', 'anthropic', 'openrouter',
]);

export async function streamFromCustomLLM(
  message: string,
  conversationHistory: ChatMessage[],
  apiConfig: CustomLLMConfig,
  systemPrompt: string,
  onChunk: (text: string) => void,
  onEnd: () => void,
  onError: (err: any) => void,
  abortSignal?: AbortSignal,
  tools?: ToolDefinition[],
  onToolCall?: (toolCall: { name: string; arguments: any; id?: string }) => void,
  imageData?: Array<{ base64: string; mimeType?: string }>
): Promise<{ cancel: () => void }> {

  if (apiConfig) apiConfig = autoConfigureCustomLLM(apiConfig);
  const validation = validateCustomLLMConfig(apiConfig);
  if (!validation.valid) {
    onError(new Error(validation.error || 'Invalid custom LLM config'));
    return { cancel: () => {} };
  }

  const controller = new AbortController();
  let settled = false;
  const originalEnd = onEnd;
  const originalError = onError;
  const originalChunk = onChunk;
  const originalToolCall = onToolCall;
  const cleanup = () => {
    abortSignal?.removeEventListener('abort', cancel);
    controller.signal.removeEventListener('abort', finishCancelled);
  };
  onEnd = () => { if (!settled) { settled = true; cleanup(); originalEnd(); } };
  onError = err => {
    if (settled) return;
    settled = true;
    cleanup();
    controller.abort();
    originalError(err);
  };
  onChunk = text => { if (!settled) originalChunk(text); };
  onToolCall = call => { if (!settled) originalToolCall?.(call); };
  const finishCancelled = () => onEnd();
  const cancel = () => controller.abort();
  controller.signal.addEventListener('abort', finishCancelled, { once: true });
  abortSignal?.addEventListener('abort', cancel, { once: true });
  if (abortSignal?.aborted) cancel();

  // Build the user message — multimodal if images are present
  let userContent: ChatMessage['content'] = message;
  if (imageData && imageData.length > 0) {
    // An image with no typed text is still a request: describe it. Before,
    // `&& message` here dropped the image entirely on every cloud provider.
    const parts: Array<{ type: string; text?: string; image_url?: { url: string } }> = [
      { type: 'text', text: (message || '').trim() ? message : DEFAULT_IMAGE_PROMPT },
    ];
    for (const img of imageData) {
      const mime = img.mimeType || 'image/png';
      parts.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${img.base64}` } });
    }
    userContent = parts;
  }

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...conversationHistory,
    // Tool-result synthesis already has its user turn in the supplied history.
    // A trailing empty user message is rejected by some compatible providers.
    ...(message || imageData?.length || conversationHistory.length === 0 ? [{ role: 'user' as const, content: userContent }] : [])
  ];

  const temperature = await resolveChatTemperature();
  if (controller.signal.aborted) return { cancel };

  const options: StreamOptions = {
    model: apiConfig.model || 'gpt-3.5-turbo',
    messages,
    apiConfig,
    maxTokens: getModelMetadata(apiConfig.model || '').maxTokens,
    // undefined preserves each provider's own default (0.5 / 0.7).
    temperature,
    tools,
    onChunk,
    onToolCall,
    onEnd,
    onError,
    signal: controller.signal
  };
  
  // Route to appropriate provider
  switch (apiConfig.provider) {
    case 'anthropic':
      streamAnthropic(options);
      break;

    case 'claude-code':
      streamClaudeCode(options);
      break;

    case 'codex':
      streamCodex(options);
      break;

    case 'antigravity':
      streamAntigravity(options);
      break;

    case 'openai':
    case 'openrouter':
    case 'groq':
    case 'deepseek':
    case 'google-ai-studio':
      streamOpenAI(options);
      break;
    case 'google-gemini':
      streamGoogleGeminiNative(options);
      break;
    case 'huggingface':
    case 'cerebras':
    case 'sambanova':
    case 'together':
    case 'custom':
    default:
      streamOpenAI(options);
      break;
  }
  
  return { cancel };
}

/**
 * The user's cloud-chat temperature, if they set one.
 *
 * Read here — the one point every provider path flows through — so the router
 * and a dozen call sites don't each need the setting threaded in. Undefined
 * when unset or unreadable (tests, missing config): each stream's own default
 * then applies, which is the behaviour this knob replaces only deliberately.
 *
 * Async because config-manager must be reached by dynamic import: a static
 * import would pull electron's `app` into every consumer of this module, and
 * a relative require() does not survive bundling (the bundle-integrity gate
 * exists because this exact shape shipped before).
 */
export async function resolveChatTemperature(): Promise<number | undefined> {
  try {
    const { getSettings } = await import('./config-manager');
    const t = getSettings()?.chatTemperature;
    if (typeof t !== 'number' || !Number.isFinite(t)) return undefined;
    return Math.min(2, Math.max(0, t));
  } catch {
    return undefined;
  }
}

/**
 * Validate custom LLM configuration
 */
export function validateCustomLLMConfig(config?: CustomLLMConfig): { valid: boolean; error?: string } {
  if (!config) {
    return { valid: false, error: 'No custom LLM configuration provided' };
  }

  // Claude Code runs as a local subprocess on the user's own subscription:
  // there is no endpoint to call and no API key to supply. apiUrl, if set at
  // all, is an optional override for the CLI's location.
  if (config.provider === 'claude-code') {
    if (!config.model) {
      return { valid: false, error: 'Choose which Claude model to use' };
    }
    return { valid: true };
  }

  // Codex is the same shape: a local CLI signed in to a ChatGPT account, so
  // no endpoint and no key. 'default' is always acceptable.
  if (config.provider === 'codex') {
    if (!config.model) {
      return { valid: false, error: 'Choose which Codex model to use' };
    }
    return { valid: true };
  }

  // Antigravity CLI runs on the user's Google AI Pro/Ultra subscription:
  // no endpoint and no API key.
  if (config.provider === 'antigravity') {
    if (!config.model) {
      return { valid: false, error: 'Choose which Gemini model to use' };
    }
    return { valid: true };
  }

  if (!config.apiUrl?.trim()) {
    return { valid: false, error: 'API URL is required' };
  }
  try {
    const url = new URL(config.apiUrl.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Unsupported protocol');
  } catch {
    return { valid: false, error: 'Enter a complete HTTP or HTTPS API URL' };
  }

  if (!config.apiKey?.trim() && config.provider !== 'custom') {
    return { valid: false, error: 'API key is required for this provider' };
  }

  if (!config.model?.trim() && config.provider !== 'custom') {
    return { valid: false, error: 'Model name is required' };
  }
  
  return { valid: true };
}

/**
 * One-shot, non-streaming generation from whichever cloud provider is active.
 *
 * Exists because three separate features — quiz generation, conversation
 * titles, and code-model routing — each hand-rolled the same axios call:
 *
 *     const apiUrl = cfg.apiUrl || PROVIDER_API_URLS[cfg.provider] || '';
 *     axios.post(`${apiUrl}/chat/completions`, ...)
 *
 * That shape assumes every cloud provider is an HTTP endpoint. `claude-code`
 * is not — it is a local CLI subprocess with no apiUrl and no entry in
 * PROVIDER_API_URLS, so apiUrl resolved to '' and axios threw "Invalid URL".
 * Observed live: the Quiz panel showing "Invalid URL" and refusing to start
 * while the Claude subscription provider was selected.
 *
 * Rather than patch a claude-code branch into three places (and miss the
 * fourth next time), this routes through streamFromCustomLLM — which already
 * knows how to reach every provider, subprocess ones included — and buffers
 * the result. One dispatch table, not four.
 */
export async function generateFromCustomLLM(
  apiConfig: CustomLLMConfig,
  systemPrompt: string,
  userPrompt: string,
  opts?: { timeoutMs?: number; imageData?: Array<{ base64: string; mimeType?: string }> },
): Promise<string> {
  const isSubscriptionCli = apiConfig.provider === 'antigravity' || apiConfig.provider === 'claude-code' || apiConfig.provider === 'codex';
  const timeoutMs = opts?.timeoutMs ?? (isSubscriptionCli ? 240_000 : 180_000);

  return new Promise<string>((resolve, reject) => {
    let buffer = '';
    let settled = false;
    const controller = new AbortController();

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      controller.abort();
      reject(new Error(`Generation timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    void streamFromCustomLLM(
      userPrompt,
      [],                       // no history: these are one-shot utility calls
      apiConfig,
      systemPrompt,
      (text) => { buffer += text; },
      () => finish(() => resolve(buffer)),
      (err) => finish(() => reject(err instanceof Error ? err : new Error(String(err)))),
      controller.signal,
      undefined,
      undefined,
      opts?.imageData,
    ).catch((err) => finish(() => reject(err instanceof Error ? err : new Error(String(err)))));
  });
}
