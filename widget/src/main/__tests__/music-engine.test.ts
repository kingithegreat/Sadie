import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  generateMusicTrack,
  synthesizeTrackWav,
  checkMusicEngineStatus,
} from '../music-engine';
import { musicGenerateHandler, musicListLibraryHandler } from '../tools/music';
import { detectToolCategories } from '../message-router';
import { resolveMusicStyle } from '../../shared/music-studio';

describe('HomeBot Free Music Studio', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-music-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('auto-detects style presets from natural prompts', () => {
    expect(resolveMusicStyle('playful cartoon adventure for Leila and Flappy').id).toBe('adventure');
    expect(resolveMusicStyle('ancient Galilee biblical desert oud theme').id).toBe('mediterranean');
    expect(resolveMusicStyle('chill rainy day lo-fi hip-hop beat').id).toBe('lofi');
    expect(resolveMusicStyle('epic cinematic documentary score').id).toBe('cinematic');
    expect(resolveMusicStyle('retro 80s neon synthwave').id).toBe('synthwave');
  });

  test('synthesizes a valid non-silent stereo 44.1kHz 16-bit WAV buffer', () => {
    const wav = synthesizeTrackWav({
      prompt: 'playful Galilee adventure theme for Leila and Flappy',
      styleId: 'mediterranean',
      durationSeconds: 6,
      bpm: 108,
    });

    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.readUInt16LE(22)).toBe(2); // stereo
    expect(wav.readUInt32LE(24)).toBe(44100);
    expect(wav.length).toBe(44 + 6 * 44100 * 4);

    // Ensure the waveform actually has musical energy (not silence)
    let peak = 0;
    for (let i = 44; i < wav.length; i += 400) {
      peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
    }
    expect(peak).toBeGreaterThan(2000);
  });

  test('generateMusicTrack writes a real playable audio file (MP3 or WAV) into the library', async () => {
    const track = await generateMusicTrack({
      prompt: 'warm heartwarming acoustic guitar theme for Leila and Flappy',
      title: 'Leila Galilee Theme',
      style: 'acoustic',
      durationSeconds: 8,
      outputDir: tmpDir,
      engine: 'builtin',
    });

    expect(fs.existsSync(track.path)).toBe(true);
    expect(track.sizeBytes).toBeGreaterThan(10_000);
    expect(['.mp3', '.wav']).toContain(path.extname(track.path).toLowerCase());
    expect(track.style).toBe('acoustic');
    expect(track.engine).toBe('builtin');

    const status = checkMusicEngineStatus(tmpDir);
    expect(status.builtinAvailable).toBe(true);
    expect(status.trackCount).toBe(1);
  }, 20_000);

  test('chat tools generate and list tracks cleanly', async () => {
    const res = await musicGenerateHandler(
      {
        prompt: 'chill lo-fi study beat',
        title: 'Study LoFi',
        style: 'lofi',
        duration_seconds: 6,
        engine: 'builtin',
      },
      { executionId: 'test-music-1' } as any,
    );
    expect(res.success).toBe(true);
    expect(res.result?.path).toBeTruthy();
    expect(fs.existsSync(res.result.path)).toBe(true);

    // Clean up generated test track from default music dir
    try {
      fs.unlinkSync(res.result.path);
    } catch {
      /* ignore */
    }

    const listRes = await musicListLibraryHandler({}, { executionId: 'test-music-2' } as any);
    expect(listRes.success).toBe(true);
    expect(Array.isArray(listRes.result?.availableStyles)).toBe(true);
    expect(listRes.result.availableStyles.length).toBeGreaterThanOrEqual(8);
  }, 20_000);

  test('detectToolCategories routes natural chat music prompts to the music category', () => {
    expect(detectToolCategories('make me a chill lo-fi beat')).toContain('music');
    expect(detectToolCategories('compose a playful theme song for Leila and Flappy')).toContain('music');
    expect(detectToolCategories('create background music for my Galilee video script')).toContain('music');
  });
});
