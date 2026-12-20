/**
 * Shared, Electron-free types and constants for HomeBot's
 * Hardwood Breakdown NBA 3D Studio module.
 */

export type NbaSetId =
  | 'home_studio'
  | 'chase_center'
  | 'crypto_arena'
  | 'td_garden'
  | 'fiserv_forum'
  | 'ball_arena';

export type NbaCameoId =
  | 'curry'
  | 'lebron'
  | 'barkley'
  | 'stephena'
  | 'wemby';

export type NbaSymbolId =
  | 'fire'
  | 'goat'
  | 'crown'
  | 'alarm'
  | 'money'
  | 'lightning'
  | 'basketball'
  | 'trophy';

export type NbaBadgeStyle = 'broadcast' | 'breaking' | 'street' | 'minimal';

export interface NbaOverlayConfig {
  headline: string;
  subline: string;
  symbol: NbaSymbolId;
  badge: string;
  watermark?: string;
  enableHeadlines?: boolean;
  enableSymbols?: boolean;
  badgeStyle?: NbaBadgeStyle;
}

export interface NbaSlotOverlayOverride {
  headline?: string;
  subline?: string;
  symbol?: NbaSymbolId;
  badge?: string;
}

export interface NbaClipSlot {
  slotId: string;
  label: string;
  needed: string;
  defaultOverlay: NbaOverlayConfig;
  uploaded: boolean;
  clipPath: string | null;
  sizeBytes?: number;
  updatedAt?: string;
}

export interface NbaEpisodeSummary {
  episodeId: string;
  shortId: string;
  title: string;
  weekLabel: string;
  channelName: string;
  watermark: string;
  showNarrative: string;
  defaultSet: NbaSetId;
  clipsDir: string;
  manifestPath: string;
  segmentCount: number;
  clipSlots: NbaClipSlot[];
  uploadedCount: number;
  totalSlots: number;
  activeCameos: NbaCameoId[];
  renderedOutputs: string[];
}

export interface NbaRenderRequest {
  episodeId: string;
  setId?: NbaSetId;
  cameos?: NbaCameoId[];
  watermark?: string;
  enableHeadlines?: boolean;
  enableSymbols?: boolean;
  badgeStyle?: NbaBadgeStyle;
  slotOverrides?: Record<string, NbaSlotOverlayOverride>;
  renderShorts?: boolean;
}

export interface NbaRenderOverrideConfig {
  episode_id: string;
  set_id: NbaSetId;
  active_cameos: NbaCameoId[];
  watermark: string;
  overlays: {
    enable_headlines: boolean;
    enable_symbols: boolean;
    badge_style: NbaBadgeStyle;
  };
  render_shorts: boolean;
  slot_overrides: Record<string, NbaSlotOverlayOverride>;
  generated_at: string;
}

export interface NbaRenderResult {
  ok: boolean;
  outputPath?: string;
  shortPath?: string;
  configPath?: string;
  log?: string;
  error?: string;
}

export interface NbaQuickOverlayRequest {
  episodeId: string;
  slotId: string;
  inputPath?: string;
  headline?: string;
  subline?: string;
  badge?: string;
  symbol?: NbaSymbolId;
  watermark?: string;
  enableHeadlines?: boolean;
  enableSymbols?: boolean;
}

export interface NbaQuickOverlayResult {
  ok: boolean;
  outputPath?: string;
  log?: string;
  error?: string;
}

export interface NbaRigStatus {
  id: string;
  label: string;
  kind: 'host' | 'cameo';
  file: string;
  present: boolean;
}

