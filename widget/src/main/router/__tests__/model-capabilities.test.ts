import { getModelCapabilityProfile } from '../model-capabilities';
import { getOllamaToolsForModel, getToolDefinitionsForModel, registerTool } from '../../tools';

describe('Per-model tool gating & thinking preservation (real tool registry)', () => {
  const disposers: Array<() => void> = [];

  beforeAll(() => {
    const dummy = async () => ({ success: true, result: 'ok' });
    const sampleTools: Array<{ name: string; category: any; description: string }> = [
      { name: 'web_search', category: 'web', description: 'Search the web' },
      { name: 'remember', category: 'memory', description: 'Save a memory' },
      { name: 'recall', category: 'memory', description: 'Recall a memory' },
      { name: 'read_file', category: 'filesystem', description: 'Read a file' },
      { name: 'list_directory', category: 'filesystem', description: 'List files' },
      { name: 'get_current_time', category: 'utility', description: 'Current time' },
      { name: 'projects_status', category: 'utility', description: 'Check status of Nuvu Radio and all projects' },
      { name: 'nuvu_station_status', category: 'utility', description: 'Check Nuvu Radio live station status' },
      { name: 'run_terminal_command', category: 'system', description: 'Run a shell command' },
      { name: 'media_storyboard_create', category: 'media', description: 'Create complex multi-scene storyboard' },
      { name: 'crm_create_company', category: 'crm', description: 'Create CRM company record' },
    ];
    for (const t of sampleTools) {
      try {
        disposers.push(
          registerTool(
            t.name,
            {
              name: t.name,
              description: t.description,
              category: t.category,
              parameters: {
                type: 'object',
                properties: {
                  input: { type: 'string', description: 'Primary input' },
                  optional_extra: { type: 'string', description: 'Optional extra metadata' },
                },
                required: ['input'],
              },
            },
            dummy,
          ),
        );
      } catch { /* already registered */ }
    }
  });

  afterAll(() => {
    for (const d of disposers) d();
  });

  test('non-tool / vision-only / sub-2.5B models receive 0 tools', () => {
    for (const m of ['tinyllama', 'moondream', 'llava:latest', 'gemma:2b', 'deepseek-r1:1.5b']) {
      const cap = getModelCapabilityProfile(m, 'ollama');
      expect(cap.supportsTools).toBe(false);
      expect(getOllamaToolsForModel(m, { categories: ['utility', 'media', 'crm'] })).toEqual([]);
    }
  });

  test('3B-4B minimal models receive <=6 compact tools, never heavy media/crm/terminal, and keep thinking active on gemma4:e4b', () => {
    const cap = getModelCapabilityProfile('gemma4:e4b', 'ollama');
    expect(cap.tier).toBe('minimal');
    expect(cap.supportsThinking).toBe(true);
    expect(cap.ollamaThink).toBe(true);

    const tools = getOllamaToolsForModel('gemma4:e4b', {
      categories: ['utility', 'media', 'crm', 'system'],
      query: 'check nuvu radio status',
    });
    const names = tools.map(t => t.function.name);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.length).toBeLessThanOrEqual(6);
    expect(names).not.toContain('media_storyboard_create');
    expect(names).not.toContain('crm_create_company');
    expect(names).not.toContain('run_terminal_command');
    // Compact schemas strip optional properties to preserve context
    for (const t of tools) {
      expect(t.function.parameters.properties).not.toHaveProperty('optional_extra');
    }
  });

  test('7B-9B compact reasoning models (qwen3:8b) stay capped at <=16 tools, drop heavy storyboard tools, and keep ollamaThink=true', () => {
    const cap = getModelCapabilityProfile('qwen3:8b', 'ollama');
    expect(cap.tier).toBe('compact');
    expect(cap.ollamaThink).toBe(true);

    const tools = getOllamaToolsForModel('qwen3:8b', {
      categories: ['utility', 'media'],
      query: 'check my nuvu radio projects',
    });
    const names = tools.map(t => t.function.name);
    expect(tools.length).toBeLessThanOrEqual(16);
    expect(names).not.toContain('media_storyboard_create');
    expect(names).toContain('projects_status');
  });

  test('cloud frontier models get full tool definitions and preserve thinking flag', () => {
    const cap = getModelCapabilityProfile('claude-sonnet-5.5', 'anthropic');
    expect(cap.tier).toBe('full');
    expect(cap.supportsThinking).toBe(true);

    const defs = getToolDefinitionsForModel('claude-sonnet-5.5', {
      provider: 'anthropic',
      categories: ['media', 'crm', 'utility'],
    });
    const names = defs.map(d => d.name);
    expect(names).toContain('media_storyboard_create');
    expect(names).toContain('crm_create_company');
    expect(names).toContain('projects_status');
  });
});
