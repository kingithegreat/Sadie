/**
 * Shared, Electron-free types and pure copy/timestamp/drawtext helpers
 * for HomeBot's One-Click YouTube Packaging & Thumbnail Studio.
 */

export type YouTubePackageFormat = 'landscape' | 'short';

export interface YouTubePackageInput {
  videoPath: string;
  topic?: string;
  channelName?: string;
  format?: YouTubePackageFormat;
  thumbnailHeadline?: string;
  durationSec?: number;
  notes?: string;
}

export interface YouTubeChapter {
  timestamp: string;
  label: string;
}

export interface YouTubePackageResult {
  id: string;
  videoPath: string;
  thumbnailPath: string;
  /** Inline base64 PNG data URL so Electron renderer previews work under strict CSP (`img-src data:`). */
  thumbnailDataUrl?: string;
  packageJsonPath: string;
  titles: string[];
  description: string;
  chapters: YouTubeChapter[];
  tags: string[];
  hashtags: string[];
  format: YouTubePackageFormat;
  durationSec: number;
  createdAt: string;
}

export interface YouTubePackageCopy {
  titles: string[];
  description: string;
  chapters: YouTubeChapter[];
  tags: string[];
  hashtags: string[];
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'for', 'nor', 'so', 'yet',
  'in', 'on', 'at', 'to', 'of', 'by', 'with', 'from', 'into', 'onto',
  'about', 'over', 'after', 'before', 'is', 'are', 'was', 'were', 'be',
  'been', 'this', 'that', 'these', 'those', 'it', 'its', 'you', 'your',
  'we', 'our', 'how', 'why', 'what', 'when', 'where', 'who', 'all', 'not',
]);

/**
 * Formats seconds as a YouTube chapter timestamp (`0:00`, `1:24`, `1:02:05`).
 */
export function formatChapterTimestamp(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, Math.floor(sec)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Escapes user-supplied text for safe embedding inside single-quoted
 * FFmpeg `drawtext=expansion=none:text='...'` expressions.
 */
export function escapeThumbnailDrawtext(text: string): string {
  return String(text ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, '\u2019');
}

function normalizeWhitespace(value: string): string {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function clampTitle(raw: string, maxLen = 95): string {
  const cleaned = normalizeWhitespace(raw);
  if (cleaned.length <= maxLen) return cleaned;
  const sliced = cleaned.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > maxLen * 0.6 ? sliced.slice(0, lastSpace) : sliced).trim()}…`;
}

function extractKeywords(text: string): string[] {
  const cleaned = normalizeWhitespace(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ');
  return cleaned
    .split(/[\s-]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

function toHashtagToken(raw: string): string | null {
  const words = normalizeWhitespace(raw)
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return null;
  const camel = words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join('')
    .slice(0, 32);
  return camel.length >= 2 ? `#${camel}` : null;
}

function formatDurationLabel(durationSec: number): string {
  const safe = Number.isFinite(durationSec) ? Math.max(1, Math.round(durationSec)) : 60;
  if (safe < 60) return `${safe} Seconds`;
  const mins = Math.round(safe / 60);
  return mins === 1 ? '1 Minute' : `${mins} Minutes`;
}

function buildChapters(durationSec: number, topic: string): YouTubeChapter[] {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 60;
  const maxSecond = Math.max(0, Math.floor(safeDur));

  const shortTopic = topic.length > 36 ? `${topic.slice(0, 33).trim()}…` : topic;
  const templates: Array<{ ratio: number; label: string }> = [
    { ratio: 0, label: 'Intro & Hook' },
    { ratio: 0.25, label: `Breakdown: ${shortTopic}` },
    { ratio: 0.55, label: 'Key Turn' },
    { ratio: 0.8, label: 'Climax & Takeaway' },
  ];

  const chapters: YouTubeChapter[] = [];
  let lastSec = -1;

  for (let i = 0; i < templates.length; i++) {
    const tpl = templates[i];
    let sec = i === 0 ? 0 : Math.floor(safeDur * tpl.ratio);
    if (i > 0 && sec <= lastSec) {
      sec = lastSec + 1;
    }
    if (i > 0 && maxSecond > 0 && sec >= maxSecond) {
      // Avoid emitting chapters past the end of ultra-short clips.
      if (maxSecond - 1 > lastSec) {
        sec = maxSecond - 1;
      } else {
        continue;
      }
    }
    if (i > 0 && maxSecond === 0) {
      continue;
    }
    chapters.push({
      timestamp: formatChapterTimestamp(sec),
      label: tpl.label,
    });
    lastSec = sec;
  }

  return chapters;
}

/**
 * Generates 3 distinct high-CTR title angles (Curiosity/Hook, Direct Value,
 * Story/Behind-the-Scenes), scaled chapter timestamps, SEO description,
 * and deduplicated tags & hashtags.
 */
