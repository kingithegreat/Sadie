/**
 * music-engine.ts — Free Offline Music Composer + Optional Local MusicGen-Small Runner.
 *
 * Tier 1 (Always Available, 0 Downloads, Instant):
 *   Pure TypeScript multi-track stereo synthesizer + FFmpeg mastering.
 *   Composes genuine musical tracks (Karplus-Strong plucked strings, warm pads/electric
 *   piano, expressive melody, bass, multi-voice drums, stereo delay reverb, A/B song
 *   arrangement, smooth fade-in/out) and masters to 192 kbps MP3 (or WAV fallback).
 *
 * Tier 2 (Optional Local AI — MusicGen-Small on CUDA GPU or CPU):
 *   Detects a managed Python venv at `<userData>/musicgen/venv` with
 *   `generate_musicgen.py` and runs `facebook/musicgen-small` locally offline.
 *
 * Every generated track saves straight into HomeBot's Music Library folder so
 * Media Studio can mix it under any episode automatically.
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import {
  resolveMusicStyle,
  type GeneratedMusicTrack,
  type GenerateMusicOptions,
  type MusicEngineStatus,
  type MusicStyleId,
} from '../shared/music-studio';
import { listMusicTracks } from './modules/bundled/studio-library';

const SAMPLE_RATE = 44_100;

function defaultUserDataDir(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') return app.getPath('userData');
  } catch {
    /* headless / Jest */
  }
  return path.join(process.env.APPDATA || process.cwd(), 'HomeBot');
}

export function defaultMusicLibraryDir(): string {
  return path.join(defaultUserDataDir(), 'music');
}

export function resolveMusicLibraryDir(overrideDir?: string): string {
  if (overrideDir && overrideDir.trim()) return overrideDir.trim();
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getSettings } = require('./config-manager');
    const configured = String(getSettings()?.mediaMusicFolder || '').trim();
    if (configured) return configured;
  } catch {
    /* tests without config-manager */
  }
  return defaultMusicLibraryDir();
}

export function ensureMusicFolderConfigured(folder: string): void {
  fs.mkdirSync(folder, { recursive: true });
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getSettings, saveSettings } = require('./config-manager');
    const current = getSettings() || {};
    if (!current.mediaMusicFolder || !String(current.mediaMusicFolder).trim()) {
      saveSettings({
        ...current,
        mediaMusicFolder: folder,
        mediaMusicEnabled: current.mediaMusicEnabled ?? true,
      });
    }
  } catch {
    /* ignore in unit tests */
  }
}

export function getMusicGenPaths(): { dir: string; python: string; script: string } {
  const dir = path.join(defaultUserDataDir(), 'musicgen');
  const python =
    process.platform === 'win32'
      ? path.join(dir, 'venv', 'Scripts', 'python.exe')
      : path.join(dir, 'venv', 'bin', 'python');
  const script = path.join(dir, 'generate_musicgen.py');
  return { dir, python, script };
}

export function isMusicGenInstalled(): boolean {
  const { python, script } = getMusicGenPaths();
  return fs.existsSync(python) && fs.existsSync(script);
}

export function checkMusicEngineStatus(folderOverride?: string): MusicEngineStatus {
  const musicFolder = resolveMusicLibraryDir(folderOverride);
  const tracks = fs.existsSync(musicFolder) ? listMusicTracks(musicFolder) : [];
  return {
    builtinAvailable: true,
    musicgenInstalled: isMusicGenInstalled(),
    musicFolder,
    trackCount: tracks.length,
  };
}

// ── Deterministic Seeded PRNG ────────────────────────────────────────────────

