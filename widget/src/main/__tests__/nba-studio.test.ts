import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  assignNbaClipSlot,
  buildNbaRenderOverrideConfig,
  generateTodayNbaShow,
  getNbaStudioState,
  removeNbaClipSlot,
  renderNbaEpisode,
  renderNbaQuickOverlay,
  resolveEpisodeClipsDir,
  resolveNbaStudioApiUrl,
  runNbaStudioCommand,
  writeNbaRenderOverrideConfig,
} from '../nba-studio';
import {
  NBA_SHOW_BIBLE_PILL,
  deriveEpisodeShortId,
  type NbaRenderRequest,
} from '../../shared/nba-studio';

// The rendering contract runs real, local Python fixture processes.
jest.setTimeout(30_000);

function createFixtureProject(): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nba-studio-test-'));
  fs.mkdirSync(path.join(root, 'episodes'), { recursive: true });
  fs.mkdirSync(path.join(root, 'ep01_clips'), { recursive: true });
  fs.mkdirSync(path.join(root, 'rigs_3d'), { recursive: true });
  fs.mkdirSync(path.join(root, 'sets_3d'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'outputs'), { recursive: true });

  const manifest = {
    episode_id: 'ep01_dec20_2026',
    title: "Bucks Caught in 4K, Luka's 42-Piece & Why Steph Still Runs Basketball",
    week_label: 'DEC 14–20, 2026',
    channel_name: 'HARDWOOD BREAKDOWN',
    watermark: 'HARDWOOD BREAKDOWN',
    show_narrative:
      'Steph Curry is the undisputed GOAT — nothing LeBron can ever do changes that — but we still love and respect LeBron.',
    default_set: 'home_studio',
    clip_slots: [
      {
        slot_id: '01_hook_montage',
        label: 'Cold Open Hook Montage',
        needed: '2-3s cuts: Bucks bench, Luka 3, Gordon dunk',
        default_overlay: {
          headline: 'WILDEST NBA WEEK OF THE SEASON',
          subline: 'SANCTIONS • TRADES • 42-PT TEAR',
          symbol: 'fire',
          badge: 'WEEKLY RECAP',
        },
      },
      {
        slot_id: '04b_luka_bench',
        label: 'Lakers Bench / LeBron & Steph GOAT Talk',
        needed: 'LeBron bench reaction or Steph deep three',
        default_overlay: {
          headline: 'LOVE LEBRON... STEPH IS STILL THE GOAT',
          subline: "DON'T ARGUE WITH THE CHEF",
          symbol: 'goat',
          badge: 'FACT CHECK',
        },
      },
    ],
    segments: [
      { id: 'seg_01_hook', cameo: null },
      { id: 'seg_02_bucks', cameo: 'barkley' },
      { id: 'seg_03_goat', cameo: 'curry' },
      { id: 'seg_04_respect', cameo: 'lebron' },
    ],
  };

  fs.writeFileSync(
    path.join(root, 'episodes', 'ep01_dec20_2026.json'),
    JSON.stringify(manifest, null, 2),
    'utf8',
  );

  // Create sample 3D Blender rigs and studio set
  for (const rig of [
    'avatar_tray_3d.blend',
    'avatar_marcus_3d.blend',
    'cameo_curry_3d.blend',
    'cameo_lebron_3d.blend',
    'cameo_barkley_3d.blend',
  ]) {
    fs.writeFileSync(path.join(root, 'rigs_3d', rig), 'BLENDER-FAKE-RIG');
  }
  fs.writeFileSync(path.join(root, 'sets_3d', 'studio_hardwood_3d.blend'), 'BLENDER-FAKE-SET');

  return {
    root,
    cleanup: () => {
      try {
        fs.rmSync(root, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    },
  };
}

describe('Hardwood Breakdown NBA Studio', () => {
  test('deriveEpisodeShortId extracts short prefix cleanly', () => {
    expect(deriveEpisodeShortId('ep01_dec20_2026')).toBe('ep01');
    expect(deriveEpisodeShortId('EP12_playoffs')).toBe('ep12');
    expect(deriveEpisodeShortId('special_allstar')).toBe('special');
  });

  test('getNbaStudioState loads episodes, detects rigs, uploaded clips, and outputs', () => {
    const fixture = createFixtureProject();
    try {
      // Seed one uploaded clip and one rendered output
      fs.writeFileSync(path.join(fixture.root, 'ep01_clips', '01_hook_montage.mp4'), 'FAKE_MP4_DATA');
      fs.writeFileSync(
        path.join(fixture.root, 'outputs', 'ep01_dec20_2026_master.mp4'),
        'RENDERED_MASTER_MP4',
      );

      const state = getNbaStudioState(fixture.root);
      expect(state.available).toBe(true);
      expect(state.showBiblePill).toBe(NBA_SHOW_BIBLE_PILL);
      expect(state.episodes).toHaveLength(1);

      const ep = state.episodes[0];
      expect(ep.episodeId).toBe('ep01_dec20_2026');
      expect(ep.shortId).toBe('ep01');
      expect(ep.defaultSet).toBe('home_studio');
      expect(ep.totalSlots).toBe(2);
      expect(ep.uploadedCount).toBe(1);
      expect(ep.activeCameos).toEqual(['barkley', 'curry', 'lebron']);

      const slot1 = ep.clipSlots.find((s) => s.slotId === '01_hook_montage');
      const slot2 = ep.clipSlots.find((s) => s.slotId === '04b_luka_bench');
      expect(slot1?.uploaded).toBe(true);
      expect(slot1?.clipPath).toBe(path.join(fixture.root, 'ep01_clips', '01_hook_montage.mp4'));
      expect(slot2?.uploaded).toBe(false);
      expect(slot2?.clipPath).toBeNull();

      // 5 of 7 rigs present in fixture
      expect(state.rigs).toHaveLength(7);
      expect(state.rigs.filter((r) => r.present)).toHaveLength(5);
      expect(state.rigs.find((r) => r.id === 'curry')?.present).toBe(true);
      expect(state.rigs.find((r) => r.id === 'wemby')?.present).toBe(false);

      expect(state.setsPresent).toEqual(['studio_hardwood_3d.blend']);
      expect(state.renderedOutputs).toHaveLength(1);
      expect(ep.renderedOutputs).toHaveLength(1);
      expect(state.producerReady).toBe(false);
      expect(state.overlayEngineReady).toBe(false);
    } finally {
      fixture.cleanup();
    }
  });

  test('getNbaStudioState returns unavailable state when project root does not exist', () => {
    const missingRoot = path.join(os.tmpdir(), `nba-missing-${Date.now()}`);
    const state = getNbaStudioState(missingRoot);
    expect(state.available).toBe(false);
    expect(state.episodes).toEqual([]);
    expect(state.error).toContain('not found');
  });

  test('resolveEpisodeClipsDir supports clips/<episode_id> fallback when short_id dir is absent', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nba-clipsdir-'));
    try {
      const altDir = path.join(root, 'clips', 'ep02_jan03_2027');
      fs.mkdirSync(altDir, { recursive: true });
      expect(resolveEpisodeClipsDir(root, 'ep02_jan03_2027')).toBe(altDir);
      // When neither exists, defaults to <short_id>_clips
      expect(resolveEpisodeClipsDir(root, 'ep03_jan10_2027')).toBe(
        path.join(root, 'ep03_clips'),
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('assignNbaClipSlot copies video cleanly and removeNbaClipSlot removes it', () => {
    const fixture = createFixtureProject();
    try {
      const sourceVideo = path.join(fixture.root, 'raw_steph_three.mp4');
      fs.writeFileSync(sourceVideo, Buffer.from('000000206674797069736f6d_FAKE_MP4', 'utf8'));

      const assigned = assignNbaClipSlot(
        'ep01_dec20_2026',
        '04b_luka_bench',
        sourceVideo,
        fixture.root,
      );

      expect(assigned.ok).toBe(true);
      expect(assigned.slot?.uploaded).toBe(true);
      expect(assigned.slot?.clipPath).toBe(
        path.join(fixture.root, 'ep01_clips', '04b_luka_bench.mp4'),
      );
      expect(fs.existsSync(assigned.slot!.clipPath!)).toBe(true);
      expect(assigned.slot!.sizeBytes).toBeGreaterThan(0);

      // Verify state reflects uploaded clip
      const midState = getNbaStudioState(fixture.root);
      expect(midState.episodes[0].uploadedCount).toBe(1);

      // Remove the clip
      const removed = removeNbaClipSlot('ep01_dec20_2026', '04b_luka_bench', fixture.root);
      expect(removed.ok).toBe(true);
      expect(removed.removed).toBe(true);
      expect(removed.slot?.uploaded).toBe(false);
      expect(fs.existsSync(path.join(fixture.root, 'ep01_clips', '04b_luka_bench.mp4'))).toBe(
        false,
      );
    } finally {
      fixture.cleanup();
    }
  });

  test('assignNbaClipSlot rejects path traversal and invalid video formats', () => {
    const fixture = createFixtureProject();
    try {
      const badExt = path.join(fixture.root, 'notes.txt');
      fs.writeFileSync(badExt, 'not a video');

      const badFormatRes = assignNbaClipSlot(
        'ep01_dec20_2026',
        '01_hook_montage',
        badExt,
        fixture.root,
      );
      expect(badFormatRes.ok).toBe(false);
      expect(badFormatRes.error).toContain('Unsupported video format');

      const traversalRes = assignNbaClipSlot(
        'ep01_dec20_2026',
        '../escape',
        badExt,
        fixture.root,
      );
      expect(traversalRes.ok).toBe(false);
      expect(traversalRes.error).toContain('Invalid slotId');
    } finally {
      fixture.cleanup();
    }
  });

  test('buildNbaRenderOverrideConfig and writeNbaRenderOverrideConfig produce clean JSON without polluting episodes/', () => {
    const fixture = createFixtureProject();
    try {
      const req: NbaRenderRequest = {
        episodeId: 'ep01_dec20_2026',
        setId: 'chase_center',
        cameos: ['curry', 'lebron', 'wemby', 'curry'],
        watermark: '  HARDWOOD BREAKDOWN TV  ',
        enableHeadlines: true,
        enableSymbols: false,
        badgeStyle: 'street',
        slotOverrides: {
          '01_hook_montage': {
            headline: 'CHEF CURRY STILL OWNS THE LEAGUE',
            subline: '4 RINGS + GRAVITY KING',
            symbol: 'goat',
            badge: 'GOAT WATCH',
          },
          '../bad_slot': {
            headline: 'SHOULD BE IGNORED',
          },
        },
        renderShorts: true,
      };

      const built = buildNbaRenderOverrideConfig(req);
      expect(built.episode_id).toBe('ep01_dec20_2026');
      expect(built.set_id).toBe('chase_center');
      expect(built.active_cameos).toEqual(['curry', 'lebron', 'wemby']);
      expect(built.watermark).toBe('HARDWOOD BREAKDOWN TV');
      expect(built.overlays).toEqual({
        enable_headlines: true,
        enable_symbols: false,
        badge_style: 'street',
      });
      expect(built.slot_overrides['01_hook_montage']).toEqual({
        headline: 'CHEF CURRY STILL OWNS THE LEAGUE',
        subline: '4 RINGS + GRAVITY KING',
        symbol: 'goat',
        badge: 'GOAT WATCH',
      });
      expect(built.slot_overrides['../bad_slot']).toBeUndefined();

      const { configPath } = writeNbaRenderOverrideConfig(req, fixture.root);
      expect(fs.existsSync(configPath)).toBe(true);
      expect(configPath).toContain(path.join('workspace', 'configs'));

      const parsedOnDisk = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(parsedOnDisk.set_id).toBe('chase_center');
      expect(parsedOnDisk.active_cameos).toEqual(['curry', 'lebron', 'wemby']);

      // Ensure episodes/*.json listing is unaffected by override config write
      const state = getNbaStudioState(fixture.root);
      expect(state.episodes).toHaveLength(1);
    } finally {
      fixture.cleanup();
    }
  });

  test('renderNbaEpisode and renderNbaQuickOverlay execute Python scripts with expected flags', async () => {
    const fixture = createFixtureProject();
    try {
      // Upload a clip to slot 01_hook_montage
      const clipPath = path.join(fixture.root, 'ep01_clips', '01_hook_montage.mp4');
      fs.writeFileSync(clipPath, 'FAKE_INPUT_CLIP');

      // Stub produce_episode.py
      const producerPy = `
import argparse, json, os
p = argparse.ArgumentParser()
p.add_argument("--episode", required=True)
p.add_argument("--config", required=True)
args = p.parse_args()
with open(args.config, "r", encoding="utf-8") as f:
    cfg = json.load(f)
out_dir = os.path.join(os.getcwd(), "outputs")
os.makedirs(out_dir, exist_ok=True)
master = os.path.join(out_dir, f"{args.episode}_master.mp4")
short = os.path.join(out_dir, f"{args.episode}_short.mp4")
with open(master, "wb") as f:
    f.write(b"MASTER_VIDEO_" + cfg["set_id"].encode("utf-8"))
with open(short, "wb") as f:
    f.write(b"SHORT_VIDEO")
print(f"OUTPUT_PATH={master}")
print(f"SHORT_PATH={short}")
`;
      fs.writeFileSync(path.join(fixture.root, 'scripts', 'produce_episode.py'), producerPy, 'utf8');

      // Stub overlay_engine.py
      const overlayPy = `
import argparse, os
p = argparse.ArgumentParser()
p.add_argument("--input", required=True)
p.add_argument("--output", required=True)
p.add_argument("--headline", default="")
p.add_argument("--subline", default="")
p.add_argument("--badge", default="")
p.add_argument("--symbol", default="")
p.add_argument("--watermark", default="")
args = p.parse_args()
os.makedirs(os.path.dirname(args.output), exist_ok=True)
with open(args.output, "w", encoding="utf-8") as f:
    f.write(f"{args.headline}|{args.subline}|{args.badge}|{args.symbol}|{args.watermark}")
print("OVERLAY_OK")
`;
      fs.writeFileSync(path.join(fixture.root, 'scripts', 'overlay_engine.py'), overlayPy, 'utf8');

      const epRes = await renderNbaEpisode(
        {
          episodeId: 'ep01_dec20_2026',
          setId: 'td_garden',
          cameos: ['curry', 'barkley'],
          watermark: 'HARDWOOD BREAKDOWN',
        },
        fixture.root,
      );

      expect(epRes.ok).toBe(true);
      expect(epRes.outputPath).toBe(path.join(fixture.root, 'outputs', 'ep01_dec20_2026_master.mp4'));
      expect(epRes.shortPath).toBe(path.join(fixture.root, 'outputs', 'ep01_dec20_2026_short.mp4'));
      expect(fs.readFileSync(epRes.outputPath!, 'utf8')).toContain('td_garden');

      const ovRes = await renderNbaQuickOverlay(
        {
          episodeId: 'ep01_dec20_2026',
          slotId: '01_hook_montage',
          headline: 'LUKA 42-PIECE',
          subline: 'BACK TO BACK',
          badge: 'NUCLEAR',
          symbol: 'fire',
          watermark: 'HARDWOOD BREAKDOWN',
        },
        fixture.root,
      );

      expect(ovRes.ok).toBe(true);
      expect(ovRes.outputPath).toBeDefined();
      expect(fs.existsSync(ovRes.outputPath!)).toBe(true);
      expect(fs.readFileSync(ovRes.outputPath!, 'utf8')).toBe(
        'LUKA 42-PIECE|BACK TO BACK|NUCLEAR|fire|HARDWOOD BREAKDOWN',
      );
    } finally {
      fixture.cleanup();
    }
  });

  test('resolveNbaStudioApiUrl, runNbaStudioCommand, and generateTodayNbaShow call FastAPI studio cleanly', async () => {
    expect(resolveNbaStudioApiUrl()).toBe('http://127.0.0.1:8787');
    expect(resolveNbaStudioApiUrl('http://127.0.0.1:9000/')).toBe('http://127.0.0.1:9000');

    const origFetch = global.fetch;
    const mockFetch = jest.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            action: 'generate_episode',
            episode_id: 'ep_20261219_youtube',
            summary: `Executed: ${body.command}`,
          }),
      } as unknown as Response;
    });
    (global as any).fetch = mockFetch;

    try {
      const res = await generateTodayNbaShow({
        apiUrl: 'http://127.0.0.1:8787',
        token: 'secret-local-token',
        intensity: 'savage',
      });
      expect(res.ok).toBe(true);
      expect(res.action).toBe('generate_episode');
      expect(res.episodeId).toBe('ep_20261219_youtube');
      expect(res.summary).toContain("Generate today's NBA episode");
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = mockFetch.mock.calls[0];
      expect(calledUrl).toBe('http://127.0.0.1:8787/api/homebot/command');
      expect((calledInit?.headers as Record<string, string>)['X-Studio-Token']).toBe('secret-local-token');

      const emptyRes = await runNbaStudioCommand('   ');
      expect(emptyRes.ok).toBe(false);
      expect(emptyRes.error).toContain('cannot be empty');
    } finally {
      (global as any).fetch = origFetch;
    }
  });
});