export function generateYouTubePackageCopy(input: {
  topic: string;
  channelName?: string;
  format: YouTubePackageFormat;
  durationSec: number;
  notes?: string;
}): YouTubePackageCopy {
  const topic = normalizeWhitespace(input.topic) || 'Untitled Video';
  const channelName = normalizeWhitespace(input.channelName ?? '');
  const notes = normalizeWhitespace(input.notes ?? '');
  const format: YouTubePackageFormat = input.format === 'short' ? 'short' : 'landscape';
  const durationSec = Number.isFinite(input.durationSec) && input.durationSec > 0 ? input.durationSec : 60;
  const durationLabel = formatDurationLabel(durationSec);

  // 3 distinct CTR angles: 1) Curiosity/Hook, 2) Direct Value, 3) Story/Behind-the-Scenes
  const titles: string[] =
    format === 'short'
      ? [
          clampTitle(`What Nobody Tells You About ${topic}`),
          clampTitle(`${topic} Explained in ${durationLabel}`),
          clampTitle(`Behind the Scenes of ${topic}`),
        ]
      : [
          clampTitle(`Why Nobody Talks About ${topic}`),
          clampTitle(`${topic}: The Complete Breakdown`),
          clampTitle(`Inside ${topic}: How It Actually Happened`),
        ];

  const chapters = buildChapters(durationSec, topic);

  // Deduplicated keyword tags (case-insensitive)
  const tagSeen = new Set<string>();
  const tags: string[] = [];
  const addTag = (raw: string) => {
    const cleaned = normalizeWhitespace(raw)
      .toLowerCase()
      .replace(/^#+/, '')
      .replace(/[^\w\s-]/g, '')
      .trim();
    if (cleaned.length < 2 || cleaned.length > 48) return;
    if (tagSeen.has(cleaned)) return;
    tagSeen.add(cleaned);
    tags.push(cleaned);
  };

  addTag(topic);

  const topicKeywords = extractKeywords(topic);
  for (let i = 0; i < topicKeywords.length - 1; i++) {
    addTag(`${topicKeywords[i]} ${topicKeywords[i + 1]}`);
  }
  for (const kw of topicKeywords) {
    addTag(kw);
  }

  if (notes) {
    for (const kw of extractKeywords(notes).slice(0, 6)) {
      addTag(kw);
    }
  }

  if (channelName) {
    addTag(channelName);
  }

  if (format === 'short') {
    addTag('youtube shorts');
    addTag('shorts');
    addTag('vertical video');
    addTag('short form');
  } else {
    addTag('breakdown');
    addTag('deep dive');
    addTag('explainer');
    addTag('behind the scenes');
  }

  const finalTags = tags.slice(0, 16);

  // Deduplicated hashtags (case-insensitive)
  const hashSeen = new Set<string>();
  const hashtags: string[] = [];
  const addHashtag = (raw: string | null) => {
    if (!raw) return;
    const key = raw.toLowerCase();
    if (hashSeen.has(key)) return;
    hashSeen.add(key);
    hashtags.push(raw);
  };

  if (format === 'short') {
    addHashtag('#Shorts');
  }

  if (topicKeywords.length >= 2) {
    addHashtag(toHashtagToken(topicKeywords.slice(0, 2).join(' ')));
  }
  for (const kw of topicKeywords.slice(0, 3)) {
    addHashtag(toHashtagToken(kw));
  }
  if (channelName) {
    addHashtag(toHashtagToken(channelName));
  }
  addHashtag(format === 'short' ? '#YouTubeShorts' : '#YouTube');

  const finalHashtags = hashtags.slice(0, 6);

  // Build SEO description with chapters and hashtags
  const introLine =
    format === 'short'
      ? `Quick breakdown of ${topic} — watch to the end for the key takeaway.`
      : `In this video, we break down ${topic} from the opening hook to the final takeaway.`;

  const descriptionParts: string[] = [introLine];

  if (notes) {
    descriptionParts.push('', notes);
  }

  if (chapters.length > 0) {
    descriptionParts.push(
      '',
      'Chapters:',
      ...chapters.map((ch) => `${ch.timestamp} ${ch.label}`),
    );
  }

  if (channelName) {
    descriptionParts.push(
      '',
      `Subscribe to ${channelName} for more stories, breakdowns, and behind-the-scenes episodes.`,
    );
  } else {
    descriptionParts.push(
      '',
      'Like, comment your thoughts below, and subscribe for more breakdowns.',
    );
  }

  if (finalHashtags.length > 0) {
    descriptionParts.push('', finalHashtags.join(' '));
  }

  return {
    titles,
    description: descriptionParts.join('\n'),
    chapters,
    tags: finalTags,
    hashtags: finalHashtags,
  };
}