function hashSeed(text: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1337;
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function slugifyFileName(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'homebot-track';
}

// ── Musical Recipes per Style ────────────────────────────────────────────────

interface StyleRecipe {
  rootMidi: number;
  scale: number[];
  progressionA: number[][];
  progressionB: number[][];
  drumPattern: 'adventure' | 'mediterranean' | 'lofi' | 'cinematic' | 'acoustic' | 'upbeat' | 'synthwave' | 'none';
  leadVoice: 'flute' | 'epiano' | 'pluck' | 'synth' | 'bell';
  padVoice: 'strings' | 'epiano' | 'synthpad' | 'warmpad';
  arpEnabled: boolean;
  reverbMix: number;
  vinylWarmth?: boolean;
}

const STYLE_RECIPES: Record<MusicStyleId, StyleRecipe> = {
  adventure: {
    rootMidi: 60, // C4
    scale: [0, 2, 4, 5, 7, 9, 11, 12, 14, 16],
    progressionA: [
      [0, 4, 7],
      [7, 11, 14],
      [9, 12, 16],
      [5, 9, 12],
    ],
    progressionB: [
      [5, 9, 12],
      [7, 11, 14],
      [4, 7, 11],
      [9, 12, 16],
    ],
    drumPattern: 'adventure',
    leadVoice: 'flute',
    padVoice: 'warmpad',
    arpEnabled: true,
    reverbMix: 0.22,
  },
  mediterranean: {
    rootMidi: 62, // D4 (Hijaz / Phrygian Dominant feel)
    scale: [0, 1, 4, 5, 7, 8, 10, 12, 13, 16],
    progressionA: [
      [0, 4, 7],
      [1, 5, 8],
      [0, 4, 7],
      [10, 14, 17],
    ],
    progressionB: [
      [5, 8, 12],
      [1, 5, 8],
      [7, 10, 14],
      [0, 4, 7],
    ],
    drumPattern: 'mediterranean',
    leadVoice: 'flute',
    padVoice: 'strings',
    arpEnabled: true,
    reverbMix: 0.28,
  },
  lofi: {
    rootMidi: 53, // F3
    scale: [0, 2, 4, 7, 9, 12, 14, 16],
    progressionA: [
      [0, 4, 7, 11], // Fmaj7
      [9, 12, 16, 19], // Dm7
      [7, 10, 14, 17], // Cm7-ish / Gm7
      [2, 5, 9, 12],
    ],
    progressionB: [
      [5, 9, 12, 16],
      [4, 7, 11, 14],
      [9, 12, 16, 19],
      [7, 11, 14, 17],
    ],
    drumPattern: 'lofi',
    leadVoice: 'epiano',
    padVoice: 'epiano',
    arpEnabled: false,
    reverbMix: 0.26,
    vinylWarmth: true,
  },
  cinematic: {
    rootMidi: 57, // A3 minor
    scale: [0, 2, 3, 5, 7, 8, 10, 12, 14, 15],
    progressionA: [
      [0, 3, 7, 12],
      [8, 12, 15, 20],
      [3, 7, 10, 15],
      [7, 10, 14, 19],
    ],
    progressionB: [
      [5, 8, 12, 17],
      [3, 7, 10, 15],
      [8, 12, 15, 20],
      [7, 11, 14, 19],
    ],
    drumPattern: 'cinematic',
    leadVoice: 'pluck',
    padVoice: 'strings',
    arpEnabled: true,
    reverbMix: 0.36,
  },
  acoustic: {
    rootMidi: 55, // G3
    scale: [0, 2, 4, 5, 7, 9, 11, 12, 14],
    progressionA: [
      [0, 4, 7, 12],
      [7, 11, 14, 19],
      [9, 12, 16, 21],
      [5, 9, 12, 17],
    ],
    progressionB: [
      [4, 7, 11, 16],
      [5, 9, 12, 17],
      [0, 4, 7, 12],
      [7, 11, 14, 19],
    ],
    drumPattern: 'acoustic',
    leadVoice: 'pluck',
    padVoice: 'epiano',
    arpEnabled: true,
    reverbMix: 0.24,
  },
  upbeat: {
    rootMidi: 60, // C4
    scale: [0, 2, 4, 7, 9, 12, 14, 16],
    progressionA: [
      [0, 4, 7],
      [5, 9, 12],
      [9, 12, 16],
      [7, 11, 14],
    ],
    progressionB: [
      [5, 9, 12],
      [7, 11, 14],
      [0, 4, 7],
      [9, 12, 16],
    ],
    drumPattern: 'upbeat',
    leadVoice: 'synth',
    padVoice: 'synthpad',
    arpEnabled: true,
    reverbMix: 0.18,
  },
  synthwave: {
    rootMidi: 57, // A3 minor
    scale: [0, 2, 3, 5, 7, 8, 10, 12, 14],
    progressionA: [
      [0, 3, 7],
      [5, 8, 12],
      [8, 12, 15],
      [7, 10, 14],
    ],
    progressionB: [
      [3, 7, 10],
      [7, 10, 14],
      [5, 8, 12],
      [0, 3, 7],
    ],
    drumPattern: 'synthwave',
    leadVoice: 'synth',
    padVoice: 'synthpad',
    arpEnabled: true,
    reverbMix: 0.3,
  },
  ambient: {
    rootMidi: 62, // D4
    scale: [0, 2, 4, 7, 9, 11, 12, 14, 16],
    progressionA: [
      [0, 4, 7, 11],
      [7, 11, 14, 18],
      [9, 12, 16, 19],
      [5, 9, 12, 16],
    ],
    progressionB: [
      [5, 9, 12, 16],
      [0, 4, 7, 11],
      [7, 11, 14, 18],
      [0, 4, 7, 11],
    ],
    drumPattern: 'none',
    leadVoice: 'bell',
    padVoice: 'strings',
    arpEnabled: false,
    reverbMix: 0.42,
  },
};

// ── DSP Voices ───────────────────────────────────────────────────────────────

function addStereoSample(left: Float32Array, right: Float32Array, idx: number, value: number, pan: number): void {
  if (idx < 0 || idx >= left.length) return;
  const panL = Math.cos(((pan + 1) * Math.PI) / 4);
  const panR = Math.sin(((pan + 1) * Math.PI) / 4);
  left[idx] += value * panL;
  right[idx] += value * panR;
}

/** Karplus-Strong physical plucked string (guitar / oud / harp). */
function renderPluck(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  durationSec: number,
  freqHz: number,
  gain: number,
  pan: number,
  rng: () => number,
  brightness = 0.994,
): void {
  const period = Math.max(8, Math.round(SAMPLE_RATE / Math.max(50, freqHz)));
  const buf = new Float32Array(period);
  // Warm burst excitation (low-passed noise + gentle fundamental)
  let prev = 0;
  for (let i = 0; i < period; i++) {
    const raw = (rng() * 2 - 1) * 0.65 + Math.sin((2 * Math.PI * i) / period) * 0.35;
    prev = prev * 0.45 + raw * 0.55;
    buf[i] = prev;
  }
  const totalSamples = Math.min(Math.round(durationSec * SAMPLE_RATE), left.length - startSample);
  let ptr = 0;
  for (let i = 0; i < totalSamples; i++) {
    const nextPtr = (ptr + 1) % period;
    const sample = buf[ptr];
    buf[ptr] = 0.5 * (buf[ptr] + buf[nextPtr]) * brightness;
    ptr = nextPtr;
    const fadeOut = i > totalSamples - 1200 ? (totalSamples - i) / 1200 : 1;
    addStereoSample(left, right, startSample + i, sample * gain * fadeOut, pan);
  }
}

/** Warm additive pad / strings / electric piano note with ADSR envelope. */
function renderTone(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  durationSec: number,
  freqHz: number,
  gain: number,
  pan: number,
  voice: 'strings' | 'epiano' | 'synthpad' | 'warmpad' | 'flute' | 'synth' | 'bell' | 'bass',
): void {
  const totalSamples = Math.min(Math.round(durationSec * SAMPLE_RATE), left.length - startSample);
  if (totalSamples <= 0) return;

  const attackSec =
    voice === 'strings' || voice === 'synthpad'
      ? Math.min(0.45, durationSec * 0.3)
      : voice === 'warmpad'
        ? Math.min(0.25, durationSec * 0.25)
        : voice === 'flute'
          ? 0.06
          : 0.012;
  const releaseSec =
    voice === 'strings' || voice === 'synthpad'
      ? Math.min(0.5, durationSec * 0.3)
      : voice === 'bell'
        ? durationSec * 0.85
        : Math.min(0.2, durationSec * 0.35);

  const attackSamples = Math.max(1, Math.round(attackSec * SAMPLE_RATE));
  const releaseSamples = Math.max(1, Math.round(releaseSec * SAMPLE_RATE));
  const twoPi = 2 * Math.PI;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    let env = 1;
    if (i < attackSamples) {
      env = i / attackSamples;
    } else if (i > totalSamples - releaseSamples) {
      env = Math.max(0, (totalSamples - i) / releaseSamples);
    }

    let s = 0;
    if (voice === 'flute') {
      const vib = 1 + 0.005 * Math.sin(twoPi * 5.2 * t) * Math.min(1, t * 4);
      const p = twoPi * freqHz * vib * t;
      s = Math.sin(p) * 0.72 + Math.sin(p * 2) * 0.18 + Math.sin(p * 3) * 0.05;
    } else if (voice === 'epiano') {
      const decay = Math.exp(-t * 2.2);
      const p = twoPi * freqHz * t;
      s = (Math.sin(p) * 0.7 + Math.sin(p * 2) * 0.22 * Math.exp(-t * 4) + Math.sin(p * 3) * 0.08 * Math.exp(-t * 8)) * (0.35 + 0.65 * decay);
    } else if (voice === 'strings') {
      const p1 = twoPi * freqHz * 0.997 * t;
      const p2 = twoPi * freqHz * 1.003 * t;
      s = (Math.sin(p1) + Math.sin(p2)) * 0.35 + (Math.sin(p1 * 2) + Math.sin(p2 * 2)) * 0.14 + Math.sin(p1 * 3) * 0.06;
    } else if (voice === 'synthpad') {
      const p1 = twoPi * freqHz * 0.995 * t;
      const p2 = twoPi * freqHz * 1.005 * t;
      s = (Math.sin(p1) + Math.sin(p2)) * 0.32 + (Math.sin(p1 * 2) + Math.sin(p2 * 2)) * 0.15 + Math.sin(p1 * 4) * 0.05;
    } else if (voice === 'warmpad') {
      const p = twoPi * freqHz * t;
      s = Math.sin(p) * 0.65 + Math.sin(p * 2) * 0.22 + Math.sin(p * 0.5) * 0.15;
    } else if (voice === 'synth') {
      const p = twoPi * freqHz * t;
      const decay = Math.exp(-t * 3.0);
      s = (Math.sin(p) * 0.55 + Math.sin(p * 2) * 0.28 + Math.sin(p * 3) * 0.14) * (0.4 + 0.6 * decay);
    } else if (voice === 'bell') {
      const p = twoPi * freqHz * t;
      s = Math.sin(p) * Math.exp(-t * 1.8) * 0.65 + Math.sin(p * 2.756) * Math.exp(-t * 3.4) * 0.25;
    } else {
      // bass
      const p = twoPi * freqHz * t;
      const decay = Math.exp(-t * 2.5);
      s = (Math.sin(p) * 0.78 + Math.sin(p * 2) * 0.22) * (0.45 + 0.55 * decay);
    }

    addStereoSample(left, right, startSample + i, s * env * gain, pan);
  }
}

