import * as http from 'http';
import type { AddressInfo } from 'net';
import {
  buildProviderFailoverChain,
  isRetryableProviderError,
  type FailoverTarget,
} from '../../shared/llm-failover';
import {
  executeWithProviderFailover,
  FailoverExecutionError,
  inspectFailoverStatus,
} from '../llm-failover';
import { failoverToolDefs, failoverToolHandlers } from '../tools/failover';

jest.mock('../config-manager', () => ({
  getSettings: jest.fn(() => ({})),
}));

import { getSettings } from '../config-manager';

const mockedGetSettings = getSettings as jest.Mock;

describe('isRetryableProviderError', () => {
  test.each([
    ['HTTP 429 status object', { status: 429, message: 'Too Many Requests' }],
    ['HTTP 500 status object', { statusCode: 500, message: 'Server error' }],
    ['HTTP 502 nested response status', { response: { status: 502 } }],
    ['HTTP 503 message', new Error('Request failed with status 503 Service Unavailable')],
    ['HTTP 504 message', new Error('504 Gateway Timeout')],
    ['ECONNREFUSED code', Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' })],
    ['ETIMEDOUT code', Object.assign(new Error('network wait'), { code: 'ETIMEDOUT' })],
    ['ENOTFOUND code', Object.assign(new Error('dns lookup'), { code: 'ENOTFOUND' })],
    ['socket hang up', new Error('socket hang up')],
    ['rate limit text', new Error('Rate limit reached for requests')],
    ['overloaded text', new Error('The model is currently overloaded')],
    ['capacity text', new Error('Service is at capacity, try again shortly')],
    ['timeout text', new Error('Request timeout exceeded')],
    ['aborted due to timeout', new Error('The operation was aborted due to timeout')],
    [
      'AbortError caused by timeout',
      Object.assign(new Error('Request aborted due to timeout after 15000ms'), {
        name: 'AbortError',
      }),
    ],
  ])('returns true for retryable error: %s', (_label, err) => {
    expect(isRetryableProviderError(err)).toBe(true);
  });

  test.each([
    ['explicit AbortError', Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })],
    ['cancelled by user', new Error('Stream cancelled by user')],
    ['canceled by user', new Error('Request canceled by user')],
    ['HTTP 401 status object', { status: 401, message: 'Unauthorized' }],
    ['HTTP 403 status object', { statusCode: 403, message: 'Forbidden' }],
    ['HTTP 401 message', new Error('Request failed with status code 401')],
    ['HTTP 403 message', new Error('403 Forbidden: access denied')],
    ['invalid api key', new Error('Invalid API key provided')],
    ['unauthorized text', new Error('Unauthorized request to provider')],
    ['400 bad request', { status: 400, message: 'Malformed request body' }],
    ['null error', null],
    ['undefined error', undefined],
  ])('returns false for non-retryable error: %s', (_label, err) => {
    expect(isRetryableProviderError(err)).toBe(false);
  });
});

