/**
 * HomeBot AI Failover & Speed Guard System Tool
 *
 * Read-only system tool that reports the user's active primary AI provider,
 * configured cloud backups, local Ollama reachability, and automatic failover chain.
 */

import { ToolDefinition, ToolHandler } from './types';
import { inspectFailoverStatus } from '../llm-failover';

export const aiFailoverStatusDef: ToolDefinition = {
  name: 'ai_failover_status',
  description:
    'Inspect the active primary AI provider, configured backup cloud providers, and local Ollama reachability to show HomeBot\'s automatic failover chain and speed-guard readiness. Read-only.',
  category: 'system',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {
      ollama_url: {
        type: 'string',
        description:
          'Optional Ollama base URL override to probe (defaults to the configured Ollama URL or http://127.0.0.1:11434).',
      },
    },
    required: [],
  },
};

export const failoverToolDefs: ToolDefinition[] = [aiFailoverStatusDef];

function readSettingsSafely(): Record<string, unknown> {
  try {
    // Lazy require avoids crashing pure-Node unit tests where Electron isn't booted.
    const { getSettings } = require('../config-manager') as typeof import('../config-manager');
    const loaded = getSettings?.();
    return loaded && typeof loaded === 'object'
      ? (loaded as unknown as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export const aiFailoverStatusHandler: ToolHandler = async (args) => {
  try {
    const baseSettings = readSettingsSafely();
    const effectiveSettings: Record<string, unknown> = { ...baseSettings };
    if (typeof args?.ollama_url === 'string' && args.ollama_url.trim()) {
      effectiveSettings.ollamaUrl = args.ollama_url.trim();
    }

    const status = await inspectFailoverStatus(effectiveSettings);
    const primary = status.chain[0] ?? null;
    const fallbacks = status.chain.slice(1);

    const lines: string[] = [];
    if (primary) {
      lines.push(`Primary AI provider: ${primary.label} [${primary.kind}] — ${primary.reason}`);
    } else {
      lines.push('Primary AI provider: none configured');
    }

    if (fallbacks.length > 0) {
      lines.push(
        `Automatic failover chain (${fallbacks.length} backup${fallbacks.length === 1 ? '' : 's'}):`,
      );
      for (const target of fallbacks) {
        lines.push(`  ${target.priority}. ${target.label} [${target.kind}] — ${target.reason}`);
      }
    } else {
      lines.push('Automatic failover chain: no backup providers configured.');
    }

    lines.push(
      status.ollamaReachable
        ? `Local Ollama: online (${status.ollamaModels.length} model${status.ollamaModels.length === 1 ? '' : 's'} installed)`
        : 'Local Ollama: offline or unreachable',
    );
    lines.push(`Healthy targets ready: ${status.healthyCount}/${status.chain.length}`);

    return {
      success: true,
      result: {
        primary,
        fallbacks,
        chain: status.chain,
        ollamaReachable: status.ollamaReachable,
        ollamaModels: status.ollamaModels,
        healthyCount: status.healthyCount,
        summary: lines.join('\n'),
      },
    };
  } catch (err) {
    return {
      success: false,
      error: (err as Error)?.message || 'Failed to inspect AI failover status.',
    };
  }
};

export const failoverToolHandlers: Record<string, ToolHandler> = {
  ai_failover_status: aiFailoverStatusHandler,
};
