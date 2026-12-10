/**
 * HomeBot Hardware & Smart Engine Advisor Tools
 *
 * Read-only system tool that inspects the local machine's CPU, RAM, disk,
 * GPU/VRAM, NVENC, FFmpeg, yt-dlp, stable-diffusion.cpp, and Ollama status,
 * and returns tailored recommendations across Chat, Video Encoding,
 * Image Generation, and Music Studio.
 */

import { ToolDefinition, ToolHandler } from './types';
import { probeHardwareProfile } from '../hardware-probe';

export const hardwareProfileInspectDef: ToolDefinition = {
  name: 'hardware_profile_inspect',
  description:
    'Inspect this computer\'s hardware (CPU, RAM, free disk, GPU, VRAM, NVENC) and local tool readiness (FFmpeg, yt-dlp, stable-diffusion.cpp, Ollama), returning the full hardware snapshot plus tailored optimal engine recommendations for Chat, Video Encoding, Image Generation, and Music Studio. Read-only; all local and cloud engines remain available regardless of tier.',
  category: 'system',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {
      ollama_url: {
        type: 'string',
        description: 'Optional Ollama base URL override to probe (defaults to the configured Ollama URL or http://127.0.0.1:11434).',
      },
    },
    required: [],
  },
};

export const hardwareToolDefs: ToolDefinition[] = [
  hardwareProfileInspectDef,
];

function resolveConfiguredOllamaUrl(override?: unknown): string | undefined {
  if (typeof override === 'string' && override.trim()) {
    return override.trim();
  }
  try {
    // Lazy require avoids crashing pure-Node unit tests where Electron isn't booted.
    const { getSettings } = require('../config-manager') as typeof import('../config-manager');
    const url = getSettings()?.ollamaUrl;
    return typeof url === 'string' && url.trim() ? url.trim() : undefined;
  } catch {
    return undefined;
  }
}

export const hardwareProfileInspectHandler: ToolHandler = async (args) => {
  try {
    const ollamaUrl = resolveConfiguredOllamaUrl(args?.ollama_url);
    const { snapshot, recommendations } = await probeHardwareProfile(ollamaUrl);
    return {
      success: true,
      result: {
        snapshot,
        recommendations,
        summary: recommendations.summary,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: (err as Error)?.message || 'Failed to inspect hardware profile.',
    };
  }
};

export const hardwareToolHandlers: Record<string, ToolHandler> = {
  hardware_profile_inspect: hardwareProfileInspectHandler,
};
