import {
  classifyHardwareProfile,
  type HardwareSnapshot,
} from '../../shared/hardware-profile';
import {
  applyHardwareRecommendations,
  buildSafeSettingsPatch,
  inferGpuVendor,
  parseNvidiaSmiOutput,
  parseWindowsVideoControllers,
} from '../hardware-probe';
import * as hardwareProbe from '../hardware-probe';
import {
  hardwareProfileInspectDef,
  hardwareToolDefs,
  hardwareToolHandlers,
} from '../tools/hardware';

function makeSnapshot(overrides: Partial<HardwareSnapshot> = {}): HardwareSnapshot {
  return {
    cpuModel: 'Intel(R) Core(TM) i5-12450H',
    cpuCores: 12,
    totalRamGB: 16,
    freeRamGB: 8.4,
    freeDiskGB: 120,
    gpu: {
      name: 'Integrated / CPU Graphics',
      vendor: 'unknown',
      vramMB: null,
      nvencSupported: false,
    },
    ffmpegReady: true,
    ytDlpReady: true,
    sdCppReady: false,
    ollamaReachable: true,
    ollamaModelCount: 3,
    ...overrides,
  };
}

describe('classifyHardwareProfile — all 4 hardware tiers', () => {
  test('RTX 2050 4 GB VRAM classifies as gpu-balanced-4gb with NVENC, qwen2.5:3b, Cloud Gemini, <=768px SD, and built-in music', () => {
    const snapshot = makeSnapshot({
      gpu: {
        name: 'NVIDIA GeForce RTX 2050',
        vendor: 'nvidia',
        vramMB: 4096,
        nvencSupported: true,
      },
      sdCppReady: true,
    });

    const recs = classifyHardwareProfile(snapshot);

    expect(recs.tier).toBe('gpu-balanced-4gb');
    expect(recs.tierLabel).toMatch(/4–7 GB/i);
    expect(recs.videoEncoder.recommended).toBe('nvenc');
    expect(recs.videoEncoder.reason).toMatch(/NVENC/i);
    expect(recs.chat.localRecommended).toBe('qwen2.5:3b');
    expect(recs.chat.cloudRecommended).toMatch(/gemini/i);
    expect(recs.imageGen.recommended).toBe('sd-cpp');
    expect(recs.imageGen.maxLocalDim).toBe(768);
    expect(recs.musicGen.recommended).toBe('builtin');
    expect(recs.suggestedSettingsPatch).toMatchObject({
      hardwareProfile: '4gb',
      chatModel: 'qwen2.5:3b',
      videoEncoderPreference: 'nvenc',
      imageGenMaxLocalDim: 768,
      musicEngineMode: 'builtin',
    });
    expect(recs.summary).toMatch(/local and cloud/i);
  });

  test('RTX 2050 4 GB without local sd-cpp installed recommends cloud image gen while still capping local SD at 768px', () => {
    const snapshot = makeSnapshot({
      gpu: {
        name: 'NVIDIA GeForce RTX 2050',
        vendor: 'nvidia',
        vramMB: 4096,
        nvencSupported: true,
      },
      sdCppReady: false,
    });

    const recs = classifyHardwareProfile(snapshot);

    expect(recs.tier).toBe('gpu-balanced-4gb');
    expect(recs.imageGen.recommended).toBe('cloud');
    expect(recs.imageGen.maxLocalDim).toBe(768);
  });

  test('CPU-only fallback classifies as cpu-light with CPU video encoding, lightweight chat, and built-in music', () => {
    const snapshot = makeSnapshot({
      cpuModel: 'AMD Ryzen 5 5500U',
      cpuCores: 12,
      totalRamGB: 16,
      gpu: {
        name: 'Integrated / CPU Graphics',
        vendor: 'unknown',
        vramMB: null,
        nvencSupported: false,
      },
    });

    const recs = classifyHardwareProfile(snapshot);

    expect(recs.tier).toBe('cpu-light');
    expect(recs.videoEncoder.recommended).toBe('cpu');
    expect(recs.chat.localRecommended).toBe('qwen2.5:3b');
    expect(recs.chat.cloudRecommended).toMatch(/gemini/i);
    expect(recs.imageGen.recommended).toBe('cloud');
    expect(recs.imageGen.maxLocalDim).toBe(512);
    expect(recs.musicGen.recommended).toBe('builtin');
    expect(recs.summary).toMatch(/local and cloud/i);
  });

  test('Low-RAM (<8 GB) CPU-only system falls back to ultra-light local chat and horde-fallback image gen', () => {
    const snapshot = makeSnapshot({
      totalRamGB: 6,
      freeRamGB: 2.1,
      gpu: {
        name: 'Intel(R) UHD Graphics',
        vendor: 'intel',
        vramMB: 1024,
        nvencSupported: false,
      },
    });

    const recs = classifyHardwareProfile(snapshot);

    expect(recs.tier).toBe('cpu-light');
    expect(recs.chat.localRecommended).toBe('qwen2.5:1.5b');
    expect(recs.imageGen.recommended).toBe('horde-fallback');
    expect(recs.videoEncoder.recommended).toBe('cpu');
  });

  test('8–19 GB VRAM GPU classifies as gpu-power-8gb with 1024px local SD and musicgen-small', () => {
    const rtx3070 = classifyHardwareProfile(
      makeSnapshot({
        gpu: {
          name: 'NVIDIA GeForce RTX 3070',
          vendor: 'nvidia',
          vramMB: 8192,
          nvencSupported: true,
        },
        sdCppReady: true,
      }),
    );

    expect(rtx3070.tier).toBe('gpu-power-8gb');
    expect(rtx3070.videoEncoder.recommended).toBe('nvenc');
    expect(rtx3070.chat.localRecommended).toBe('qwen2.5:7b');
    expect(rtx3070.imageGen.recommended).toBe('sd-cpp');
    expect(rtx3070.imageGen.maxLocalDim).toBe(1024);
    expect(rtx3070.musicGen.recommended).toBe('musicgen-small');
    expect(rtx3070.suggestedSettingsPatch.hardwareProfile).toBe('8gb');

    const rtx4070Ti = classifyHardwareProfile(
      makeSnapshot({
        gpu: {
          name: 'NVIDIA GeForce RTX 4070 Ti',
          vendor: 'nvidia',
          vramMB: 12288,
          nvencSupported: true,
        },
      }),
    );

    expect(rtx4070Ti.tier).toBe('gpu-power-8gb');
    expect(rtx4070Ti.chat.localRecommended).toBe('qwen2.5:14b');
  });

  test('20+ GB VRAM GPU classifies as gpu-workstation-24gb with 32B local chat, NVENC, 1536px SD, and musicgen-small', () => {
    const snapshot = makeSnapshot({
      totalRamGB: 64,
      freeRamGB: 48,
      gpu: {
        name: 'NVIDIA GeForce RTX 4090',
        vendor: 'nvidia',
        vramMB: 24576,
        nvencSupported: true,
      },
      sdCppReady: true,
    });

    const recs = classifyHardwareProfile(snapshot);

    expect(recs.tier).toBe('gpu-workstation-24gb');
    expect(recs.videoEncoder.recommended).toBe('nvenc');
    expect(recs.chat.localRecommended).toBe('qwen2.5:32b');
    expect(recs.chat.cloudRecommended).toMatch(/gemini/i);
    expect(recs.imageGen.recommended).toBe('sd-cpp');
    expect(recs.imageGen.maxLocalDim).toBe(1536);
    expect(recs.musicGen.recommended).toBe('musicgen-small');
    expect(recs.suggestedSettingsPatch).toMatchObject({
      hardwareProfile: '16gb+',
      chatModel: 'qwen2.5:32b',
      videoEncoderPreference: 'nvenc',
      imageGenMaxLocalDim: 1536,
      musicEngineMode: 'musicgen',
    });
    expect(recs.summary).toMatch(/local and cloud/i);
  });

  test('AMD and Intel non-NVENC GPUs always recommend CPU video encoding regardless of VRAM tier', () => {
    const amdRecs = classifyHardwareProfile(
      makeSnapshot({
        gpu: {
          name: 'AMD Radeon RX 6700 XT',
          vendor: 'amd',
          vramMB: 12288,
          nvencSupported: false,
        },
      }),
    );

    expect(amdRecs.tier).toBe('gpu-power-8gb');
    expect(amdRecs.videoEncoder.recommended).toBe('cpu');
    expect(amdRecs.videoEncoder.reason).toMatch(/AMD Radeon RX 6700 XT/i);

    const intelArcRecs = classifyHardwareProfile(
      makeSnapshot({
        gpu: {
          name: 'Intel(R) Arc(TM) A750 Graphics',
          vendor: 'intel',
          vramMB: 8192,
          // Even if misreported true, non-NVIDIA vendor must stay on CPU encoder
          nvencSupported: true,
        },
      }),
    );

    expect(intelArcRecs.tier).toBe('gpu-power-8gb');
    expect(intelArcRecs.videoEncoder.recommended).toBe('cpu');
  });

  test('NVIDIA GPU without working NVENC falls back to CPU video encoder', () => {
    const recs = classifyHardwareProfile(
      makeSnapshot({
        gpu: {
          name: 'NVIDIA GeForce MX450',
          vendor: 'nvidia',
          vramMB: 4096,
          nvencSupported: false,
        },
        ffmpegReady: true,
      }),
    );

    expect(recs.tier).toBe('gpu-balanced-4gb');
    expect(recs.videoEncoder.recommended).toBe('cpu');
    expect(recs.videoEncoder.reason).toMatch(/libx264/i);
  });
});

