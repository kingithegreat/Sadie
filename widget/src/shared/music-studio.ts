/**
 * Shared types & style presets for HomeBot's Free Music Studio.
 */

export type MusicStyleId =
  | 'adventure'
  | 'mediterranean'
  | 'lofi'
  | 'cinematic'
  | 'acoustic'
  | 'upbeat'
  | 'synthwave'
  | 'ambient';

export type MusicEngineMode = 'auto' | 'builtin' | 'musicgen';

export interface MusicStylePreset {
  id: MusicStyleId;
  label: string;
  description: string;
  defaultBpm: number;
  defaultKey: string;
  keywords: string[];
}

export const MUSIC_STYLE_PRESETS: ReadonlyArray<MusicStylePreset> = [
  {
    id: 'adventure',
    label: 'Cartoon Adventure',
    description: 'Playful plucked strings, warm flute melody, bouncy bass, and light hand drums.',
    defaultBpm: 114,
    defaultKey: 'C major',
    keywords: ['adventure', 'cartoon', 'playful', 'leila', 'flappy', 'kids', 'fun', 'whimsical', 'theme', 'animation'],
  },
  {
    id: 'mediterranean',
    label: 'Ancient Mediterranean',
    description: 'Warm oud-style plucked strings, expressive desert flute, and traditional frame drum.',
    defaultBpm: 102,
    defaultKey: 'D harmonic minor',
    keywords: ['ancient', 'galilee', 'jesus', 'bible', 'biblical', 'mediterranean', 'desert', 'egypt', 'oud', 'middle east', 'jerusalem', 'historical'],
  },
  {
    id: 'lofi',
    label: 'Lo-Fi Chill',
    description: 'Warm jazzy electric piano 7th chords, relaxed boom-bap beat, deep sub-bass.',
    defaultBpm: 82,
    defaultKey: 'F major',
    keywords: ['lofi', 'lo-fi', 'chill', 'study', 'relax', 'hip hop', 'hip-hop', 'jazzy', 'beats', 'mellow', 'cozy'],
  },
  {
    id: 'cinematic',
    label: 'Cinematic Score',
    description: 'Lush orchestral string pads, deep cello bass, arpeggiated harp, and soft timpani.',
    defaultBpm: 92,
    defaultKey: 'A minor',
    keywords: ['cinematic', 'epic', 'orchestral', 'dramatic', 'film', 'movie', 'documentary', 'score', 'trailer', 'emotional'],
  },
  {
    id: 'acoustic',
    label: 'Warm Acoustic',
    description: 'Gentle fingerpicked guitar arpeggios, soft piano chords, and light shaker groove.',
    defaultBpm: 98,
    defaultKey: 'G major',
    keywords: ['acoustic', 'folk', 'guitar', 'heartwarming', 'gentle', 'warm', 'story', 'vlog', 'morning', 'sunrise'],
  },
  {
    id: 'upbeat',
    label: 'Upbeat Pop / Groove',
    description: 'Bright chord stabs, driving kick and clap groove, bouncy bassline, and catchy hook.',
    defaultBpm: 120,
    defaultKey: 'C major',
    keywords: ['upbeat', 'pop', 'energetic', 'happy', 'dance', 'funky', 'groove', 'party', 'bright', 'promo'],
  },
  {
    id: 'synthwave',
    label: 'Retro Synthwave',
    description: 'Analog 80s bass arpeggios, lush chorus synth pads, and punchy retro drums.',
    defaultBpm: 108,
    defaultKey: 'A minor',
    keywords: ['synthwave', 'retro', '80s', 'cyberpunk', 'neon', 'synth', 'electronic', 'arcade', 'vaporwave', 'tech'],
  },
  {
    id: 'ambient',
    label: 'Peaceful Ambient',
    description: 'Slow breathing shimmer pads, soft bell harmonics, and serene atmospheric swells.',
    defaultBpm: 72,
    defaultKey: 'D major',
    keywords: ['ambient', 'calm', 'peaceful', 'meditation', 'sleep', 'space', 'ethereal', 'soft', 'worship', 'prayer'],
  },
];

export function resolveMusicStyle(styleOrPrompt?: string): MusicStylePreset {
  const raw = (styleOrPrompt || '').toLowerCase().trim();
  if (!raw) return MUSIC_STYLE_PRESETS[0];

  const exact = MUSIC_STYLE_PRESETS.find((p) => p.id === raw || p.label.toLowerCase() === raw);
  if (exact) return exact;

  let best: MusicStylePreset | null = null;
  let bestScore = 0;
  for (const preset of MUSIC_STYLE_PRESETS) {
    let score = 0;
    for (const kw of preset.keywords) {
      if (raw.includes(kw)) score += kw.length >= 6 ? 3 : 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = preset;
    }
  }
  return best || MUSIC_STYLE_PRESETS[0];
}

export interface GenerateMusicOptions {
  prompt: string;
  title?: string;
  style?: MusicStyleId | string;
  durationSeconds?: number;
  bpm?: number;
  musicalKey?: string;
  engine?: MusicEngineMode;
  outputDir?: string;
}

export interface GeneratedMusicTrack {
  path: string;
  fileName: string;
  title: string;
  style: MusicStyleId;
  styleLabel: string;
  engine: 'builtin' | 'musicgen';
  durationSeconds: number;
  bpm: number;
  musicalKey: string;
  sizeBytes: number;
  folder: string;
}

export interface MusicEngineStatus {
  builtinAvailable: boolean;
  musicgenInstalled: boolean;
  musicgenDevice?: 'cuda' | 'cpu';
  musicFolder: string;
  trackCount: number;
}
