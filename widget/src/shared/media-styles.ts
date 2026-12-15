/**
 * Shared Media Studio length, visual style, narrative tone, and aspect-ratio
 * presets. Used by both the beginner-friendly Media Studio UI and the main
 * script/visuals/chat-tool pipeline so every length and style works identically
 * whether created in the Studio panel, from Chat, or from Automation Center.
 */

import type { StudioAspectRatio } from './media-output';

export interface MediaLengthPreset {
  id: string;
  label: string;
  shortLabel: string;
  seconds: number;
  format: 'short' | 'long';
  hint: string;
}

export const MEDIA_LENGTH_PRESETS: readonly MediaLengthPreset[] = [
  { id: '15s', label: '15 sec — Quick Hook / Teaser', shortLabel: '15s', seconds: 15, format: 'short', hint: 'Fast social hook or intro clip' },
  { id: '30s', label: '30 sec — Reel / TikTok / Short', shortLabel: '30s', seconds: 30, format: 'short', hint: 'Punchy vertical or square clip' },
  { id: '60s', label: '60 sec — 1-Minute Short', shortLabel: '60s', seconds: 60, format: 'short', hint: 'Standard YouTube Short or Reel' },
  { id: '180s', label: '3 min — Explainer / Overview', shortLabel: '3 min', seconds: 180, format: 'long', hint: 'Clear topic breakdown or demo' },
  { id: '300s', label: '5 min — Standard Video', shortLabel: '5 min', seconds: 300, format: 'long', hint: 'Story or educational feature' },
  { id: '600s', label: '10 min — Deep Dive', shortLabel: '10 min', seconds: 600, format: 'long', hint: 'In-depth YouTube episode' },
  { id: '900s', label: '15 min — Mini Documentary', shortLabel: '15 min', seconds: 900, format: 'long', hint: 'Long-form documentary or essay' },
] as const;

export interface MediaStylePreset {
  id: string;
  label: string;
  icon: string;
  description: string;
  prompt: string;
}

export const MEDIA_STYLE_PRESETS: readonly MediaStylePreset[] = [
  {
    id: 'cinematic',
    label: 'Cinematic Film',
    icon: '🎬',
    description: 'Dramatic movie lighting, rich color, atmospheric film stills',
    prompt: 'cinematic film still, dramatic lighting, rich depth of field, 35mm photography look, consistent art direction, ultra detailed, no text, no watermark, no letters',
  },
  {
    id: 'documentary',
    label: 'Documentary / Photoreal',
    icon: '🌍',
    description: 'Natural, realistic editorial photography and real-world scenes',
    prompt: 'photorealistic editorial documentary photography, natural daylight, authentic textures, sharp focus, National Geographic style, no text, no watermark, no letters',
  },
  {
    id: 'anime',
    label: 'Anime / Illustrated',
    icon: '✨',
    description: 'Vibrant hand-drawn anime art with expressive color and light',
    prompt: 'high quality modern anime illustration, Studio Ghibli inspired lighting, expressive painterly backgrounds, crisp linework, cohesive palette, no text, no watermark',
  },
  {
    id: '3d_animated',
    label: '3D Animated',
    icon: '🧊',
    description: 'Polished Pixar-style stylized 3D scenes with soft studio lighting',
    prompt: 'stylized 3D animated film still, Pixar and Blender Cycles quality, soft global illumination, charming materials, clean composition, no text, no watermark',
  },
  {
    id: 'modern_explainer',
    label: 'Clean Explainer',
    icon: '📊',
    description: 'Modern editorial vector & motion-graphics aesthetic for tutorials',
    prompt: 'clean modern editorial vector illustration, sleek minimalist design, balanced geometric composition, subtle gradients, tech explainer aesthetic, no text, no watermark',
  },
  {
    id: 'cyberpunk',
    label: 'Cyberpunk / Sci-Fi',
    icon: '🌃',
    description: 'Neon rain, futuristic architecture, and bold high-contrast glow',
    prompt: 'futuristic cyberpunk sci-fi concept art, glowing neon reflections, atmospheric mist, volumetric rim lighting, ultra crisp detail, no text, no watermark',
  },
  {
    id: 'noir',
    label: 'Classic Film Noir',
    icon: '🕵️',
    description: 'Moody shadows, chiaroscuro contrast, mystery & thriller vibe',
    prompt: 'classic 1940s film noir cinema still, dramatic chiaroscuro shadows, misty streetlight glow, timeless silver-screen atmosphere, no text, no watermark',
  },
  {
    id: 'storybook',
    label: 'Storybook / Watercolor',
    icon: '🎨',
    description: 'Warm hand-painted watercolor & ink art for stories and kids',
    prompt: 'warm storybook watercolor and fine ink illustration, soft textured paper, gentle golden lighting, whimsical hand-painted charm, no text, no watermark',
  },
  {
    id: 'retro_vhs',
    label: 'Retro 80s / Analog',
    icon: '📼',
    description: 'Nostalgic warm film grain, sunset tones, vintage cinema glow',
    prompt: 'retro 1980s analog 35mm film aesthetic, warm sunset color palette, subtle vintage film grain, nostalgic atmosphere, no text, no watermark',
  },
] as const;