function renderKick(left: Float32Array, right: Float32Array, startSample: number, gain: number): void {
  const len = Math.min(Math.round(0.24 * SAMPLE_RATE), left.length - startSample);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 48 + 110 * Math.exp(-t * 34);
    phase += (2 * Math.PI * freq) / SAMPLE_RATE;
    const env = Math.exp(-t * 14);
    const s = Math.sin(phase) * env * gain;
    addStereoSample(left, right, startSample + i, s, 0);
  }
}

function renderSnare(left: Float32Array, right: Float32Array, startSample: number, gain: number, rng: () => number): void {
  const len = Math.min(Math.round(0.18 * SAMPLE_RATE), left.length - startSample);
  let lp = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const noise = rng() * 2 - 1;
    lp = lp * 0.55 + noise * 0.45;
    const body = Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 28) * 0.45;
    const snap = lp * Math.exp(-t * 22) * 0.7;
    addStereoSample(left, right, startSample + i, (body + snap) * gain, 0.06);
  }
}

function renderHat(left: Float32Array, right: Float32Array, startSample: number, gain: number, rng: () => number, pan = -0.15): void {
  const len = Math.min(Math.round(0.065 * SAMPLE_RATE), left.length - startSample);
  let prev = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const noise = rng() * 2 - 1;
    const hp = noise - prev * 0.85;
    prev = noise;
    const env = Math.exp(-t * 58);
    addStereoSample(left, right, startSample + i, hp * env * gain, pan);
  }
}