describe('hardware-probe parsers and safe settings applicator', () => {
  test('parseNvidiaSmiOutput parses single and multi-GPU lines and picks largest VRAM', () => {
    const single = parseNvidiaSmiOutput('NVIDIA GeForce RTX 2050, 4096\n');
    expect(single).toEqual({
      name: 'NVIDIA GeForce RTX 2050',
      vendor: 'nvidia',
      vramMB: 4096,
    });

    const multi = parseNvidiaSmiOutput(
      'NVIDIA GeForce GTX 1650, 4096\nNVIDIA GeForce RTX 4090, 24576\n',
    );
    expect(multi).toEqual({
      name: 'NVIDIA GeForce RTX 4090',
      vendor: 'nvidia',
      vramMB: 24576,
    });

    expect(parseNvidiaSmiOutput('')).toBeNull();
  });

  test('parseWindowsVideoControllers prefers discrete AMD/NVIDIA GPU over integrated / basic display', () => {
    const payload = JSON.stringify([
      {
        Name: 'Microsoft Basic Display Adapter',
        AdapterRAM: 0,
        AdapterCompatibility: '(Standard display types)',
      },
      {
        Name: 'Intel(R) UHD Graphics',
        AdapterRAM: 1073741824,
        AdapterCompatibility: 'Intel Corporation',
      },
      {
        Name: 'AMD Radeon RX 6600',
        AdapterRAM: 4293918720,
        AdapterCompatibility: 'Advanced Micro Devices, Inc.',
      },
    ]);

    const parsed = parseWindowsVideoControllers(payload);
    expect(parsed).not.toBeNull();
    expect(parsed?.name).toBe('AMD Radeon RX 6600');
    expect(parsed?.vendor).toBe('amd');
    expect(parsed?.vramMB).toBeGreaterThan(4000);
  });

  test('inferGpuVendor identifies NVIDIA, AMD, Intel, Apple, and unknown', () => {
    expect(inferGpuVendor('NVIDIA GeForce RTX 2050')).toBe('nvidia');
    expect(inferGpuVendor('AMD Radeon RX 7800 XT')).toBe('amd');
    expect(inferGpuVendor('Intel(R) Iris(R) Xe Graphics')).toBe('intel');
    expect(inferGpuVendor('Apple M3 Pro')).toBe('apple');
    expect(inferGpuVendor('Generic Display')).toBe('unknown');
  });

  test('applyHardwareRecommendations safely updates store without clobbering secrets or permissions', () => {
    const recs = classifyHardwareProfile(
      makeSnapshot({
        gpu: {
          name: 'NVIDIA GeForce RTX 2050',
          vendor: 'nvidia',
          vramMB: 4096,
          nvencSupported: true,
        },
      }),
    );

    // Ensure unsafe keys injected into suggestedSettingsPatch are filtered out
    const taintedRecs = {
      ...recs,
      suggestedSettingsPatch: {
        ...recs.suggestedSettingsPatch,
        geminiApiKey: 'should-never-be-written',
        permissions: { delete_file: true },
      },
    };
    const safePatch = buildSafeSettingsPatch(taintedRecs);
    expect(safePatch.geminiApiKey).toBeUndefined();
    expect(safePatch.permissions).toBeUndefined();

    let saved: Record<string, any> | null = null;
    const store = {
      getSettings: () => ({
        geminiApiKey: 'real-secret',
        theme: 'dark',
        permissions: { delete_file: false },
      }),
      saveSettings: (next: Record<string, any>) => {
        saved = next;
      },
    };

    const result = applyHardwareRecommendations(store, taintedRecs);
    expect(result.applied).toBe(true);
    expect(saved).not.toBeNull();
    expect(saved!.geminiApiKey).toBe('real-secret');
    expect(saved!.theme).toBe('dark');
    expect(saved!.permissions).toEqual({ delete_file: false });
    expect(saved!.hardwareProfile).toBe('4gb');
    expect(saved!.chatModel).toBe('qwen2.5:3b');
    expect(saved!.videoEncoderPreference).toBe('nvenc');
  });
});

