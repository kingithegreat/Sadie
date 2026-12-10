import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { resolveCloudLLM, describeActiveModel } from '../../shared/cloud-llm';
import { PROVIDER_API_URLS, isCliProvider, resetCliOnlyFields } from '../../shared/provider-urls';
import { ANTIGRAVITY_MODELS, knownModelsFor } from '../../shared/subscription-models';
import { classifySubscriptionStatus } from '../subscription-cli-status';
import {
  createAntigravityToolStreamParser,
  fetchAvailableCustomModels,
  formatAntigravityToolsPrompt,
  streamFromCustomLLM,
  validateCustomLLMConfig,
} from '../custom-llm-client';

jest.mock('child_process', () => ({
  spawn: jest.fn(),
}));

import { spawn } from 'child_process';

describe('antigravity (Gemini subscription CLI) provider', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('is keyless, CLI-only, and never has a canonical HTTP API URL', () => {
    expect(isCliProvider('antigravity')).toBe(true);
    expect(PROVIDER_API_URLS['antigravity']).toBeUndefined();
    expect(knownModelsFor('antigravity')).toBe(ANTIGRAVITY_MODELS);

    const cleaned = resetCliOnlyFields(
      { apiUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'AIza-secret' },
      'antigravity',
    );
    expect(cleaned.apiUrl).toBe('');
    expect(cleaned.apiKey).toBe('');

    const resolved = resolveCloudLLM({
      useCustomLLM: true,
      uncensoredMode: false,
      customLLM: {
        name: 'Gemini subscription',
        provider: 'antigravity',
        model: 'gemini-4-neon-high',
        apiUrl: '',
        apiKey: '',
        enabled: true,
      },
    });
    expect(resolved.active).toBe(true);
    expect(resolved.misconfiguration).toBeNull();
    expect(describeActiveModel({
      useCustomLLM: true,
      uncensoredMode: false,
      customLLM: {
        name: 'Gemini subscription',
        provider: 'antigravity',
        model: 'gemini-4-neon-high',
        apiUrl: '',
        apiKey: '',
        enabled: true,
      },
    })).toEqual({
      source: 'cloud',
      model: 'gemini-4-neon-high',
      provider: 'antigravity',
      reason: null,
    });
  });

  test('validates without apiUrl or apiKey and returns ANTIGRAVITY_MODELS offline', async () => {
    expect(validateCustomLLMConfig({
      name: 'Gemini subscription',
      provider: 'antigravity',
      model: 'gemini-4-neon-high',
      apiUrl: '',
      enabled: true,
    })).toEqual({ valid: true });

    expect(validateCustomLLMConfig({
      name: 'Gemini subscription',
      provider: 'antigravity',
      model: '',
      apiUrl: '',
      enabled: true,
    }).valid).toBe(false);

    const models = await fetchAvailableCustomModels({ provider: 'antigravity' });
    expect(models).toEqual(ANTIGRAVITY_MODELS);
  });

  test('classifies agy models output for subscription status', () => {
    expect(classifySubscriptionStatus('antigravity', {
      code: 0,
      output: 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\n',
    })).toEqual({ status: 'ready' });

    expect(classifySubscriptionStatus('antigravity', {
      code: 1,
      output: 'authentication required',
    })).toEqual({ status: 'signed-out' });

    expect(classifySubscriptionStatus('antigravity', null)).toEqual({ status: 'unknown' });
  });

  test('streams agent_response text_delta chunks over stream-json stdin/stdout', async () => {
    const fakeChild: any = new EventEmitter();
    fakeChild.stdout = new PassThrough();
    fakeChild.stderr = new PassThrough();
    fakeChild.stdin = new PassThrough();
    fakeChild.kill = jest.fn();

    let stdinPayload = '';
    fakeChild.stdin.on('data', (d: Buffer) => { stdinPayload += d.toString('utf8'); });
    (spawn as jest.Mock).mockReturnValue(fakeChild);

    const chunks: string[] = [];
    await new Promise<void>((resolve, reject) => {
      void streamFromCustomLLM(
        'Say hello',
        [],
        {
          name: 'Gemini subscription',
          provider: 'antigravity',
          model: 'gemini-4-neon-high',
          apiUrl: 'C:\\mock\\agy.exe',
          enabled: true,
        },
        'Be concise.',
        (text) => chunks.push(text),
        () => resolve(),
        (err) => reject(err),
      );

      setImmediate(() => {
        fakeChild.stdout.write(JSON.stringify({ event: 'init', conversation_id: 'c1' }) + '\n');
        fakeChild.stdout.write(JSON.stringify({
          event: 'step_update',
          step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Hello ' },
        }) + '\n');
        fakeChild.stdout.write(JSON.stringify({
          event: 'step_update',
          step_update: { step_type: 'agent_response', state: 'DONE', text_delta: 'world!' },
        }) + '\n');
        fakeChild.stdout.write(JSON.stringify({
          event: 'result',
          result: { status: 'SUCCESS', response: 'Hello world!' },
        }) + '\n');
        fakeChild.stdout.end();
        fakeChild.emit('close', 0);
      });
    });

    expect(chunks.join('')).toBe('Hello world!');
    expect(spawn).toHaveBeenCalledWith(
      'C:\\mock\\agy.exe',
      expect.arrayContaining([
        '--input-format', 'stream-json',
        '--output-format', 'stream-json',
        '--disable-slash-commands',
        '--model', 'gemini-4-neon-high',
      ]),
      expect.objectContaining({ windowsHide: true, shell: false }),
    );
    const parsedInput = JSON.parse(stdinPayload.trim());
    expect(parsedInput.event).toBe('user');
    expect(parsedInput.message.content).toContain('Be concise.');
    expect(parsedInput.message.content).toContain('Say hello');
  });

  test('strips homebot_tool_call blocks from streamed text and dispatches validated tool calls', async () => {
    const allowed = new Set(['create_automation', 'media_create_job']);
    const visible: string[] = [];
    const calls: Array<{ name: string; arguments: any }> = [];
    const parser = createAntigravityToolStreamParser(
      allowed,
      (t) => visible.push(t),
      (c) => calls.push(c),
    );

    const payload = [
      'Setting that up for you now.\n',
      '```homebot_tool',
      '_call\n',
      '{"name":"create_automation","arguments":{"name":"Morning Brief","instructions":"Summarize news","trigger":"schedule","schedule_minutes":1440}}\n',
      '```\n',
      '```homebot_tool_call\n',
      '{"name":"unknown_tool","arguments":{}}\n',
      '```\n',
      'All done!',
    ];
    for (const part of payload) parser.push(part);
    parser.flush();

    expect(visible.join('')).toBe('Setting that up for you now.\nAll done!');
    expect(visible.join('')).not.toContain('homebot_tool_call');
    expect(calls).toEqual([
      {
        name: 'create_automation',
        arguments: {
          name: 'Morning Brief',
          instructions: 'Summarize news',
          trigger: 'schedule',
          schedule_minutes: 1440,
        },
      },
    ]);

    const promptText = formatAntigravityToolsPrompt([
      {
        name: 'create_automation',
        description: 'Create an automation',
        category: 'utility',
        parameters: {
          type: 'object',
          properties: { name: { type: 'string', description: 'Short name' } },
          required: ['name'],
        },
      },
    ]);
    expect(promptText).toContain('create_automation');
    expect(promptText).toContain('```homebot_tool_call');
  });
});