function renderHandDrum(left: Float32Array, right: Float32Array, startSample: number, gain: number, high: boolean): void {
  const len = Math.min(Math.round(0.16 * SAMPLE_RATE), left.length - startSample);
  let phase = 0;
  const baseHz = high ? 240 : 108;
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const freq = baseHz + (high ? 60 : 50) * Math.exp(-t * 32);
    phase += (2 * Math.PI * freq) / SAMPLE_RATE;
    const env = Math.exp(-t * (high ? 26 : 16));
    addStereoSample(left, right, startSample + i, Math.sin(phase) * env * gain, high ? 0.2 : -0.15);
  }
}

/** Lightweight stereo cross-delay reverb to give instruments warm room depth. */
function applyStereoReverb(left: Float32Array, right: Float32Array, wet: number): void {
  if (wet <= 0) return;
  const d1 = Math.round(0.089 * SAMPLE_RATE);
  const d2 = Math.round(0.143 * SAMPLE_RATE);
  const d3 = Math.round(0.217 * SAMPLE_RATE);
  const len = left.length;
  for (let i = d3; i < len; i++) {
    const rL = right[i - d1] * 0.42 + left[i - d2] * 0.31 + right[i - d3] * 0.2;
    const rR = left[i - d1] * 0.42 + right[i - d2] * 0.31 + left[i - d3] * 0.2;
    left[i] = left[i] * (1 - wet * 0.35) + rL * wet;
    right[i] = right[i] * (1 - wet * 0.35) + rR * wet;
  }
}

