/**
 * Pure, Electron-free hardware tier classification and smart engine advisor.
 *
 * Translates a detected hardware snapshot into tailored defaults across Chat,
 * Video Encoding, Image Generation, and Music Studio. Every recommendation is
 * advisory: all local and cloud engines remain unlocked regardless of tier.
 */

export type HardwareTierId =
  | 'cpu-light'
  | 'gpu-balanced-4gb'
  | 'gpu-power-8gb'
  | 'gpu-workstation-24gb';

export interface GpuInfo {
  name: string;
  vendor: 'nvidia' | 'amd' | 'intel' | 'apple' | 'unknown';
  vramMB: number | null;
  nvencSupported: boolean;
}

export interface HardwareSnapshot {
  cpuModel: string;
  cpuCores: number;
  totalRamGB: number;
  freeRamGB: number;
  freeDiskGB: number | null;
  gpu: GpuInfo;
  ffmpegReady: boolean;
  ytDlpReady: boolean;
  sdCppReady: boolean;
  ollamaReachable: boolean;
  ollamaModelCount: number;
}

export interface HardwareRecommendations {
  tier: HardwareTierId;
  tierLabel: string;
  summary: string;
  chat: {
    localRecommended: string;
    cloudRecommended: string;
    note: string;
  };
  videoEncoder: {
    recommended: 'nvenc' | 'cpu';
    reason: string;
  };
  imageGen: {
    recommended: 'sd-cpp' | 'cloud' | 'horde-fallback';
    maxLocalDim: number;
    note: string;
  };
  musicGen: {
    recommended: 'builtin' | 'musicgen-small';
    note: string;
  };
  suggestedSettingsPatch: Record<string, unknown>;
}

/**
 * Thresholds in MiB/MB chosen to tolerate driver reporting quirks
 * (e.g. a 4 GB card reporting 4000–4096 MB, an 8 GB card reporting 8000–8192 MB,
 * and a 20–24 GB card reporting 20000–24576 MB).
 */
const VRAM_4GB_MIN_MB = 3950;
const VRAM_8GB_MIN_MB = 7900;
const VRAM_20GB_MIN_MB = 19900;

function determineTier(vramMB: number | null): HardwareTierId {
  if (vramMB === null || !Number.isFinite(vramMB) || vramMB < VRAM_4GB_MIN_MB) {
    return 'cpu-light';
  }
  if (vramMB >= VRAM_20GB_MIN_MB) {
    return 'gpu-workstation-24gb';
  }
  if (vramMB >= VRAM_8GB_MIN_MB) {
    return 'gpu-power-8gb';
  }
  return 'gpu-balanced-4gb';
}

function formatVramLabel(vramMB: number | null): string {
  if (vramMB === null || !Number.isFinite(vramMB) || vramMB <= 0) {
    return 'no dedicated VRAM detected';
  }
  const gb = vramMB / 1024;
  return `${gb >= 10 ? gb.toFixed(0) : gb.toFixed(1)} GB VRAM`;
}

function buildVideoEncoderRecommendation(snapshot: HardwareSnapshot): HardwareRecommendations['videoEncoder'] {
  const { gpu, ffmpegReady } = snapshot;
  if (gpu.vendor === 'nvidia' && gpu.nvencSupported) {
    return {
      recommended: 'nvenc',
      reason: `NVIDIA NVENC (h264_nvenc) verified on ${gpu.name} — offloads video rendering to dedicated GPU silicon for faster exports. CPU (libx264) remains available anytime.`,
    };
  }
  if (gpu.vendor === 'nvidia' && !ffmpegReady) {
    return {
      recommended: 'cpu',
      reason: `${gpu.name} detected, but FFmpeg is not ready yet — defaulting to portable CPU (libx264) until FFmpeg with h264_nvenc is available.`,
    };
  }
  if (gpu.vendor === 'nvidia') {
    return {
      recommended: 'cpu',
      reason: `${gpu.name} did not report working h264_nvenc support in FFmpeg — using reliable CPU (libx264) encoding instead.`,
    };
  }
  return {
    recommended: 'cpu',
    reason: `NVENC requires an NVIDIA GPU (${gpu.name} detected) — using portable CPU (libx264) encoding, which works reliably on all hardware.`,
  };
}