describe('hardware_profile_inspect tool definition & handler', () => {
  test('exports valid system tool definition and matching handler', () => {
    expect(hardwareProfileInspectDef.name).toBe('hardware_profile_inspect');
    expect(hardwareProfileInspectDef.category).toBe('system');
    expect(hardwareProfileInspectDef.requiresConfirmation).toBe(false);
    expect(hardwareProfileInspectDef.parameters.type).toBe('object');
    expect(hardwareProfileInspectDef.parameters.required).toEqual([]);

    expect(hardwareToolDefs).toContain(hardwareProfileInspectDef);
    expect(typeof hardwareToolHandlers.hardware_profile_inspect).toBe('function');
  });

  test('handler returns detected hardware snapshot and recommendations', async () => {
    const fakeSnapshot = makeSnapshot({
      gpu: {
        name: 'NVIDIA GeForce RTX 2050',
        vendor: 'nvidia',
        vramMB: 4096,
        nvencSupported: true,
      },
    });
    const fakeRecs = classifyHardwareProfile(fakeSnapshot);

    const spy = jest
      .spyOn(hardwareProbe, 'probeHardwareProfile')
      .mockResolvedValue({ snapshot: fakeSnapshot, recommendations: fakeRecs });

    try {
      const response = await hardwareToolHandlers.hardware_profile_inspect(
        {},
        { executionId: 'test-exec-1' },
      );

      expect(response.success).toBe(true);
      expect(response.result.snapshot).toEqual(fakeSnapshot);
      expect(response.result.recommendations).toEqual(fakeRecs);
      expect(response.result.summary).toBe(fakeRecs.summary);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});