function encodeStereoWav(left: Float32Array, right: Float32Array): Buffer {
  const numSamples = left.length;
  const dataSize = numSamples * 4; // 2 channels * 16-bit
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 4, 28); // byte rate
  buf.writeUInt16LE(4, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    // Soft tanh limiter prevents harsh digital clipping
    const l = Math.tanh(left[i]);
    const r = Math.tanh(right[i]);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(l * 31000))), offset);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(r * 31000))), offset + 2);
    offset += 4;
  }
  return buf;
}

/** Synthesizes a complete multi-track stereo WAV buffer using our built-in composer. */
export function synthesizeTrackWav(opts: {
  prompt: string;
  styleId: MusicStyleId;
  durationSeconds: number;
  bpm: number;
}): Buffer {
  const durationSec = Math.max(5, Math.min(300, Math.round(opts.durationSeconds)));
  const bpm = Math.max(60, Math.min(165, Math.round(opts.bpm)));
  const recipe = STYLE_RECIPES[opts.styleId] || STYLE_RECIPES.adventure;
  const rng = createRng(hashSeed(`${opts.styleId}:${opts.prompt}:${bpm}`));

  const totalSamples = durationSec * SAMPLE_RATE;
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const totalBars = Math.max(2, Math.ceil(durationSec / barSec));

  // Compose a reusable 8-step melodic motif so the piece has a real memorable theme
  const motifA: Array<{ step: number; deg: number; lenBeats: number }> = [];
  const motifB: Array<{ step: number; deg: number; lenBeats: number }> = [];
  for (let step = 0; step < 8; step++) {
    if (rng() < 0.72) {
      const deg = Math.floor(rng() * recipe.scale.length);
      motifA.push({ step, deg, lenBeats: rng() < 0.35 ? 1.0 : 0.5 });
    }
    if (rng() < 0.68) {
      const deg = Math.min(recipe.scale.length - 1, Math.floor(rng() * (recipe.scale.length - 1)) + 1);
      motifB.push({ step, deg, lenBeats: rng() < 0.4 ? 1.0 : 0.5 });
    }
  }

  for (let bar = 0; bar < totalBars; bar++) {
    const barStartSec = bar * barSec;
    if (barStartSec >= durationSec) break;
    const barStartSample = Math.round(barStartSec * SAMPLE_RATE);

    // Song structure: Intro (bar 0) -> Section A -> Section B -> Section A' -> Outro (last bar)
    const isIntro = bar === 0 && totalBars >= 6;
    const isOutro = bar === totalBars - 1 && totalBars >= 4;
    const sectionIndex = Math.floor(bar / 4) % 2;
    const progression = sectionIndex === 0 ? recipe.progressionA : recipe.progressionB;
    const chord = progression[bar % progression.length];

    // 1. Warm Chord Pad / Strings / Electric Piano
    const padGain = isIntro || isOutro ? 0.11 : 0.14;
    chord.forEach((semi, idx) => {
      const freq = midiToHz(recipe.rootMidi + semi - 12);
      const pan = ((idx / Math.max(1, chord.length - 1)) - 0.5) * 0.7;
      renderTone(left, right, barStartSample, barSec * 1.04, freq, padGain / Math.sqrt(chord.length), pan, recipe.padVoice);
    });

    // 2. Bassline (enters after intro)
    if (!isIntro) {
      const bassMidi = recipe.rootMidi + chord[0] - 24;
      const bassBeats = recipe.drumPattern === 'synthwave' ? [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5] : [0, 2, 3];
      for (const b of bassBeats) {
        const start = Math.round((barStartSec + b * beatSec) * SAMPLE_RATE);
        const dur = recipe.drumPattern === 'synthwave' ? beatSec * 0.45 : beatSec * 1.4;
        const octaveBump = b === 3 && rng() < 0.4 ? 12 : 0;
        renderTone(left, right, start, dur, midiToHz(bassMidi + octaveBump), 0.18, 0, 'bass');
      }
    }

    // 3. Plucked Arpeggio (guitar / oud / harp)
    if (recipe.arpEnabled) {
      const arpSteps = 8;
      for (let s = 0; s < arpSteps; s++) {
        const noteSemi = chord[s % chord.length] + (s >= 4 ? 12 : 0);
        const start = Math.round((barStartSec + (s * beatSec) / 2) * SAMPLE_RATE);
        const pan = s % 2 === 0 ? -0.35 : 0.35;
        renderPluck(
          left,
          right,
          start,
          beatSec * 1.15,
          midiToHz(recipe.rootMidi + noteSemi),
          isIntro ? 0.11 : 0.13,
          pan,
          rng,
          opts.styleId === 'mediterranean' ? 0.992 : 0.995,
        );
      }
    }

    // 4. Expressive Melody Lead (enters after intro, rests on outro)
    if (!isIntro && !isOutro) {
      const activeMotif = sectionIndex === 0 ? motifA : motifB;
      for (const n of activeMotif) {
        // Subtle human variation every other bar
        const degShift = bar % 2 === 1 && n.step === 6 ? 1 : 0;
        const degIdx = Math.min(recipe.scale.length - 1, n.deg + degShift);
        const semi = recipe.scale[degIdx];
        const start = Math.round((barStartSec + (n.step * beatSec) / 2) * SAMPLE_RATE);
        const freq = midiToHz(recipe.rootMidi + semi + 12);
        const dur = n.lenBeats * beatSec * 0.95;
        if (recipe.leadVoice === 'pluck') {
          renderPluck(left, right, start, dur * 1.4, freq, 0.15, 0.12, rng, 0.996);
        } else {
          renderTone(left, right, start, dur, freq, 0.12, 0.1, recipe.leadVoice);
        }
      }
    }

    // 5. Percussion Groove (enters after intro, softens on outro)
    if (!isIntro && !isOutro && recipe.drumPattern !== 'none') {
      const p = recipe.drumPattern;
      if (p === 'mediterranean' || p === 'adventure') {
        renderHandDrum(left, right, Math.round((barStartSec + 0 * beatSec) * SAMPLE_RATE), 0.24, false);
        renderHandDrum(left, right, Math.round((barStartSec + 1.5 * beatSec) * SAMPLE_RATE), 0.17, true);
        renderHandDrum(left, right, Math.round((barStartSec + 2.0 * beatSec) * SAMPLE_RATE), 0.22, false);
        renderHandDrum(left, right, Math.round((barStartSec + 3.0 * beatSec) * SAMPLE_RATE), 0.19, true);
        renderHandDrum(left, right, Math.round((barStartSec + 3.5 * beatSec) * SAMPLE_RATE), 0.14, true);
        for (let s = 0; s < 8; s++) {
          renderHat(left, right, Math.round((barStartSec + (s * beatSec) / 2) * SAMPLE_RATE), s % 2 === 0 ? 0.045 : 0.025, rng);
        }
      } else if (p === 'lofi') {
        renderKick(left, right, Math.round((barStartSec + 0 * beatSec) * SAMPLE_RATE), 0.28);
        renderKick(left, right, Math.round((barStartSec + 2.5 * beatSec) * SAMPLE_RATE), 0.22);
        renderSnare(left, right, Math.round((barStartSec + 1 * beatSec) * SAMPLE_RATE), 0.16, rng);
        renderSnare(left, right, Math.round((barStartSec + 3 * beatSec) * SAMPLE_RATE), 0.18, rng);
        for (let s = 0; s < 8; s++) {
          const swing = s % 2 === 1 ? 0.04 * beatSec : 0;
          renderHat(left, right, Math.round((barStartSec + (s * beatSec) / 2 + swing) * SAMPLE_RATE), 0.045, rng);
        }
      } else if (p === 'upbeat' || p === 'synthwave') {
        for (let b = 0; b < 4; b++) {
          renderKick(left, right, Math.round((barStartSec + b * beatSec) * SAMPLE_RATE), 0.3);
        }
        renderSnare(left, right, Math.round((barStartSec + 1 * beatSec) * SAMPLE_RATE), 0.21, rng);
        renderSnare(left, right, Math.round((barStartSec + 3 * beatSec) * SAMPLE_RATE), 0.21, rng);
        for (let s = 0; s < 8; s++) {
          renderHat(left, right, Math.round((barStartSec + (s * beatSec) / 2) * SAMPLE_RATE), s % 2 === 1 ? 0.07 : 0.035, rng);
        }
      } else if (p === 'cinematic') {
        renderKick(left, right, Math.round((barStartSec + 0 * beatSec) * SAMPLE_RATE), 0.25);
        renderHandDrum(left, right, Math.round((barStartSec + 2.5 * beatSec) * SAMPLE_RATE), 0.16, false);
      } else if (p === 'acoustic') {
        renderHandDrum(left, right, Math.round((barStartSec + 0 * beatSec) * SAMPLE_RATE), 0.15, false);
        for (let s = 0; s < 8; s++) {
          renderHat(left, right, Math.round((barStartSec + (s * beatSec) / 2) * SAMPLE_RATE), 0.035, rng, 0.2);
        }
      }
    }
  }

  // Subtle lo-fi vinyl texture if enabled
  if (recipe.vinylWarmth) {
    for (let i = 0; i < totalSamples; i++) {
      const dust = rng() < 0.00025 ? (rng() * 2 - 1) * 0.03 : 0;
      const hiss = (rng() * 2 - 1) * 0.0022;
      left[i] += dust + hiss;
      right[i] += dust * 0.7 + hiss;
    }
  }

  applyStereoReverb(left, right, recipe.reverbMix);

  // Smooth fade-in (0.4s) & fade-out (2.0s)
  const fadeInSamples = Math.min(Math.round(0.4 * SAMPLE_RATE), Math.floor(totalSamples * 0.1));
  const fadeOutSamples = Math.min(Math.round(2.0 * SAMPLE_RATE), Math.floor(totalSamples * 0.25));
  for (let i = 0; i < fadeInSamples; i++) {
    const g = i / fadeInSamples;
    left[i] *= g;
    right[i] *= g;
  }
  for (let i = 0; i < fadeOutSamples; i++) {
    const idx = totalSamples - 1 - i;
    const g = i / fadeOutSamples;
    left[idx] *= g;
    right[idx] *= g;
  }

  return encodeStereoWav(left, right);
}