export interface MediaTonePreset {
  id: string;
  label: string;
  guidance: string;
}

export const MEDIA_TONE_PRESETS: readonly MediaTonePreset[] = [
  { id: 'engaging', label: 'Engaging & Clear', guidance: 'Clear, engaging, natural spoken tone that hooks attention right away.' },
  { id: 'storytelling', label: 'Warm Storytelling', guidance: 'Warm, vivid storytelling cadence with strong visual imagery and emotional flow.' },
  { id: 'documentary', label: 'Documentary', guidance: 'Measured, authoritative documentary narration focused on concrete facts and insight.' },
  { id: 'energetic', label: 'Energetic & Punchy', guidance: 'Upbeat, crisp, high-energy pacing with short punchy sentences.' },
  { id: 'educational', label: 'Beginner Tutorial', guidance: 'Friendly, jargon-free step-by-step teaching tone that anyone can follow.' },
  { id: 'dramatic', label: 'Cinematic & Dramatic', guidance: 'Atmospheric, suspenseful cinematic narration with deliberate rhythm and pauses.' },
] as const;

export interface MediaShapePreset {
  ratio: StudioAspectRatio;
  id: 'landscape' | 'portrait' | 'square';
  label: string;
  width: number;
  height: number;
}

export const MEDIA_SHAPE_PRESETS: readonly MediaShapePreset[] = [
  { ratio: '16:9', id: 'landscape', label: '16:9 Widescreen (YouTube / TV)', width: 1920, height: 1080 },
  { ratio: '9:16', id: 'portrait', label: '9:16 Vertical (Shorts / Reels / TikTok)', width: 1080, height: 1920 },
  { ratio: '1:1', id: 'square', label: '1:1 Square (Social Feed)', width: 1080, height: 1080 },
] as const;

/** Resolves a preset id or custom style text into an art-direction prompt. */
export function resolveVisualStylePrompt(style?: string | null): string | undefined {
  const raw = (style || '').trim();
  if (!raw) return undefined;
  const preset = MEDIA_STYLE_PRESETS.find(
    s => s.id === raw.toLowerCase() || s.label.toLowerCase() === raw.toLowerCase(),
  );
  return preset ? preset.prompt : raw;
}

/** Resolves a tone id or free-text tone description into script guidance. */
export function resolveToneGuidance(tone?: string | null): string | undefined {
  const raw = (tone || '').trim();
  if (!raw) return undefined;
  const preset = MEDIA_TONE_PRESETS.find(
    t => t.id === raw.toLowerCase() || t.label.toLowerCase() === raw.toLowerCase(),
  );
  return preset ? preset.guidance : raw;
}

/** Human-friendly display label for a stored visual style id or custom prompt. */
export function describeVisualStyle(style?: string | null): string {
  const raw = (style || '').trim();
  if (!raw) return 'Cinematic Film';
  const preset = MEDIA_STYLE_PRESETS.find(s => s.id === raw.toLowerCase());
  return preset ? preset.label : raw.slice(0, 40);
}

/** Human-friendly label for a target duration in seconds. */
export function describeTargetDuration(seconds?: number | null, fallbackFormat?: 'short' | 'long'): string {
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
    if (seconds < 90) return `${Math.round(seconds)}s`;
    const mins = seconds / 60;
    return Number.isInteger(mins) ? `${mins} min` : `${mins.toFixed(1)} min`;
  }
  return fallbackFormat === 'long' ? '5–12 min' : '30–60s';
}