export interface NbaRenderedOutput {
  name: string;
  path: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface NbaStudioState {
  available: boolean;
  projectRoot: string;
  outputDir: string;
  rigs: NbaRigStatus[];
  setsPresent: string[];
  producerReady: boolean;
  overlayEngineReady: boolean;
  episodes: NbaEpisodeSummary[];
  renderedOutputs: NbaRenderedOutput[];
  showBiblePill: string;
  error?: string;
}

export const NBA_SHOW_BIBLE_PILL = 'Steph = GOAT 🐐 · Respect LeBron 👑';
export const NBA_STUDIO_DEFAULT_API_URL = 'http://127.0.0.1:8787';

export interface NbaStudioCommandOptions {
  episodeId?: string;
  intensity?: 'family' | 'youtube' | 'savage' | 'adult';
  allowFixtureFallback?: boolean;
  apiUrl?: string;
  token?: string;
}

export interface NbaStudioCommandResult {
  ok: boolean;
  action?: string;
  command?: string;
  episodeId?: string;
  summary?: string;
  data?: Record<string, unknown>;
  error?: string;
}

export const NBA_SET_OPTIONS: ReadonlyArray<{
  id: NbaSetId;
  label: string;
  subtitle: string;
}> = [
  { id: 'home_studio', label: '🏠 Home Studio Loft', subtitle: 'Kev & Katt Comedy Desk · Sneaker Wall · Jumbotron' },
  { id: 'chase_center', label: '🌉 Chase Center', subtitle: 'Golden State Warriors · San Francisco' },
  { id: 'crypto_arena', label: '🌴 Crypto.com Arena', subtitle: 'Lakers / Clippers · Los Angeles' },
  { id: 'td_garden', label: '☘️ TD Garden', subtitle: 'Boston Celtics · Parquet Floor' },
  { id: 'fiserv_forum', label: '🦌 Fiserv Forum', subtitle: 'Milwaukee Bucks · Deer District' },
  { id: 'ball_arena', label: '⛰️ Ball Arena', subtitle: 'Denver Nuggets · Mile High' },
];

export const NBA_CAMEO_OPTIONS: ReadonlyArray<{
  id: NbaCameoId;
  label: string;
  emoji: string;
  rigFile: string;
}> = [
  { id: 'curry', label: 'Steph Curry', emoji: '🐐', rigFile: 'cameo_curry_3d.blend' },
  { id: 'lebron', label: 'LeBron James', emoji: '👑', rigFile: 'cameo_lebron_3d.blend' },
  { id: 'barkley', label: 'Charles Barkley', emoji: '🎙️', rigFile: 'cameo_barkley_3d.blend' },
  { id: 'stephena', label: 'Stephen A.', emoji: '📢', rigFile: 'cameo_stephena_3d.blend' },
  { id: 'wemby', label: 'Wemby', emoji: '👽', rigFile: 'cameo_wemby_3d.blend' },
];

export const NBA_SYMBOL_OPTIONS: ReadonlyArray<{
  id: NbaSymbolId;
  label: string;
  emoji: string;
}> = [
  { id: 'fire', label: 'Fire', emoji: '🔥' },
  { id: 'goat', label: 'GOAT', emoji: '🐐' },
  { id: 'crown', label: 'Crown', emoji: '👑' },
  { id: 'alarm', label: 'Breaking Alarm', emoji: '🚨' },
  { id: 'money', label: 'Money', emoji: '💰' },
  { id: 'lightning', label: 'Lightning', emoji: '⚡' },
  { id: 'basketball', label: 'Basketball', emoji: '🏀' },
  { id: 'trophy', label: 'Trophy', emoji: '🏆' },
];

export const NBA_BADGE_STYLE_OPTIONS: ReadonlyArray<{
  id: NbaBadgeStyle;
  label: string;
}> = [
  { id: 'broadcast', label: 'Broadcast Gold' },
  { id: 'breaking', label: 'Breaking Red' },
  { id: 'street', label: 'Street Neon' },
  { id: 'minimal', label: 'Minimal Clean' },
];

const VALID_SET_IDS = new Set<string>(NBA_SET_OPTIONS.map((o) => o.id));
const VALID_CAMEO_IDS = new Set<string>(NBA_CAMEO_OPTIONS.map((o) => o.id));
const VALID_SYMBOL_IDS = new Set<string>(NBA_SYMBOL_OPTIONS.map((o) => o.id));
const VALID_BADGE_STYLES = new Set<string>(NBA_BADGE_STYLE_OPTIONS.map((o) => o.id));

export function isNbaSetId(value: unknown): value is NbaSetId {
  return typeof value === 'string' && VALID_SET_IDS.has(value);
}

export function isNbaCameoId(value: unknown): value is NbaCameoId {
  return typeof value === 'string' && VALID_CAMEO_IDS.has(value);
}

export function isNbaSymbolId(value: unknown): value is NbaSymbolId {
  return typeof value === 'string' && VALID_SYMBOL_IDS.has(value);
}

export function isNbaBadgeStyle(value: unknown): value is NbaBadgeStyle {
  return typeof value === 'string' && VALID_BADGE_STYLES.has(value);
}

export function getNbaSymbolEmoji(symbol: NbaSymbolId | string | undefined): string {
  const match = NBA_SYMBOL_OPTIONS.find((s) => s.id === symbol);
  return match ? match.emoji : '🏀';
}

/**
 * Derives a short episode prefix from a manifest episode_id.
 * Example: "ep01_dec20_2026" -> "ep01".
 */
export function deriveEpisodeShortId(episodeId: string): string {
  const trimmed = String(episodeId ?? '').trim();
  if (!trimmed) return 'ep01';
  const prefixMatch = /^([a-zA-Z]+\d+)/.exec(trimmed);
  if (prefixMatch) return prefixMatch[1].toLowerCase();
  const firstPart = trimmed.split('_')[0];
  return (firstPart || trimmed).toLowerCase();
}