async function masterWavToMp3(wavPath: string, mp3Path: string): Promise<boolean> {
  try {
    const { findFfmpeg } = await import('./ffmpeg-resolver');
    const { findManagedFfmpeg } = await import('./ffmpeg-setup');
    const ffmpeg = await findFfmpeg(findManagedFfmpeg());
    if (!ffmpeg) return false;
    await new Promise<void>((resolve, reject) => {
      execFile(
        ffmpeg,
        [
          '-y',
          '-i',
          wavPath,
          '-af',
          'highpass=f=28,acompressor=threshold=-16dB:ratio=2.5:attack=15:release=180,loudnorm=I=-14:TP=-1.5:LRA=11',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '192k',
          mp3Path,
        ],
        { timeout: 60_000 },
        (err) => (err ? reject(err) : resolve()),
      );
    });
    return fs.existsSync(mp3Path) && fs.statSync(mp3Path).size > 1024;
  } catch {
    return false;
  }
}

async function runLocalMusicGen(
  prompt: string,
  durationSeconds: number,
  outWavPath: string,
): Promise<boolean> {
  const { python, script } = getMusicGenPaths();
  if (!fs.existsSync(python) || !fs.existsSync(script)) return false;

  await new Promise<void>((resolve, reject) => {
    execFile(
      python,
      [script, '--prompt', prompt, '--duration', String(Math.min(60, durationSeconds)), '--output', outWavPath],
      { timeout: 240_000 },
      (err) => (err ? reject(err) : resolve()),
    );
  });
  return fs.existsSync(outWavPath) && fs.statSync(outWavPath).size > 4096;
}