/**
 * Classify a machine's hardware snapshot into a tier and return tailored
 * recommendations across Chat, Video Encoding, Image Generation, and Music Studio.
 *
 * Pure function — no I/O, no Electron imports.
 */
export function classifyHardwareProfile(snapshot: HardwareSnapshot): HardwareRecommendations {
  const vramMB = snapshot.gpu.vramMB;
  const tier = determineTier(vramMB);
  const videoEncoder = buildVideoEncoderRecommendation(snapshot);
  const vramText = formatVramLabel(vramMB);

  if (tier === 'gpu-workstation-24gb') {
    const localChat = 'qwen2.5:32b';
    const cloudChat = 'gemini-2.5-pro';
    return {
      tier,
      tierLabel: 'Workstation GPU (20+ GB VRAM)',
      summary: `${snapshot.gpu.name} (${vramText}) with ${snapshot.totalRamGB} GB RAM detected — ideal for large 32B local LLMs, high-resolution local image generation, and neural music synthesis. All local and cloud engines remain available anytime.`,
      chat: {
        localRecommended: localChat,
        cloudRecommended: cloudChat,
        note: '20+ GB VRAM runs 32B local models with long context smoothly on-device; Cloud Gemini, Claude, and OpenAI remain available whenever you want them.',
      },
      videoEncoder,
      imageGen: {
        recommended: 'sd-cpp',
        maxLocalDim: 1536,
        note: snapshot.sdCppReady
          ? 'Local stable-diffusion.cpp is ready for crisp 1024–1536px renders on GPU; Cloud image generation and free Horde fallback remain available too.'
          : 'Your workstation GPU excels at 1024–1536px local stable-diffusion.cpp renders once installed; Cloud image generation and free Horde fallback work right away.',
      },
      musicGen: {
        recommended: 'musicgen-small',
        note: '20+ GB VRAM runs local neural MusicGen-Small rapidly; HomeBot’s instant built-in procedural composer also remains available anytime.',
      },
      suggestedSettingsPatch: {
        hardwareProfile: '16gb+',
        chatModel: localChat,
        visionModel: 'llava:7b',
        uncensoredModel: 'dolphin-mistral:7b',
        videoEncoderPreference: videoEncoder.recommended,
        imageGenMaxLocalDim: 1536,
        musicEngineMode: 'musicgen',
      },
    };
  }

  if (tier === 'gpu-power-8gb') {
    const localChat = vramMB !== null && vramMB >= 11500 ? 'qwen2.5:14b' : 'qwen2.5:7b';
    const cloudChat = 'gemini-2.5-flash';
    return {
      tier,
      tierLabel: 'Power GPU (8–19 GB VRAM)',
      summary: `${snapshot.gpu.name} (${vramText}) with ${snapshot.totalRamGB} GB RAM detected — great for fast full-VRAM local chat, 1024px local image generation, and neural MusicGen-Small. All local and cloud engines remain available anytime.`,
      chat: {
        localRecommended: localChat,
        cloudRecommended: cloudChat,
        note: `Fits ${localChat} comfortably in VRAM for snappy local responses and tool use; Cloud Gemini and other cloud providers remain available anytime.`,
      },
      videoEncoder,
      imageGen: {
        recommended: 'sd-cpp',
        maxLocalDim: 1024,
        note: snapshot.sdCppReady
          ? 'Local stable-diffusion.cpp is ready for fast 768–1024px GPU generation; Cloud and free Horde fallback remain available anytime.'
          : '8–19 GB VRAM handles 768–1024px local stable-diffusion.cpp smoothly once installed; Cloud and free Horde fallback are ready immediately.',
      },
      musicGen: {
        recommended: 'musicgen-small',
        note: '8–19 GB VRAM runs local neural MusicGen-Small smoothly; the instant built-in procedural composer also remains available anytime.',
      },
      suggestedSettingsPatch: {
        hardwareProfile: '8gb',
        chatModel: localChat,
        visionModel: 'moondream',
        uncensoredModel: 'dolphin-mistral:7b',
        videoEncoderPreference: videoEncoder.recommended,
        imageGenMaxLocalDim: 1024,
        musicEngineMode: 'musicgen',
      },
    };
  }

  if (tier === 'gpu-balanced-4gb') {
    const localChat = vramMB !== null && vramMB >= 5800 ? 'qwen2.5:7b' : 'qwen2.5:3b';
    const cloudChat = 'gemini-2.5-flash';
    const imageRecommended: 'sd-cpp' | 'cloud' = snapshot.sdCppReady ? 'sd-cpp' : 'cloud';
    const sizeLabel = localChat === 'qwen2.5:3b' ? '3B' : '7B';
    return {
      tier,
      tierLabel: 'Balanced GPU (4–7 GB VRAM)',
      summary: `${snapshot.gpu.name} (${vramText}) with ${snapshot.totalRamGB} GB RAM detected — tuned for fast full-VRAM ${sizeLabel} local chat or Cloud Gemini, hardware-accelerated video when available, 512–768px local SD / cloud images, and the instant built-in music composer. All local and cloud engines remain available anytime.`,
      chat: {
        localRecommended: localChat,
        cloudRecommended: cloudChat,
        note: `Runs quantized ${localChat} completely inside VRAM for fast local responses, or switch to Cloud Gemini for longer-context reasoning — all local & cloud options remain available.`,
      },
      videoEncoder,
      imageGen: {
        recommended: imageRecommended,
        maxLocalDim: 768,
        note: snapshot.sdCppReady
          ? 'Local stable-diffusion.cpp is ready for 512–768px GPU renders; Cloud image generation and free Horde fallback remain available for higher-res scenes.'
          : 'Cloud image generation is fastest out of the box, while installing local stable-diffusion.cpp unlocks 512–768px offline GPU renders (free Horde fallback also available).',
      },
      musicGen: {
        recommended: 'builtin',
        note: 'HomeBot’s built-in multi-instrument composer generates tracks instantly while keeping your 4–7 GB VRAM free for video and chat; MusicGen-Small remains available as an optional mode.',
      },
      suggestedSettingsPatch: {
        hardwareProfile: '4gb',
        chatModel: localChat,
        visionModel: 'moondream',
        uncensoredModel: 'dolphin-mistral:7b',
        videoEncoderPreference: videoEncoder.recommended,
        imageGenMaxLocalDim: 768,
        musicEngineMode: 'builtin',
      },
    };
  }

  // cpu-light (< 4 GB VRAM or CPU-only)
  const localChat = snapshot.totalRamGB < 8 ? 'qwen2.5:1.5b' : 'qwen2.5:3b';
  const cloudChat = 'gemini-2.5-flash';
  const imageRecommended: 'cloud' | 'horde-fallback' =
    snapshot.totalRamGB < 8 ? 'horde-fallback' : 'cloud';

  return {
    tier: 'cpu-light',
    tierLabel: 'CPU / Light Graphics (<4 GB VRAM)',
    summary: `${snapshot.cpuModel} (${snapshot.cpuCores} cores, ${snapshot.totalRamGB} GB RAM, ${vramText}) detected — tuned for snappy Cloud Gemini or lightweight local Ollama models, portable CPU video encoding, cloud/Horde images, and the instant built-in music composer. All local and cloud engines remain available anytime.`,
    chat: {
      localRecommended: localChat,
      cloudRecommended: cloudChat,
      note: `Lightweight ${localChat} works offline on CPU, while Cloud Gemini gives instant frontier-grade answers without taxing RAM. All local and cloud models remain available anytime.`,
    },
    videoEncoder,
    imageGen: {
      recommended: imageRecommended,
      maxLocalDim: 512,
      note: 'Without a 4+ GB GPU, Cloud image generation or free AI Horde fallback is much faster than CPU diffusion; local stable-diffusion.cpp (up to 512px) remains available offline.',
    },
    musicGen: {
      recommended: 'builtin',
      note: 'HomeBot’s built-in procedural composer runs instantly on any CPU with zero downloads; optional MusicGen-Small remains available if you want to try it.',
    },
    suggestedSettingsPatch: {
      hardwareProfile: '4gb',
      chatModel: localChat,
      visionModel: 'moondream',
      uncensoredModel: 'dolphin-mistral:7b',
      videoEncoderPreference: videoEncoder.recommended,
      imageGenMaxLocalDim: 512,
      musicEngineMode: 'builtin',
    },
  };
}
