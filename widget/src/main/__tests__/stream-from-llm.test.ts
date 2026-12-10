/**
 * stream-from-llm.test.ts
 *
 * Tests for the streamFromLLM function — the top-level entry point that
 * routes streaming requests to the correct backend (Custom LLM, Code API,
 * or Ollama) based on settings.
 *
 * Coverage targets:
 *   ① Default path → delegates to streamFromOllamaWithTools
 *   ② Custom LLM path (valid config, no images)
 *   ③ Custom LLM path falls back to Ollama for image attachments
 *   ④ Custom LLM with invalid config silently falls back to Ollama
 *   ⑤ Code API path (coding query + codeApiKey configured)
 *   ⑥ Code API skipped when codeApiKey missing
 *   ⑦ Cancel handle returned by each path
 */

// ── Mock Electron ────────────────────────────────────────────────────────────
jest.mock('electron', () => ({
  ipcMain: { on: jest.fn(), handle: jest.fn() },
  BrowserWindow: jest.fn(),
  app: { getPath: jest.fn(() => '/mock'), isPackaged: false },
  dialog: { showMessageBox: jest.fn(), showOpenDialog: jest.fn() },
  shell: { openExternal: jest.fn(), openPath: jest.fn() },
  nativeTheme: { themeSource: 'system' },
}));

jest.mock('axios');

// ── Mock config-manager (mutable settings) ───────────────────────────────────
const mockSettings: Record<string, any> = {
  chatModel: 'llama3.2:3b',
  n8nUrl: 'http://localhost:5678',
  ollamaUrl: 'http://127.0.0.1:11434',
  theme: 'system',
  alwaysOnTop: false,
  globalHotkey: '',
  confirmDangerousActions: false,
  saveConversationHistory: false,
  hideOnBlur: false,
};
jest.mock('../config-manager', () => ({
  getSettings: jest.fn(() => mockSettings),
  saveSettings: jest.fn(),
}));

// ── Mock memory-manager ──────────────────────────────────────────────────────
jest.mock('../memory-manager', () => ({
  MemoryManager: {
    getConversation: jest.fn(() => null),
    saveConversation: jest.fn(),
    createNewConversation: jest.fn(),
    addMessageToConversation: jest.fn(),
  },
}));

// ── Mock custom-llm-client ───────────────────────────────────────────────────
const mockStreamFromCustomLLM = jest.fn();
const mockValidateCustomLLMConfig = jest.fn();
jest.mock('../custom-llm-client', () => ({
  streamFromCustomLLM: (...args: any[]) => mockStreamFromCustomLLM(...args),
  validateCustomLLMConfig: (...args: any[]) => mockValidateCustomLLMConfig(...args),
  PROVIDER_API_URLS: {
    openai: 'https://api.openai.com/v1',
    anthropic: 'https://api.anthropic.com/v1',
    openrouter: 'https://openrouter.ai/api/v1',
    groq: 'https://api.groq.com/openai/v1',
    deepseek: 'https://api.deepseek.com/v1',
    'google-ai-studio': 'https://generativelanguage.googleapis.com/v1beta/openai',
    'google-gemini': 'https://generativelanguage.googleapis.com/v1beta',
    huggingface: 'https://api-inference.huggingface.co/v1',
    cerebras: 'https://api.cerebras.ai/v1',
    sambanova: 'https://api.sambanova.ai/v1',
    together: 'https://api.together.xyz/v1',
  },
}));

// ── Mock tools ───────────────────────────────────────────────────────────────
jest.mock('../tools', () => ({
  initializeTools: jest.fn(),
  getSmallModelTools: jest.fn(() => []),
  getFocusedOllamaTools: jest.fn(() => []),
  getFocusedToolDefinitions: jest.fn(() => [{ type: 'function', function: { name: 'test_tool', parameters: {} } }]),
  getAllToolDefinitions: jest.fn(() => [{ type: 'function', function: { name: 'test_tool', parameters: {} } }]),
  executeToolBatch: jest.fn(() => Promise.resolve([{ result: { text: '' } }])),
}));

