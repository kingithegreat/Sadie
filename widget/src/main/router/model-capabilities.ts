/**
 * Per-Model Tool Capability & Thinking Profiles
 *
 * Ensures every AI model (local Ollama or cloud) is ONLY given tools it can
 * reliably handle, while keeping native thinking/reasoning active even when
 * tools are attached.
 */

export type ModelToolTier = 'none' | 'minimal' | 'compact' | 'standard' | 'full';

export interface ModelCapabilityProfile {
  model: string;
  tier: ModelToolTier;
  supportsTools: boolean;
  /** Maximum number of tool schemas offered on a turn (0 = no tools). */
  maxTools: number;
  /** Strip optional parameters & shorten descriptions to save context on small models. */
  compactSchemas: boolean;
  /** Categories this model should NOT be handed because schemas are too deep/complex. */
  disallowedCategories: string[];
  /** Specific high-complexity tools excluded for this tier. */
  disallowedTools: string[];
  /** Model has native reasoning / chain-of-thought thinking. */
  supportsThinking: boolean;
  /** Send Ollama's `think: true` flag so reasoning stays active even with tools attached. */
  ollamaThink: boolean;
}

const NO_TOOL_MODEL_RE =
  /\b(tinyllama|smollm|tinydolphin|moondream|llava|bakllava|minicpm-v|dolphin-phi|gemma:2b|gemma2:2b|deepseek-r1:1\.5b|qwen[0-9.]*:0\.5b|qwen[0-9.]*:1\.5b|nomic-embed|mxbai-embed|bge-)\b/i;

const MINIMAL_TOOL_MODEL_RE =
  /(?:[:\-_](?:[234](?:\.[0-9]+)?b|e[24]b)\b|\b(?:phi[- ]?[0-9.]*[- ]?mini|llama3\.2:3b|qwen2\.5:3b|qwen3:4b|gemma4:e[24]b)\b)/i;

const COMPACT_TOOL_MODEL_RE =
  /(?:[:\-_](?:[56789](?:\.[0-9]+)?b)\b|\b(?:mistral:latest|dolphin-mistral|llama3\.1:8b|qwen2\.5:7b|qwen2\.5-coder:7b|qwen3:8b|gemma2:9b|deepseek-r1:[78]b)\b)/i;

const STANDARD_TOOL_MODEL_RE =
  /(?:[:\-_](?:1[0-9]|2[0-9]|3[0-2])b\b|\b(?:haiku|gpt-3\.5|gpt-4o-mini|o1-mini|o3-mini|o4-mini|flash-lite|flash|deepseek-chat|qwen3(?:\.[0-9]+)?-flash|deepseek-v4(?:\.[0-9]+)?-flash|mistral-small)\b)/i;

const THINKING_MODEL_RE =
  /\b(qwen3|deepseek-r1|deepseek-reasoner|qwq|gemma4|o1\b|o3\b|o4\b|thinking|reasoner|claude-3\.7|claude-sonnet-4|claude-sonnet-5|claude-opus-4|claude-opus-5|gemini-2\.5|gemini-3)\b/i;

const OLLAMA_THINK_RE =
  /\b(qwen3|deepseek-r1|qwq|gemma4|thinking|reasoner|gpt-oss)\b/i;

const MINIMAL_DISALLOWED_CATEGORIES = ['media', 'crm', 'communication', 'vision'];
const MINIMAL_DISALLOWED_TOOLS = [
  'run_terminal_command',
  'run_code',
  'projects_batch_sweep',
  'create_automation',
  'update_automation',
  'delete_automation',
  'git_commit',
];

const COMPACT_DISALLOWED_TOOLS = [
  'media_storyboard_create',
  'media_storyboard_render',
  'media_rig_parts',
];

/**
 * Determine what tools and thinking capabilities a given model can safely handle.
 */
export function getModelCapabilityProfile(modelName: string, provider?: string): ModelCapabilityProfile {
  const raw = (modelName || '').trim();
  const n = raw.toLowerCase();
  const isCloud = Boolean(provider && provider !== 'ollama');

  const supportsThinking = THINKING_MODEL_RE.test(n);
  const ollamaThink = !isCloud && OLLAMA_THINK_RE.test(n);

  // 1. Models that cannot handle tool calling at all (vision-only, embeddings, sub-2.5B)
  if (!n || NO_TOOL_MODEL_RE.test(n)) {
    return {
      model: raw,
      tier: 'none',
      supportsTools: false,
      maxTools: 0,
      compactSchemas: true,
      disallowedCategories: ['*'],
      disallowedTools: [],
      supportsThinking,
      ollamaThink,
    };
  }

  // 2. Minimal (3B–4B local models): tiny safe set of simple low-arity tools
  if (!isCloud && MINIMAL_TOOL_MODEL_RE.test(n)) {
    return {
      model: raw,
      tier: 'minimal',
      supportsTools: true,
      maxTools: 6,
      compactSchemas: true,
      disallowedCategories: MINIMAL_DISALLOWED_CATEGORIES,
      disallowedTools: MINIMAL_DISALLOWED_TOOLS,
      supportsThinking,
      ollamaThink,
    };
  }

  // 3. Compact (7B–9B local models): capped at 16 compact schemas even in agentic mode
  if (!isCloud && COMPACT_TOOL_MODEL_RE.test(n)) {
    return {
      model: raw,
      tier: 'compact',
      supportsTools: true,
      maxTools: 16,
      compactSchemas: true,
      disallowedCategories: [],
      disallowedTools: COMPACT_DISALLOWED_TOOLS,
      supportsThinking,
      ollamaThink,
    };
  }

  // 4. Standard (12B–32B local or fast/mini/flash cloud models): up to 32 focused tools
  if (STANDARD_TOOL_MODEL_RE.test(n)) {
    return {
      model: raw,
      tier: 'standard',
      supportsTools: true,
      maxTools: 32,
      compactSchemas: false,
      disallowedCategories: [],
      disallowedTools: [],
      supportsThinking,
      ollamaThink,
    };
  }

  // 5. Full (frontier cloud models & 70B+ local models): full focused tool access
  return {
    model: raw,
    tier: 'full',
    supportsTools: true,
    maxTools: Number.POSITIVE_INFINITY,
    compactSchemas: false,
    disallowedCategories: [],
    disallowedTools: [],
    supportsThinking,
    ollamaThink,
  };
}