describe('buildProviderFailoverChain', () => {
  test('orders cloud primary -> secondary backup clouds -> local Ollama fallback', () => {
    const chain = buildProviderFailoverChain(
      {
        useCustomLLM: true,
        customLLM: {
          name: 'OpenAI',
          provider: 'openai',
          model: 'gpt-4o',
          apiUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-openai-primary',
          enabled: true,
        },
        geminiApiKey: 'AIza-backup-key',
        openrouterApiKey: 'sk-or-backup',
        anthropicApiKey: 'sk-ant-backup',
        groqApiKey: 'gsk-backup',
        chatModel: 'qwen2.5:14b',
      },
      {
        ollamaReachable: true,
        ollamaModels: ['nomic-embed-text:latest', 'qwen2.5:14b', 'llama3.2:latest'],
      },
    );

    expect(chain.map((t) => t.provider)).toEqual([
      'openai',
      'google-ai-studio',
      'openrouter',
      'anthropic',
      'groq',
      'ollama',
    ]);
    expect(chain.map((t) => t.priority)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(chain[0]).toMatchObject({
      kind: 'custom-cloud',
      provider: 'openai',
      model: 'gpt-4o',
      priority: 1,
    });
    expect(chain[chain.length - 1]).toMatchObject({
      kind: 'ollama-local',
      provider: 'ollama',
      model: 'qwen2.5:14b',
      priority: 6,
    });
  });

  test('prefers qwen/llama/gemma local model and skips embedding models when chatModel is not installed', () => {
    const chain = buildProviderFailoverChain(
      {
        useCustomLLM: true,
        customLLM: {
          name: 'OpenRouter',
          provider: 'openrouter',
          model: 'auto',
          apiUrl: 'https://openrouter.ai/api/v1',
          enabled: true,
        },
        openrouterApiKey: 'sk-or-primary',
        chatModel: 'missing-model:latest',
      },
      {
        ollamaReachable: true,
        ollamaModels: ['nomic-embed-text:latest', 'mistral:7b', 'gemma3:4b', 'qwen2.5:7b'],
      },
    );

    expect(chain).toHaveLength(2);
    expect(chain[0].provider).toBe('openrouter');
    expect(chain[1]).toMatchObject({
      kind: 'ollama-local',
      provider: 'ollama',
      model: 'qwen2.5:7b',
    });
  });

  test('orders local Ollama primary -> configured cloud backups', () => {
    const chain = buildProviderFailoverChain(
      {
        useCustomLLM: false,
        chatModel: 'llama3.2:3b',
        geminiApiKey: 'AIza-backup',
        groqApiKey: 'gsk-backup',
      },
      {
        ollamaReachable: true,
        ollamaModels: ['llama3.2:3b'],
      },
    );

    expect(chain.map((t) => ({ kind: t.kind, provider: t.provider, model: t.model }))).toEqual([
      { kind: 'ollama-local', provider: 'ollama', model: 'llama3.2:3b' },
      { kind: 'custom-cloud', provider: 'google-ai-studio', model: 'gemini-2.5-flash' },
      { kind: 'custom-cloud', provider: 'groq', model: 'llama-3.3-70b-versatile' },
    ]);
    expect(chain.map((t) => t.priority)).toEqual([1, 2, 3]);
  });

  test('deduplicates primary cloud provider against legacy keys and providerApiKeys', () => {
    const chain = buildProviderFailoverChain(
      {
        useCustomLLM: true,
        customLLM: {
          name: 'Google Gemini',
          provider: 'google-gemini',
          model: 'gemini-2.5-pro',
          apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
          apiKey: 'AIza-same-key',
          enabled: true,
        },
        geminiApiKey: 'AIza-same-key',
        openaiApiKey: 'sk-openai',
        providerApiKeys: {
          'google-ai-studio': 'AIza-same-key',
          'google-gemini': 'AIza-same-key',
          openai: 'sk-openai',
        },
      },
      {
        ollamaReachable: false,
        ollamaModels: [],
      },
    );

    expect(chain).toHaveLength(2);
    expect(chain[0]).toMatchObject({
      provider: 'google-gemini',
      model: 'gemini-2.5-pro',
      priority: 1,
    });
    expect(chain[1]).toMatchObject({
      provider: 'openai',
      priority: 2,
    });
  });

  test('supports subscription CLI primary plus backup CLI and local Ollama', () => {
    const chain = buildProviderFailoverChain(
      {
        useCustomLLM: true,
        customLLM: {
          name: 'Claude Code',
          provider: 'claude-code',
          model: 'sonnet',
          apiUrl: '',
          enabled: true,
        },
      },
      {
        activeCliProviders: ['claude-code', 'codex'],
        ollamaReachable: true,
        ollamaModels: ['llama3.1:8b'],
      },
    );

    expect(chain.map((t) => ({ kind: t.kind, provider: t.provider }))).toEqual([
      { kind: 'subscription-cli', provider: 'claude-code' },
      { kind: 'subscription-cli', provider: 'codex' },
      { kind: 'ollama-local', provider: 'ollama' },
    ]);
  });

  test('omits local Ollama fallback when Ollama is unreachable or has no models', () => {
    const chain = buildProviderFailoverChain(
      {
        useCustomLLM: true,
        customLLM: {
          name: 'Groq',
          provider: 'groq',
          model: 'llama-3.3-70b-versatile',
          apiUrl: 'https://api.groq.com/openai/v1',
          enabled: true,
        },
        groqApiKey: 'gsk-primary',
      },
      {
        ollamaReachable: false,
        ollamaModels: ['qwen2.5:7b'],
      },
    );

    expect(chain).toHaveLength(1);
    expect(chain[0].provider).toBe('groq');
  });
});

describe('executeWithProviderFailover', () => {
  const sampleTargets: FailoverTarget[] = [
    {
      id: 'custom-cloud:openai:gpt-4o',
      kind: 'custom-cloud',
      label: 'OpenAI (gpt-4o)',
      provider: 'openai',
      model: 'gpt-4o',
      priority: 1,
      reason: 'Primary',
    },
    {
      id: 'custom-cloud:google-ai-studio:gemini-2.5-flash',
      kind: 'custom-cloud',
      label: 'Google Gemini (gemini-2.5-flash)',
      provider: 'google-ai-studio',
      model: 'gemini-2.5-flash',
      priority: 2,
      reason: 'Backup cloud',
    },
    {
      id: 'ollama-local:ollama:qwen2.5:7b',
      kind: 'ollama-local',
      label: 'Ollama Local (qwen2.5:7b)',
      provider: 'ollama',
      model: 'qwen2.5:7b',
      priority: 3,
      reason: 'Local fallback',
    },
  ];

  test('returns directly without failover when primary succeeds', async () => {
    const runner = jest.fn(async (target: FailoverTarget) => `ok:${target.provider}`);
    const result = await executeWithProviderFailover(sampleTargets, runner);

    expect(result.value).toBe('ok:openai');
    expect(result.summary.failedOver).toBe(false);
    expect(result.summary.fallbackFrom).toBeUndefined();
    expect(result.summary.usedTarget.id).toBe(sampleTargets[0].id);
    expect(result.summary.attempts).toHaveLength(1);
    expect(result.summary.attempts[0]).toMatchObject({
      targetId: sampleTargets[0].id,
      ok: true,
    });
    expect(runner).toHaveBeenCalledTimes(1);
  });

  test('fails over cleanly when primary hits HTTP 429 and backup succeeds', async () => {
    const runner = jest.fn(async (target: FailoverTarget) => {
      if (target.provider === 'openai') {
        throw Object.assign(new Error('429 Too Many Requests: rate limit exceeded'), { status: 429 });
      }
      return `reply-from-${target.provider}`;
    });

    const result = await executeWithProviderFailover(sampleTargets, runner);

    expect(result.value).toBe('reply-from-google-ai-studio');
    expect(result.summary.failedOver).toBe(true);
    expect(result.summary.fallbackFrom).toBe('OpenAI (gpt-4o)');
    expect(result.summary.usedTarget.provider).toBe('google-ai-studio');
    expect(result.summary.attempts).toHaveLength(2);
    expect(result.summary.attempts[0]).toMatchObject({
      targetId: sampleTargets[0].id,
      ok: false,
      retryable: true,
    });
    expect(result.summary.attempts[1]).toMatchObject({
      targetId: sampleTargets[1].id,
      ok: true,
    });
    expect(runner).toHaveBeenCalledTimes(2);
  });

  test('triggers speed-guard timeout and fails over to the next healthy target', async () => {
    const runner = jest.fn((target: FailoverTarget) => {
      if (target.provider === 'openai') {
        return new Promise<string>((resolve) => {
          const t = setTimeout(() => resolve('too-late'), 500);
          if (typeof t.unref === 'function') t.unref();
        });
      }
      return Promise.resolve(`fast-${target.provider}`);
    });

    const result = await executeWithProviderFailover(sampleTargets, runner, { timeoutMs: 40 });

    expect(result.value).toBe('fast-google-ai-studio');
    expect(result.summary.failedOver).toBe(true);
    expect(result.summary.fallbackFrom).toBe('OpenAI (gpt-4o)');
    expect(result.summary.attempts[0].error).toMatch(/aborted due to timeout/i);
    expect(result.summary.attempts[0].retryable).toBe(true);
  });

  test('stops immediately on non-retryable 401 auth error without failing over', async () => {
    const runner = jest.fn(async () => {
      throw Object.assign(new Error('401 Unauthorized: invalid API key'), { status: 401 });
    });

    await expect(executeWithProviderFailover(sampleTargets, runner)).rejects.toThrow(/401|invalid API key/i);
    expect(runner).toHaveBeenCalledTimes(1);
  });

  test('stops immediately on explicit user abort without failing over', async () => {
    const runner = jest.fn(async () => {
      const err = new Error('cancelled by user');
      err.name = 'AbortError';
      throw err;
    });

    await expect(executeWithProviderFailover(sampleTargets, runner)).rejects.toThrow(
      /cancelled by user/i,
    );
    expect(runner).toHaveBeenCalledTimes(1);
  });

  test('throws a clear aggregated error when every target fails with retryable errors', async () => {
    const runner = jest.fn(async (target: FailoverTarget) => {
      if (target.provider === 'openai') throw new Error('429 rate limit');
      if (target.provider === 'google-ai-studio') throw new Error('503 service unavailable');
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    });

    let caught: unknown;
    try {
      await executeWithProviderFailover(sampleTargets, runner);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(FailoverExecutionError);
    const failErr = caught as FailoverExecutionError;
    expect(failErr.message).toMatch(/All 3 AI provider\(s\) failed/i);
    expect(failErr.message).toContain('OpenAI (gpt-4o)');
    expect(failErr.message).toContain('Google Gemini (gemini-2.5-flash)');
    expect(failErr.message).toContain('Ollama Local (qwen2.5:7b)');
    expect(failErr.attempts).toHaveLength(3);
    expect(runner).toHaveBeenCalledTimes(3);
  });

  test('throws clearly when targets list is empty', async () => {
    await expect(executeWithProviderFailover([], async () => 'x')).rejects.toThrow(
      /No AI providers/i,
    );
  });
});

describe('inspectFailoverStatus & ai_failover_status tool', () => {
  let mockServer: http.Server;
  let mockBaseUrl: string;

  beforeAll(async () => {
    mockServer = http.createServer((req, res) => {
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [{ name: 'qwen2.5:7b' }, { name: 'llama3.2:latest' }],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = mockServer.address() as AddressInfo;
    mockBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  });

  beforeEach(() => {
    mockedGetSettings.mockReset();
  });

  test('inspectFailoverStatus probes local Ollama /api/tags and returns healthy chain', async () => {
    const status = await inspectFailoverStatus({
      ollamaUrl: mockBaseUrl,
      useCustomLLM: true,
      customLLM: {
        name: 'Anthropic',
        provider: 'anthropic',
        model: 'claude-sonnet-5',
        apiUrl: 'https://api.anthropic.com/v1',
        enabled: true,
      },
      anthropicApiKey: 'sk-ant-test',
      geminiApiKey: 'AIza-backup',
    });

    expect(status.ollamaReachable).toBe(true);
    expect(status.ollamaModels).toEqual(['qwen2.5:7b', 'llama3.2:latest']);
    expect(status.chain.map((t) => t.provider)).toEqual([
      'anthropic',
      'google-ai-studio',
      'ollama',
    ]);
    expect(status.healthyCount).toBe(3);
  });

  test('inspectFailoverStatus handles unreachable Ollama gracefully', async () => {
    const status = await inspectFailoverStatus(
      {
        ollamaUrl: 'http://127.0.0.1:1',
        useCustomLLM: false,
        chatModel: 'qwen2.5:7b',
        geminiApiKey: 'AIza-backup',
      },
      { timeoutMs: 300 },
    );

    expect(status.ollamaReachable).toBe(false);
    expect(status.ollamaModels).toEqual([]);
    expect(status.chain.map((t) => t.provider)).toEqual(['ollama', 'google-ai-studio']);
    // Only the cloud backup is healthy since local Ollama is unreachable.
    expect(status.healthyCount).toBe(1);
  });

  test('exposes ai_failover_status definition in system category without confirmation', () => {
    expect(failoverToolDefs).toHaveLength(1);
    expect(failoverToolDefs[0]).toMatchObject({
      name: 'ai_failover_status',
      category: 'system',
      requiresConfirmation: false,
    });
    expect(typeof failoverToolHandlers.ai_failover_status).toBe('function');
  });

  test('ai_failover_status tool handler reports primary provider and fallback chain', async () => {
    mockedGetSettings.mockReturnValue({
      useCustomLLM: true,
      customLLM: {
        name: 'OpenAI',
        provider: 'openai',
        model: 'gpt-4o',
        apiUrl: 'https://api.openai.com/v1',
        enabled: true,
      },
      openaiApiKey: 'sk-openai-live',
      groqApiKey: 'gsk-backup-live',
    });

    const response = await failoverToolHandlers.ai_failover_status(
      { ollama_url: mockBaseUrl },
      { executionId: 'test-exec-1' },
    );

    expect(response.success).toBe(true);
    expect(response.result.primary).toMatchObject({
      provider: 'openai',
      model: 'gpt-4o',
      priority: 1,
    });
    expect(response.result.fallbacks.map((t: FailoverTarget) => t.provider)).toEqual([
      'groq',
      'ollama',
    ]);
    expect(response.result.ollamaReachable).toBe(true);
    expect(response.result.ollamaModels).toEqual(['qwen2.5:7b', 'llama3.2:latest']);
    expect(response.result.healthyCount).toBe(3);
    expect(response.result.summary).toContain('Primary AI provider: OpenAI (gpt-4o)');
    expect(response.result.summary).toContain('Groq');
    expect(response.result.summary).toContain('Ollama Local (qwen2.5:7b)');
  });
});