// ── Import after all mocks ──────────────────────────────────────────────────
import { addToHistory, clearHistory, streamFromLLM, streamFromOllamaWithTools } from '../message-router';
import axios from 'axios';
import { executeToolBatch } from '../tools';
import { MemoryManager } from '../memory-manager';

function callbacks() {
  return {
    onChunk: jest.fn(),
    onToolCall: jest.fn(),
    onToolResult: jest.fn(),
    onEnd: jest.fn(),
    onError: jest.fn(),
  };
}

function resetSettings() {
  // Remove all custom keys, reset to base settings
  for (const key of Object.keys(mockSettings)) {
    if (!['chatModel', 'n8nUrl', 'ollamaUrl', 'theme', 'alwaysOnTop',
           'globalHotkey', 'confirmDangerousActions', 'saveConversationHistory',
           'hideOnBlur'].includes(key)) {
      delete mockSettings[key];
    }
  }
  mockSettings.chatModel = 'llama3.2:3b';
}

// ═══════════════════════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════════════════════

beforeEach(() => {
  jest.clearAllMocks();
  (executeToolBatch as jest.Mock).mockReset().mockResolvedValue([{ result: { text: '' } }]);
  mockStreamFromCustomLLM.mockReset();
  resetSettings();
  mockValidateCustomLLMConfig.mockReturnValue({ valid: false, error: 'not configured' });
});