/**
 * Generate a free royalty-free music track and save it into HomeBot's Music Library.
 */
export async function generateMusicTrack(opts: GenerateMusicOptions): Promise<GeneratedMusicTrack> {
  const prompt = String(opts.prompt || '').trim();
  if (!prompt) throw new Error('Describe the mood, genre, or scene for your music track.');

  const preset = resolveMusicStyle(opts.style || prompt);
  const durationSeconds = Math.max(5, Math.min(300, Math.round(Number(opts.durationSeconds) || 30)));
  const bpm = Math.max(60, Math.min(165, Math.round(Number(opts.bpm) || preset.defaultBpm)));
  const musicalKey = (opts.musicalKey || preset.defaultKey).trim();
  const title = (opts.title || `${preset.label} — ${prompt.slice(0, 36)}`).trim();

  const folder = resolveMusicLibraryDir(opts.outputDir);
  ensureMusicFolderConfigured(folder);

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const baseName = `${slugifyFileName(opts.title || prompt)}-${stamp}`;
  const wavPath = path.join(folder, `${baseName}.wav`);
  const mp3Path = path.join(folder, `${baseName}.mp3`);

  const requestedEngine = opts.engine || 'auto';
  let usedEngine: 'builtin' | 'musicgen' = 'builtin';

  if (requestedEngine === 'musicgen' && !isMusicGenInstalled()) {
    throw new Error(
      'Local AI MusicGen is not installed yet. Use engine="builtin" for instant free music right now, or install MusicGen-Small into your HomeBot folder.'
    );
  }

  if ((requestedEngine === 'musicgen' || requestedEngine === 'auto') && isMusicGenInstalled()) {
    try {
      const ok = await runLocalMusicGen(`${prompt}, ${preset.label}`, durationSeconds, wavPath);
      if (ok) usedEngine = 'musicgen';
    } catch (err) {
      if (requestedEngine === 'musicgen') throw err;
      // Auto mode degrades cleanly to the instant built-in composer
    }
  }

  if (usedEngine === 'builtin') {
    const wavBuffer = synthesizeTrackWav({
      prompt,
      styleId: preset.id,
      durationSeconds,
      bpm,
    });
    fs.writeFileSync(wavPath, wavBuffer);
  }

  // Master to crisp 192 kbps MP3 via FFmpeg if available, removing intermediate WAV
  let finalPath = wavPath;
  const mastered = await masterWavToMp3(wavPath, mp3Path);
  if (mastered) {
    finalPath = mp3Path;
    try {
      fs.unlinkSync(wavPath);
    } catch {
      /* best effort */
    }
  }

  const stat = fs.statSync(finalPath);
  return {
    path: finalPath,
    fileName: path.basename(finalPath),
    title,
    style: preset.id,
    styleLabel: preset.label,
    engine: usedEngine,
    durationSeconds,
    bpm,
    musicalKey,
    sizeBytes: stat.size,
    folder,
  };
}