describe('streamFromLLM', () => {
  test('Ollama sends the current appended turn once, preserving an earlier identical completed exchange', async () => {
    const id = 'current-turn-ollama'; const prompt = 'Explain this repeated prompt';
    clearHistory(id);
    addToHistory(id, 'user', prompt); addToHistory(id, 'assistant', 'Earlier answer'); addToHistory(id, 'user', prompt);
    (axios.post as jest.Mock).mockRejectedValueOnce(new Error('fixture transport stops after capturing the request'));
    const cbs = callbacks();
    await streamFromOllamaWithTools(prompt, undefined, id, cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      undefined, undefined, { currentUserInHistory: true });
    const messages = (axios.post as jest.Mock).mock.calls.find(call => String(call[0]).endsWith('/api/chat'))?.[1].messages;
    expect(messages.filter((message: any) => message.role !== 'system')).toEqual([
      { role: 'user', content: prompt }, { role: 'assistant', content: 'Earlier answer' }, { role: 'user', content: prompt },
    ]);
    clearHistory(id);
  });

  test('cloud receives only prior history when the current turn is already appended', async () => {
    const id = 'current-turn-cloud'; const prompt = 'Explain this repeated prompt'; clearHistory(id);
    mockSettings.customLLM = { apiUrl: 'https://api.example.com/v1', apiKey: 'fixture', provider: 'openai', model: 'fixture', enabled: true };
    mockValidateCustomLLMConfig.mockReturnValue({ valid: true });
    addToHistory(id, 'user', prompt); addToHistory(id, 'assistant', 'Earlier answer'); addToHistory(id, 'user', prompt);
    const cbs = callbacks();
    await streamFromLLM(prompt, undefined, id, cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      undefined, undefined, { currentUserInHistory: true });
    expect(mockStreamFromCustomLLM.mock.calls[0][0]).toBe(prompt);
    expect(mockStreamFromCustomLLM.mock.calls[0][1]).toEqual([
      { role: 'user', content: prompt }, { role: 'assistant', content: 'Earlier answer' },
    ]);
    clearHistory(id);
  });
  // ── Default → Ollama ─────────────────────────────────────────────────────
  describe('default Ollama path', () => {
    test('returns a cancel handle', async () => {
      const cbs = callbacks();
      const handle = await streamFromLLM(
        'hello world', undefined, 'conv-1',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      expect(handle).toBeDefined();
      expect(typeof handle.cancel).toBe('function');
    });

    test('no custom LLM or code API ⇒ no call to streamFromCustomLLM', async () => {
      const cbs = callbacks();
      await streamFromLLM(
        'hello', undefined, 'conv-2',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      expect(mockStreamFromCustomLLM).not.toHaveBeenCalled();
    });
  });

  // ── Custom LLM path ──────────────────────────────────────────────────────
  describe('custom LLM path', () => {
    beforeEach(() => {
      mockSettings.useCustomLLM = true;
      mockSettings.customLLM = {
        name: 'Test Cloud',
        apiUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        provider: 'openai',
        model: 'gpt-4o',
        enabled: true,
      };
      mockValidateCustomLLMConfig.mockReturnValue({ valid: true });
    });

    test('valid config ⇒ delegates to streamFromCustomLLM', async () => {
      const cbs = callbacks();
      const handle = await streamFromLLM(
        'explain closures', undefined, 'conv-3',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      expect(mockStreamFromCustomLLM).toHaveBeenCalledTimes(1);
      expect(typeof handle.cancel).toBe('function');
    });

    test.each([true, false])('cloud history omits only the explicitly recorded current turn (marker=%s)', async currentUserInHistory => {
      const conversationId = 'cloud-current-turn';
      const prompt = 'explain closures';
      clearHistory(conversationId);
      addToHistory(conversationId, 'user', prompt);
      addToHistory(conversationId, 'assistant', 'An earlier explanation.');
      addToHistory(conversationId, 'user', prompt);
      const cbs = callbacks();
      await streamFromLLM(prompt, undefined, conversationId,
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
        undefined, undefined, { currentUserInHistory });
      const history = mockStreamFromCustomLLM.mock.calls[0][1];
      expect(history.map((message: any) => message.content)).toEqual(currentUserInHistory
        ? [prompt, 'An earlier explanation.']
        : [prompt, 'An earlier explanation.', prompt]);
      expect(mockStreamFromCustomLLM.mock.calls[0][0]).toBe(prompt);
      clearHistory(conversationId);
    });

    test('plain greeting does not give an unoffered tool call an execution callback', async () => {
      mockStreamFromCustomLLM.mockImplementationOnce(async (...args: any[]) => {
        args[9]?.({ name: 'read_file', arguments: { path: 'unrequested.txt' } });
        args[5]();
        return { cancel: jest.fn() };
      });
      const cbs = callbacks();
      await streamFromLLM('hello', undefined, 'conv-no-offered-tools',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError);
      const args = mockStreamFromCustomLLM.mock.calls[0];
      expect(args[8]).toBeUndefined();
      expect(args[9]).toBeUndefined();
      expect(cbs.onToolCall).not.toHaveBeenCalled();
      expect(cbs.onToolResult).not.toHaveBeenCalled();
      expect(cbs.onEnd).toHaveBeenCalledTimes(1);
    });

    test('image attachment ⇒ sends images to cloud LLM', async () => {
      const cbs = callbacks();
      const images = [{ data: 'base64data', mimeType: 'image/png' }];
      const handle = await streamFromLLM(
        'describe this image', images as any, 'conv-4',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      // Cloud vision: should delegate to custom LLM with image data
      expect(mockStreamFromCustomLLM).toHaveBeenCalledTimes(1);
      const callArgs = mockStreamFromCustomLLM.mock.calls[0];
      // Last arg is imageData array
      expect(callArgs[callArgs.length - 1]).toEqual([{ base64: 'base64data', mimeType: 'image/png' }]);
      expect(typeof handle.cancel).toBe('function');
    });

    test('invalid config ⇒ silently falls back to Ollama', async () => {
      mockValidateCustomLLMConfig.mockReturnValue({ valid: false, error: 'missing apiKey' });
      const cbs = callbacks();
      await streamFromLLM(
        'hello', undefined, 'conv-5',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      expect(mockStreamFromCustomLLM).not.toHaveBeenCalled();
    });

    test('cancel() aborts the AbortController', async () => {
      const cbs = callbacks();
      const handle = await streamFromLLM(
        'tell me a story', undefined, 'conv-6',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      // The signal passed to streamFromCustomLLM should be an AbortSignal
      const callArgs = mockStreamFromCustomLLM.mock.calls[0];
      const signal = callArgs[7]; // 8th argument is the signal
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal.aborted).toBe(false);
      handle.cancel();
      expect(signal.aborted).toBe(true);
    });

    test('multiple custom tool calls yield one complete followup and one terminal end', async () => {
      (executeToolBatch as jest.Mock).mockImplementation(async (calls: any[]) =>
        calls[0]?.name === 'read_file'
          ? [{ success: true, result: 'A' }, { success: true, result: 'B' }]
          : [{ result: { text: '' } }]);
      mockStreamFromCustomLLM.mockImplementationOnce((...args: any[]) => {
        args[4]('Checking files.');
        args[9]({ id: 'a', name: 'read_file', arguments: { path: 'a' } });
        args[9]({ id: 'b', name: 'read_file', arguments: { path: 'b' } });
        void args[5]();
        return Promise.resolve({ cancel: jest.fn() });
      }).mockImplementationOnce((...args: any[]) => {
        args[4]('Summary'); args[5]();
        return Promise.resolve({ cancel: jest.fn() });
      });
      const cbs = callbacks();
      await streamFromLLM('read both files', undefined, 'conv-custom-batch',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError);
      await new Promise<void>(resolve => setImmediate(resolve));
      const fileBatches = (executeToolBatch as jest.Mock).mock.calls.filter(([calls]) => calls[0]?.name === 'read_file');
      expect(fileBatches).toHaveLength(1);
      expect(fileBatches[0][0]).toEqual([
        { name: 'read_file', arguments: { path: 'a' } },
        { name: 'read_file', arguments: { path: 'b' } },
      ]);
      expect(mockStreamFromCustomLLM).toHaveBeenCalledTimes(2);
      const followup = mockStreamFromCustomLLM.mock.calls[1][1];
      expect(followup.filter((row: any) => row.role === 'tool')).toEqual([
        { role: 'tool', content: JSON.stringify({ success: true, result: 'A' }), tool_call_id: 'a' },
        { role: 'tool', content: JSON.stringify({ success: true, result: 'B' }), tool_call_id: 'b' },
      ]);
      expect(cbs.onEnd).toHaveBeenCalledTimes(1);
      expect(cbs.onError).not.toHaveBeenCalled();
    });

    test('inline chat guidelines override saved guidelines and survive custom tool synthesis', async () => {
      mockSettings.chatGuidelines = 'Use short paragraphs.';
      (MemoryManager.getConversation as jest.Mock).mockReturnValueOnce({ systemPrompt: 'Use a pirate voice.' });
      (executeToolBatch as jest.Mock).mockImplementation(async (calls: any[]) =>
        calls[0]?.name === 'read_file' ? [{ success: true, result: 'read' }] : []);
      mockStreamFromCustomLLM.mockImplementationOnce((...args: any[]) => {
        args[9]({ id: 'a', name: 'read_file', arguments: {} }); void args[5]();
        return Promise.resolve({ cancel: jest.fn() });
      }).mockImplementationOnce((...args: any[]) => {
        args[5](); return Promise.resolve({ cancel: jest.fn() });
      });
      const cbs = callbacks();
      await streamFromLLM('read my file', undefined, 'cloud-inline-guidelines',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError, undefined, undefined,
        { conversationPrompt: 'Answer in te reo Māori.' });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(mockStreamFromCustomLLM).toHaveBeenCalledTimes(2);
      expect(mockStreamFromCustomLLM.mock.calls[1][1]).toContainEqual({
        role: 'tool', content: JSON.stringify({ success: true, result: 'read' }), tool_call_id: 'a',
      });
      for (const call of mockStreamFromCustomLLM.mock.calls) {
        expect(call[3]).toContain('## User Guidelines\nUse short paragraphs.\n\nAnswer in te reo Māori.');
        expect(call[3]).not.toContain('Use a pirate voice.');
      }
    });

    test('saved per-chat guidelines are used when no inline prompt is supplied', async () => {
      (MemoryManager.getConversation as jest.Mock).mockReturnValueOnce({ systemPrompt: 'Answer as a teacher.' });
      const cbs = callbacks();
      await streamFromLLM('explain rainbows', undefined, 'cloud-saved-guidelines',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError);
      expect(mockStreamFromCustomLLM.mock.calls[0][3]).toContain('## User Guidelines\nAnswer as a teacher.');
    });

    test('a cloud stream error after visible text surfaces without mixing in a local reply', async () => {
      mockStreamFromCustomLLM.mockImplementationOnce((...args: any[]) => {
        args[4]('Partial reply');
        args[6](new Error('Connection interrupted'));
        args[4]('late'); args[5]();
        return Promise.resolve({ cancel: jest.fn() });
      });
      const cbs = callbacks();
      await streamFromLLM('explain closures', undefined, 'conv-custom-partial',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError);
      expect(cbs.onChunk.mock.calls.flat()).toEqual(['Partial reply']);
      expect(cbs.onError).toHaveBeenCalledTimes(1);
      expect(cbs.onEnd).not.toHaveBeenCalled();
    });

    test('429 from custom LLM surfaces the cloud error instead of falling back to Ollama', async () => {
      mockStreamFromCustomLLM.mockImplementationOnce((
        _message: string,
        _history: any,
        _config: any,
        _systemPrompt: string,
        _onChunk: (text: string) => void,
        _onEnd: () => void,
        onError: (err: any) => void,
      ) => {
        onError(new Error('Request failed with status code 429'));
        return Promise.resolve({ cancel: jest.fn() });
      });

      const cbs = callbacks();
      await streamFromLLM(
        'explain closures', undefined, 'conv-429',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );

      expect(cbs.onError).toHaveBeenCalledTimes(1);
      expect(cbs.onError.mock.calls[0][0].message).toContain('Cloud API error (OPENAI gpt-4o): Request failed with status code 429');
      expect(cbs.onChunk).not.toHaveBeenCalledWith(expect.stringContaining('Falling back to local model'));
    });

    test('429 from primary cloud hops to configured secondary cloud backup before failing', async () => {
      mockSettings.providerApiKeys = { openrouter: 'sk-or-backup-test' };
      mockStreamFromCustomLLM
        .mockImplementationOnce((
          _message: string,
          _history: any,
          _config: any,
          _systemPrompt: string,
          _onChunk: (text: string) => void,
          _onEnd: () => void,
          onError: (err: any) => void,
        ) => {
          onError(new Error('Request failed with status code 429'));
          return Promise.resolve({ cancel: jest.fn() });
        })
        .mockImplementationOnce((
          _message: string,
          _history: any,
          config: any,
          _systemPrompt: string,
          onChunk: (text: string) => void,
          onEnd: () => void,
        ) => {
          onChunk(`Backup answered via ${config.provider}`);
          onEnd();
          return Promise.resolve({ cancel: jest.fn() });
        });

      const cbs = callbacks();
      const onMeta = jest.fn();
      await streamFromLLM(
        'explain closures', undefined, 'conv-429-failover',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
        undefined, undefined, undefined, onMeta,
      );

      expect(mockStreamFromCustomLLM).toHaveBeenCalledTimes(2);
      expect(mockStreamFromCustomLLM.mock.calls[1][2].provider).toBe('openrouter');
      expect(mockStreamFromCustomLLM.mock.calls[1][2].apiKey).toBe('sk-or-backup-test');
      expect(cbs.onError).not.toHaveBeenCalled();
      expect(cbs.onEnd).toHaveBeenCalledTimes(1);
      expect(cbs.onChunk.mock.calls.flat().join('')).toContain('Backup answered via openrouter');
      expect(onMeta.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    test('401 Unauthorized from primary cloud surfaces immediately even when a backup key exists', async () => {
      mockSettings.providerApiKeys = { openrouter: 'sk-or-backup-test' };
      mockStreamFromCustomLLM.mockImplementationOnce((
        _message: string,
        _history: any,
        _config: any,
        _systemPrompt: string,
        _onChunk: (text: string) => void,
        _onEnd: () => void,
        onError: (err: any) => void,
      ) => {
        onError(new Error('Request failed with status code 401 Unauthorized'));
        return Promise.resolve({ cancel: jest.fn() });
      });

      const cbs = callbacks();
      await streamFromLLM(
        'explain closures', undefined, 'conv-401-no-hop',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );

      expect(mockStreamFromCustomLLM).toHaveBeenCalledTimes(1);
      expect(cbs.onError).toHaveBeenCalledTimes(1);
      expect(cbs.onError.mock.calls[0][0].message).toContain('401 Unauthorized');
    });
  });

  // ── Code API path ────────────────────────────────────────────────────────
  describe('code API path', () => {
    beforeEach(() => {
      // No custom LLM — validation will fail
      mockValidateCustomLLMConfig.mockReturnValue({ valid: false, error: 'not configured' });
      mockSettings.useCustomLLM = true;
      mockSettings.codeApiKey = 'sk-code-test';
      mockSettings.codeApiProvider = 'openai';
      mockSettings.codeModel = 'gpt-4o';
    });

    test('coding API prompt retains inline per-chat guidelines', async () => {
      mockValidateCustomLLMConfig.mockReturnValue({ valid: true });
      const cbs = callbacks();
      await streamFromLLM('write a python function to sort a list', undefined, 'code-inline-guidelines',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError, undefined, undefined,
        { conversationPrompt: 'Explain every line for a beginner.' });
      expect(mockStreamFromCustomLLM.mock.calls[0][3]).toContain('## User Guidelines\nExplain every line for a beginner.');
    });

    test('coding query with codeApiKey ⇒ routes to custom LLM (code config)', async () => {
      // useCustomLLM is falsy so only the code-API validation call happens
      mockValidateCustomLLMConfig.mockReturnValue({ valid: true });
      const cbs = callbacks();
      const handle = await streamFromLLM(
        'write a python function to sort a list', undefined, 'conv-7',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      expect(mockValidateCustomLLMConfig).toHaveBeenCalledTimes(1);
      expect(mockStreamFromCustomLLM).toHaveBeenCalledTimes(1);
      expect(typeof handle.cancel).toBe('function');
    });

    test('non-coding query ⇒ skips code API, uses Ollama', async () => {
      const cbs = callbacks();
      await streamFromLLM(
        'hello how are you', undefined, 'conv-8',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      // Only one validation call (the useCustomLLM check path — but useCustomLLM is falsy)
      expect(mockStreamFromCustomLLM).not.toHaveBeenCalled();
    });

    test('coding query with images ⇒ skips code API, uses Ollama', async () => {
      mockValidateCustomLLMConfig.mockReturnValue({ valid: false, error: 'not configured' });
      const cbs = callbacks();
      const images = [{ data: 'base64', mimeType: 'image/png' }];
      await streamFromLLM(
        'write a typescript class', images as any, 'conv-9',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      expect(mockStreamFromCustomLLM).not.toHaveBeenCalled();
    });

    test('missing codeApiKey ⇒ no code API routing', async () => {
      delete mockSettings.codeApiKey;
      const cbs = callbacks();
      await streamFromLLM(
        'write a python sort function', undefined, 'conv-10',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      expect(mockStreamFromCustomLLM).not.toHaveBeenCalled();
    });

    test('coding query with codeApiKey does not use code API unless cloud is explicitly enabled', async () => {
      mockSettings.useCustomLLM = false;
      mockValidateCustomLLMConfig.mockReturnValue({ valid: true });
      const cbs = callbacks();
      await streamFromLLM(
        'write a python sort function', undefined, 'conv-10b',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      expect(mockStreamFromCustomLLM).not.toHaveBeenCalled();
    });
  });

  // ── Edge cases ───────────────────────────────────────────────────────────
  describe('edge cases', () => {
    test('anthropic provider enables tool support', async () => {
      mockSettings.useCustomLLM = true;
      mockSettings.customLLM = {
        name: 'Claude',
        apiUrl: 'https://api.anthropic.com/v1',
        apiKey: 'sk-ant-test',
        provider: 'anthropic',
        model: 'claude-3-opus',
        enabled: true,
      };
      mockValidateCustomLLMConfig.mockReturnValue({ valid: true });
      const cbs = callbacks();
      await streamFromLLM(
        'what is the weather in Auckland', undefined, 'conv-11',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      // Should have passed tool definitions to streamFromCustomLLM
      const callArgs = mockStreamFromCustomLLM.mock.calls[0];
      const toolDefs = callArgs[8]; // 9th argument is tool definitions
      expect(toolDefs).toBeDefined();
      expect(Array.isArray(toolDefs)).toBe(true);
    });

    test('cancel handle always returned regardless of path', async () => {
      const cbs = callbacks();
      const handle = await streamFromLLM(
        'just a normal message', undefined, 'conv-12',
        cbs.onChunk, cbs.onToolCall, cbs.onToolResult, cbs.onEnd, cbs.onError,
      );
      expect(handle).toHaveProperty('cancel');
      expect(typeof handle.cancel).toBe('function');
      // Calling cancel should not throw
      expect(() => handle.cancel()).not.toThrow();
    });
  });
});

// ── createThinkTagStripper (pure function, import directly) ───────────────
// This import bypasses the jest.mock for custom-llm-client above.
const { createThinkTagStripper } = jest.requireActual('../custom-llm-client') as any;

describe('createThinkTagStripper', () => {
  test('passes through text with no think tags', () => {
    const strip = createThinkTagStripper();
    expect(strip('Hello world')).toBe('Hello world');
  });

  test('strips a complete <think>…</think> block', () => {
    const strip = createThinkTagStripper();
    expect(strip('<think>reasoning here</think>The answer is 42.')).toBe('The answer is 42.');
  });

  test('strips think tags split across multiple chunks', () => {
    const strip = createThinkTagStripper();
    let result = '';
    result += strip('<thi');
    result += strip('nk>internal reasoning');
    result += strip('</think>Hello!');
    expect(result).toBe('Hello!');
  });

  test('preserves non-think angle brackets', () => {
    const strip = createThinkTagStripper();
    expect(strip('Use <b>bold</b> text')).toBe('Use <b>bold</b> text');
  });

  test('handles multiple think blocks', () => {
    const strip = createThinkTagStripper();
    expect(strip('<think>a</think>Hello <think>b</think>World')).toBe('Hello World');
  });

  test('handles empty think block', () => {
    const strip = createThinkTagStripper();
    expect(strip('<think></think>Answer')).toBe('Answer');
  });

  test('strips <thinking>…</thinking> tags (Qwen, Gemma)', () => {
    const strip = createThinkTagStripper();
    expect(strip('<thinking>step 1, step 2</thinking>Result here.')).toBe('Result here.');
  });

  test('case-insensitive: strips <THINK>…</THINK>', () => {
    const strip = createThinkTagStripper();
    expect(strip('<THINK>loud reasoning</THINK>Answer')).toBe('Answer');
  });

  test('case-insensitive: strips <Thinking>…</Thinking>', () => {
    const strip = createThinkTagStripper();
    expect(strip('<Thinking>mixed case</Thinking>OK')).toBe('OK');
  });

  test('flush() returns buffered partial tag at stream end', () => {
    const strip = createThinkTagStripper();
    let result = '';
    result += strip('Hello <b');
    result += strip.flush();
    expect(result).toBe('Hello <b');
  });

  test('flush() returns empty when inside think block', () => {
    const strip = createThinkTagStripper();
    strip('<think>unfinished');
    expect(strip.flush()).toBe('');
  });

  test('flush() returns empty when no pending content', () => {
    const strip = createThinkTagStripper();
    strip('Hello');
    expect(strip.flush()).toBe('');
  });
});
