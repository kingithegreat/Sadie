/**
 * HomeBot Hardwood Breakdown — Native NBA 3D Studio main-process engine.
 *
 * Manages episode manifests (`episodes/*.json`), user-uploaded cut NBA clips
 * (`<short_id>_clips/<slot_id>.mp4`), 3D Blender host & cameo rig inventory
 * (`rigs_3d/`), override render configs, full 3D episode production via
 * `scripts/produce_episode.py`, and single-clip kinetic overlay stamping via
 * `scripts/overlay_engine.py`.
 */

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveWithinHome } from './utils/path-guard';
import {
  NBA_CAMEO_OPTIONS,
  NBA_SHOW_BIBLE_PILL,
  NBA_STUDIO_DEFAULT_API_URL,
  deriveEpisodeShortId,
  isNbaBadgeStyle,
  isNbaCameoId,
  isNbaSetId,
  isNbaSymbolId,
  type NbaBadgeStyle,
  type NbaCameoId,
  type NbaClipSlot,
  type NbaEpisodeSummary,
  type NbaOverlayConfig,
  type NbaQuickOverlayRequest,
  type NbaQuickOverlayResult,
  type NbaRenderOverrideConfig,
  type NbaRenderRequest,
  type NbaRenderResult,
  type NbaRenderedOutput,
  type NbaRigStatus,
  type NbaSetId,
  type NbaSlotOverlayOverride,
  type NbaStudioCommandOptions,
  type NbaStudioCommandResult,
  type NbaStudioState,
  type NbaSymbolId,
} from '../shared/nba-studio';

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v']);
const EPISODE_RENDER_TIMEOUT_MS = 30 * 60 * 1000; // 30 min max for full Blender 3D + FFmpeg render
const QUICK_OVERLAY_TIMEOUT_MS = 3 * 60 * 1000; // 3 min max for single-clip overlay

const HOST_RIG_SPECS: ReadonlyArray<{ id: string; label: string; file: string }> = [
  { id: 'tray', label: 'Kev (Host · Left)', file: 'avatar_tray_3d.blend' },
  { id: 'marcus', label: 'Katt (Host · Right)', file: 'avatar_marcus_3d.blend' },
];

interface RawClipSlotManifest {
  slot_id?: unknown;
  label?: unknown;
  needed?: unknown;
  default_overlay?: {
    headline?: unknown;
    subline?: unknown;
    symbol?: unknown;
    badge?: unknown;
  };
}

interface RawSegmentManifest {
  id?: unknown;
  cameo?: unknown;
}

interface RawEpisodeManifest {
  episode_id?: unknown;
  title?: unknown;
  week_label?: unknown;
  channel_name?: unknown;
  watermark?: unknown;
  show_narrative?: unknown;
  default_set?: unknown;
  clip_slots?: unknown;
  segments?: unknown;
}

/**
 * Resolves the Hardwood Breakdown project root directory on disk.
 */
export function resolveNbaStudioRoot(projectRoot?: string): string {
  if (projectRoot && projectRoot.trim()) {
    return path.resolve(projectRoot.trim());
  }
  const envDir = process.env.HARDWOOD_BREAKDOWN_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'scratch', 'hardwood-breakdown');
}

function assertSafeId(value: string, fieldName: string): string {
  const cleaned = String(value ?? '').trim();
  if (!SAFE_ID_RE.test(cleaned)) {
    throw new Error(`Invalid ${fieldName}: "${cleaned}". Only letters, digits, hyphens, and underscores are allowed.`);
  }
  return cleaned;
}

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

/**
 * Resolves the clip upload folder for an episode.
 * Checks `<root>/<short_id>_clips`, `<root>/<episode_id>_clips`, and `<root>/clips/<episode_id>`,
 * preferring any existing directory and defaulting to `<root>/<short_id>_clips`.
 */
export function resolveEpisodeClipsDir(root: string, episodeId: string): string {
  const safeEp = assertSafeId(episodeId, 'episodeId');
  const shortId = deriveEpisodeShortId(safeEp);
  const candidates = [
    path.join(root, `${shortId}_clips`),
    path.join(root, `${safeEp}_clips`),
    path.join(root, 'clips', safeEp),
  ];

  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return dir;
      }
    } catch {
      // Try next candidate
    }
  }

  return candidates[0];
}

function findUploadedSlotFile(clipsDir: string, slotId: string): string | null {
  if (!fs.existsSync(clipsDir)) return null;
  const preferred = path.join(clipsDir, `${slotId}.mp4`);
  if (fs.existsSync(preferred)) {
    try {
      if (fs.statSync(preferred).isFile() && fs.statSync(preferred).size > 0) {
        return preferred;
      }
    } catch {
      // Fall through
    }
  }
  for (const ext of VIDEO_EXTENSIONS) {
    if (ext === '.mp4') continue;
    const candidate = path.join(clipsDir, `${slotId}${ext}`);
    if (fs.existsSync(candidate)) {
      try {
        if (fs.statSync(candidate).isFile() && fs.statSync(candidate).size > 0) {
          return candidate;
        }
      } catch {
        // Continue checking
      }
    }
  }
  return null;
}

function collectRenderedOutputs(root: string): NbaRenderedOutput[] {
  const results: NbaRenderedOutput[] = [];
  const seen = new Set<string>();
  const scanDirs = [
    path.join(root, 'outputs'),
    path.join(root, 'outputs', 'quick_overlays'),
    path.join(root, 'renders'),
    path.join(root, 'exports'),
  ];

  for (const dir of scanDirs) {
    if (!fs.existsSync(dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (path.extname(entry.name).toLowerCase() !== '.mp4') continue;
      const fullPath = path.join(dir, entry.name);
      const key = process.platform === 'win32' ? fullPath.toLowerCase() : fullPath;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.size <= 0) continue;
        results.push({
          name: entry.name,
          path: fullPath,
          sizeBytes: stat.size,
          updatedAt: stat.mtime.toISOString(),
        });
      } catch {
        // Ignore unreadable file
      }
    }
  }

  results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return results;
}

function parseEpisodeManifest(
  root: string,
  manifestPath: string,
  allOutputs: NbaRenderedOutput[],
): NbaEpisodeSummary | null {
  let raw: RawEpisodeManifest;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as RawEpisodeManifest;
  } catch {
    return null;
  }

  const fallbackId = path.basename(manifestPath, '.json');
  const episodeId =
    typeof raw.episode_id === 'string' && SAFE_ID_RE.test(raw.episode_id.trim())
      ? raw.episode_id.trim()
      : fallbackId;
  if (!SAFE_ID_RE.test(episodeId)) return null;

  const shortId = deriveEpisodeShortId(episodeId);
  const clipsDir = resolveEpisodeClipsDir(root, episodeId);

  const rawSlots = Array.isArray(raw.clip_slots) ? (raw.clip_slots as RawClipSlotManifest[]) : [];
  const clipSlots: NbaClipSlot[] = [];

  for (const slot of rawSlots) {
    if (!slot || typeof slot.slot_id !== 'string' || !SAFE_ID_RE.test(slot.slot_id.trim())) {
      continue;
    }
    const slotId = slot.slot_id.trim();
    const rawOverlay = slot.default_overlay ?? {};
    const symbol: NbaSymbolId = isNbaSymbolId(rawOverlay.symbol) ? rawOverlay.symbol : 'basketball';
    const defaultOverlay: NbaOverlayConfig = {
      headline: typeof rawOverlay.headline === 'string' ? rawOverlay.headline : '',
      subline: typeof rawOverlay.subline === 'string' ? rawOverlay.subline : '',
      symbol,
      badge: typeof rawOverlay.badge === 'string' ? rawOverlay.badge : 'BREAKING',
    };

    const existingFile = findUploadedSlotFile(clipsDir, slotId);
    let sizeBytes: number | undefined;
    let updatedAt: string | undefined;
    if (existingFile) {
      try {
        const stat = fs.statSync(existingFile);
        sizeBytes = stat.size;
        updatedAt = stat.mtime.toISOString();
      } catch {
        // Ignore stat error
      }
    }

    clipSlots.push({
      slotId,
      label: typeof slot.label === 'string' && slot.label.trim() ? slot.label.trim() : slotId,
      needed: typeof slot.needed === 'string' ? slot.needed.trim() : '',
      defaultOverlay,
      uploaded: !!existingFile,
      clipPath: existingFile,
      sizeBytes,
      updatedAt,
    });
  }

  const rawSegments = Array.isArray(raw.segments) ? (raw.segments as RawSegmentManifest[]) : [];
  const cameoSet = new Set<NbaCameoId>();
  for (const seg of rawSegments) {
    if (seg && isNbaCameoId(seg.cameo)) {
      cameoSet.add(seg.cameo);
    }
  }
  const activeCameos: NbaCameoId[] =
    cameoSet.size > 0 ? Array.from(cameoSet) : ['curry', 'lebron', 'barkley', 'stephena'];

  const lowerEp = episodeId.toLowerCase();
  const lowerShort = shortId.toLowerCase();
  const renderedOutputs = allOutputs
    .filter((o) => {
      const lower = o.name.toLowerCase();
      return lower.includes(lowerEp) || lower.includes(lowerShort);
    })
    .map((o) => o.path);

  const defaultSet: NbaSetId = isNbaSetId(raw.default_set) ? raw.default_set : 'home_studio';
  const uploadedCount = clipSlots.filter((s) => s.uploaded).length;

  return {
    episodeId,
    shortId,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : episodeId,
    weekLabel: typeof raw.week_label === 'string' ? raw.week_label.trim() : '',
    channelName:
      typeof raw.channel_name === 'string' && raw.channel_name.trim()
        ? raw.channel_name.trim()
        : 'HARDWOOD BREAKDOWN',
    watermark:
      typeof raw.watermark === 'string' && raw.watermark.trim()
        ? raw.watermark.trim()
        : 'HARDWOOD BREAKDOWN',
    showNarrative:
      typeof raw.show_narrative === 'string' && raw.show_narrative.trim()
        ? raw.show_narrative.trim()
        : 'Steph Curry is the undisputed GOAT — and we still love and respect LeBron.',
    defaultSet,
    clipsDir,
    manifestPath,
    segmentCount: rawSegments.length,
    clipSlots,
    uploadedCount,
    totalSlots: clipSlots.length,
    activeCameos,
    renderedOutputs,
  };
}

function scanRigs(root: string): NbaRigStatus[] {
  const rigsDir = path.join(root, 'rigs_3d');
  const rigs: NbaRigStatus[] = [];

  for (const host of HOST_RIG_SPECS) {
    const filePath = path.join(rigsDir, host.file);
    rigs.push({
      id: host.id,
      label: host.label,
      kind: 'host',
      file: host.file,
      present: fs.existsSync(filePath),
    });
  }

  for (const cameo of NBA_CAMEO_OPTIONS) {
    const filePath = path.join(rigsDir, cameo.rigFile);
    rigs.push({
      id: cameo.id,
      label: cameo.label,
      kind: 'cameo',
      file: cameo.rigFile,
      present: fs.existsSync(filePath),
    });
  }

  return rigs;
}

function scanSets(root: string): string[] {
  const setsDir = path.join(root, 'sets_3d');
  if (!fs.existsSync(setsDir)) return [];
  try {
    return fs
      .readdirSync(setsDir)
      .filter((f) => f.toLowerCase().endsWith('.blend'))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Inspects the Hardwood Breakdown workspace on disk: loads episode manifests,
 * detects uploaded clip slots, checks 3D Blender rigs & sets, and lists rendered outputs.
 */
export function getNbaStudioState(projectRoot?: string): NbaStudioState {
  const root = resolveNbaStudioRoot(projectRoot);
  const outputDir = path.join(root, 'outputs');

  if (!fs.existsSync(root)) {
    return {
      available: false,
      projectRoot: root,
      outputDir,
      rigs: scanRigs(root),
      setsPresent: [],
      producerReady: false,
      overlayEngineReady: false,
      episodes: [],
      renderedOutputs: [],
      showBiblePill: NBA_SHOW_BIBLE_PILL,
      error: `Hardwood Breakdown project folder not found at ${root}`,
    };
  }

  const renderedOutputs = collectRenderedOutputs(root);
  const episodesDir = path.join(root, 'episodes');
  const episodes: NbaEpisodeSummary[] = [];

  if (fs.existsSync(episodesDir)) {
    try {
      const files = fs
        .readdirSync(episodesDir)
        .filter((f) => f.toLowerCase().endsWith('.json'))
        .sort();

      for (const file of files) {
        const ep = parseEpisodeManifest(root, path.join(episodesDir, file), renderedOutputs);
        if (ep) episodes.push(ep);
      }
    } catch {
      // Ignore readdir failure
    }
  }

  return {
    available: true,
    projectRoot: root,
    outputDir,
    rigs: scanRigs(root),
    setsPresent: scanSets(root),
    producerReady: fs.existsSync(path.join(root, 'scripts', 'produce_episode.py')),
    overlayEngineReady: fs.existsSync(path.join(root, 'scripts', 'overlay_engine.py')),
    episodes,
    renderedOutputs,
    showBiblePill: NBA_SHOW_BIBLE_PILL,
  };
}

function validateSourceVideoPath(sourceVideoPath: string, explicitProjectRoot?: string): string {
  const trimmed = String(sourceVideoPath ?? '').trim();
  if (!trimmed) {
    throw new Error('Source video path is required.');
  }

  const homeCheck = resolveWithinHome(trimmed);
  let resolved: string;
  if ('resolved' in homeCheck) {
    resolved = homeCheck.resolved;
  } else if (explicitProjectRoot) {
    // Allow isolated temp directories when an explicit projectRoot is supplied (e.g. unit tests on Linux/CI).
    const candidate = path.resolve(trimmed);
    const tmpRoot = path.resolve(os.tmpdir());
    const projRoot = path.resolve(explicitProjectRoot);
    const relTmp = path.relative(tmpRoot, candidate);
    const relProj = path.relative(projRoot, candidate);
    const withinTmp = !relTmp.startsWith('..') && !path.isAbsolute(relTmp);
    const withinProj = !relProj.startsWith('..') && !path.isAbsolute(relProj);
    if (!withinTmp && !withinProj) {
      throw new Error(homeCheck.error);
    }
    resolved = candidate;
  } else {
    throw new Error(homeCheck.error);
  }

  if (!fs.existsSync(resolved)) {
    throw new Error(`Source video not found: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new Error(`Source path is not a file: ${resolved}`);
  }
  if (stat.size <= 0) {
    throw new Error('Source video file is empty.');
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!VIDEO_EXTENSIONS.has(ext)) {
    throw new Error(
      `Unsupported video format (${ext || 'unknown'}). Use .mp4, .mov, .webm, .mkv, .avi, or .m4v.`,
    );
  }
  return resolved;
}

/**
 * Copies a user-selected NBA video clip into the episode's clip folder as `<slotId>.mp4`
 * and returns the updated clip slot metadata.
 */
export function assignNbaClipSlot(
  episodeId: string,
  slotId: string,
  sourceVideoPath: string,
  projectRoot?: string,
): { ok: boolean; slot?: NbaClipSlot; clipsDir?: string; error?: string } {
  try {
    const safeEpisodeId = assertSafeId(episodeId, 'episodeId');
    const safeSlotId = assertSafeId(slotId, 'slotId');
    const root = resolveNbaStudioRoot(projectRoot);
    const resolvedSource = validateSourceVideoPath(sourceVideoPath, projectRoot);

    const state = getNbaStudioState(root);
    const episode = state.episodes.find((ep) => ep.episodeId === safeEpisodeId);
    if (!episode) {
      return { ok: false, error: `Episode "${safeEpisodeId}" not found in ${root}.` };
    }

    const existingSlot = episode.clipSlots.find((s) => s.slotId === safeSlotId);
    if (!existingSlot) {
      return {
        ok: false,
        error: `Clip slot "${safeSlotId}" does not exist in episode "${safeEpisodeId}".`,
      };
    }

    const clipsDir = resolveEpisodeClipsDir(root, safeEpisodeId);
    ensureDir(clipsDir);
    const destPath = path.join(clipsDir, `${safeSlotId}.mp4`);

    const sameFile =
      process.platform === 'win32'
        ? path.resolve(resolvedSource).toLowerCase() === path.resolve(destPath).toLowerCase()
        : path.resolve(resolvedSource) === path.resolve(destPath);

    if (!sameFile) {
      fs.copyFileSync(resolvedSource, destPath);
    }

    const stat = fs.statSync(destPath);
    const updatedSlot: NbaClipSlot = {
      ...existingSlot,
      uploaded: true,
      clipPath: destPath,
      sizeBytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
    };

    return { ok: true, slot: updatedSlot, clipsDir };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Failed to assign NBA clip slot.' };
  }
}

/**
 * Removes an uploaded clip file for the specified episode slot.
 */
export function removeNbaClipSlot(
  episodeId: string,
  slotId: string,
  projectRoot?: string,
): { ok: boolean; removed: boolean; slot?: NbaClipSlot; error?: string } {
  try {
    const safeEpisodeId = assertSafeId(episodeId, 'episodeId');
    const safeSlotId = assertSafeId(slotId, 'slotId');
    const root = resolveNbaStudioRoot(projectRoot);

    const clipsDir = resolveEpisodeClipsDir(root, safeEpisodeId);
    let removed = false;

    for (const ext of VIDEO_EXTENSIONS) {
      const target = path.join(clipsDir, `${safeSlotId}${ext}`);
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
        removed = true;
      }
    }

    const refreshed = getNbaStudioState(root);
    const episode = refreshed.episodes.find((ep) => ep.episodeId === safeEpisodeId);
    const slot = episode?.clipSlots.find((s) => s.slotId === safeSlotId);

    return { ok: true, removed, slot };
  } catch (err: any) {
    return { ok: false, removed: false, error: err?.message || 'Failed to remove NBA clip.' };
  }
}

/**
 * Builds the normalized override configuration object passed to `scripts/produce_episode.py`.
 */
export function buildNbaRenderOverrideConfig(
  req: NbaRenderRequest,
  episode?: NbaEpisodeSummary,
): NbaRenderOverrideConfig {
  const safeEpisodeId = assertSafeId(req.episodeId, 'episodeId');
  const setId: NbaSetId = isNbaSetId(req.setId)
    ? req.setId
    : episode?.defaultSet ?? 'home_studio';

  const rawCameos = Array.isArray(req.cameos)
    ? req.cameos.filter((c): c is NbaCameoId => isNbaCameoId(c))
    : episode?.activeCameos ?? ['curry', 'lebron', 'barkley', 'stephena'];
  const activeCameos = Array.from(new Set(rawCameos));

  const watermark =
    typeof req.watermark === 'string' && req.watermark.trim()
      ? req.watermark.trim()
      : episode?.watermark ?? 'HARDWOOD BREAKDOWN';

  const badgeStyle: NbaBadgeStyle = isNbaBadgeStyle(req.badgeStyle)
    ? req.badgeStyle
    : 'broadcast';

  const normalizedOverrides: Record<string, NbaSlotOverlayOverride> = {};
  if (req.slotOverrides && typeof req.slotOverrides === 'object') {
    for (const [slotId, override] of Object.entries(req.slotOverrides)) {
      if (!SAFE_ID_RE.test(slotId) || !override || typeof override !== 'object') continue;
      const clean: NbaSlotOverlayOverride = {};
      if (typeof override.headline === 'string' && override.headline.trim()) {
        clean.headline = override.headline.trim();
      }
      if (typeof override.subline === 'string' && override.subline.trim()) {
        clean.subline = override.subline.trim();
      }
      if (typeof override.badge === 'string' && override.badge.trim()) {
        clean.badge = override.badge.trim();
      }
      if (isNbaSymbolId(override.symbol)) {
        clean.symbol = override.symbol;
      }
      if (Object.keys(clean).length > 0) {
        normalizedOverrides[slotId] = clean;
      }
    }
  }

  return {
    episode_id: safeEpisodeId,
    set_id: setId,
    active_cameos: activeCameos,
    watermark,
    overlays: {
      enable_headlines: req.enableHeadlines !== false,
      enable_symbols: req.enableSymbols !== false,
      badge_style: badgeStyle,
    },
    render_shorts: req.renderShorts !== false,
    slot_overrides: normalizedOverrides,
    generated_at: new Date().toISOString(),
  };
}

/**
 * Persists the override JSON config under `<projectRoot>/workspace/configs/`
 * (outside `episodes/` so manifest discovery never treats it as an episode).
 */
export function writeNbaRenderOverrideConfig(
  req: NbaRenderRequest,
  projectRoot?: string,
): { configPath: string; config: NbaRenderOverrideConfig } {
  const root = resolveNbaStudioRoot(projectRoot);
  const state = getNbaStudioState(root);
  const episode = state.episodes.find((ep) => ep.episodeId === req.episodeId);
  const config = buildNbaRenderOverrideConfig(req, episode);

  const configDir = path.join(root, 'workspace', 'configs');
  ensureDir(configDir);
  const configPath = path.join(configDir, `${config.episode_id}_override.json`);
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');

  return { configPath, config };
}

function runPythonScript(
  cwd: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: boolean; code: number | null; stdout: string; stderr: string; timedOut: boolean; spawnError?: string }> {
  return new Promise((resolve) => {
    const child = spawn('python', args, {
      cwd,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUNBUFFERED: '1',
      },
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (res: {
      ok: boolean;
      code: number | null;
      stdout: string;
      stderr: string;
      timedOut: boolean;
      spawnError?: string;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Ignore kill error
      }
      finish({ ok: false, code: null, stdout, stderr, timedOut: true });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      finish({
        ok: false,
        code: null,
        stdout,
        stderr,
        timedOut: false,
        spawnError: err.message,
      });
    });

    child.on('close', (code) => {
      finish({
        ok: code === 0,
        code,
        stdout,
        stderr,
        timedOut: false,
      });
    });
  });
}

function extractOutputPathsFromLog(
  root: string,
  episodeId: string,
  stdout: string,
): { outputPath?: string; shortPath?: string } {
  let outputPath: string | undefined;
  let shortPath: string | undefined;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    const outMatch = /^(?:OUTPUT_PATH|EPISODE_OUTPUT|MASTER_OUTPUT)\s*[:=]\s*(.+)$/i.exec(trimmed);
    if (outMatch) {
      const candidate = path.isAbsolute(outMatch[1].trim())
        ? outMatch[1].trim()
        : path.resolve(root, outMatch[1].trim());
      if (fs.existsSync(candidate)) outputPath = candidate;
    }
    const shortMatch = /^(?:SHORT_PATH|SHORT_OUTPUT)\s*[:=]\s*(.+)$/i.exec(trimmed);
    if (shortMatch) {
      const candidate = path.isAbsolute(shortMatch[1].trim())
        ? shortMatch[1].trim()
        : path.resolve(root, shortMatch[1].trim());
      if (fs.existsSync(candidate)) shortPath = candidate;
    }
  }

  if (!outputPath || !shortPath) {
    const outputs = collectRenderedOutputs(root);
    const shortId = deriveEpisodeShortId(episodeId).toLowerCase();
    const lowerEp = episodeId.toLowerCase();
    const matching = outputs.filter((o) => {
      const lower = o.name.toLowerCase();
      return (lower.includes(lowerEp) || lower.includes(shortId)) && !lower.includes('_overlay');
    });
    if (!outputPath) {
      outputPath = matching.find((o) => !o.name.toLowerCase().includes('short'))?.path ?? matching[0]?.path;
    }
    if (!shortPath) {
      shortPath = matching.find((o) => o.name.toLowerCase().includes('short'))?.path;
    }
  }

  return { outputPath, shortPath };
}

/**
 * Writes the episode override config JSON and runs `python scripts/produce_episode.py`
 * to render the full 3D episode (plus optional Shorts).
 */
export async function renderNbaEpisode(
  req: NbaRenderRequest,
  projectRoot?: string,
): Promise<NbaRenderResult> {
  try {
    const safeEpisodeId = assertSafeId(req.episodeId, 'episodeId');
    const root = resolveNbaStudioRoot(projectRoot);
    if (!fs.existsSync(root)) {
      return { ok: false, error: `Hardwood Breakdown project root not found: ${root}` };
    }

    const { configPath } = writeNbaRenderOverrideConfig(req, root);
    const producerScript = path.join(root, 'scripts', 'produce_episode.py');
    if (!fs.existsSync(producerScript)) {
      return {
        ok: false,
        configPath,
        error: `Producer script not found at ${producerScript}.`,
      };
    }

    const res = await runPythonScript(
      root,
      ['scripts/produce_episode.py', '--episode', safeEpisodeId, '--config', configPath],
      EPISODE_RENDER_TIMEOUT_MS,
    );

    const combinedLog = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();

    if (res.spawnError) {
      return {
        ok: false,
        configPath,
        log: combinedLog,
        error: `Failed to start Python producer: ${res.spawnError}`,
      };
    }

    if (res.timedOut) {
      return {
        ok: false,
        configPath,
        log: combinedLog,
        error: '3D episode render timed out.',
      };
    }

    if (!res.ok) {
      const tail = (res.stderr || res.stdout).trim().split(/\r?\n/).slice(-4).join(' ');
      return {
        ok: false,
        configPath,
        log: combinedLog,
        error: `Episode render failed (exit ${res.code ?? 'unknown'}): ${tail || 'check render log'}`,
      };
    }

    const { outputPath, shortPath } = extractOutputPathsFromLog(root, safeEpisodeId, res.stdout);
    return {
      ok: true,
      outputPath,
      shortPath,
      configPath,
      log: combinedLog,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Unexpected error during NBA episode render.',
    };
  }
}

/**
 * Stamps kinetic headline, subline, badge, graphic symbol, and channel watermark
 * onto a single clip via `python scripts/overlay_engine.py`.
 */
export async function renderNbaQuickOverlay(
  opts: NbaQuickOverlayRequest,
  projectRoot?: string,
): Promise<NbaQuickOverlayResult> {
  try {
    const safeEpisodeId = assertSafeId(opts.episodeId, 'episodeId');
    const safeSlotId = assertSafeId(opts.slotId, 'slotId');
    const root = resolveNbaStudioRoot(projectRoot);
    if (!fs.existsSync(root)) {
      return { ok: false, error: `Hardwood Breakdown project root not found: ${root}` };
    }

    const state = getNbaStudioState(root);
    const episode = state.episodes.find((ep) => ep.episodeId === safeEpisodeId);
    const slot = episode?.clipSlots.find((s) => s.slotId === safeSlotId);

    let inputClip: string;
    if (opts.inputPath && opts.inputPath.trim()) {
      inputClip = validateSourceVideoPath(opts.inputPath, projectRoot);
    } else if (slot?.clipPath && fs.existsSync(slot.clipPath)) {
      inputClip = slot.clipPath;
    } else {
      const clipsDir = resolveEpisodeClipsDir(root, safeEpisodeId);
      const discovered = findUploadedSlotFile(clipsDir, safeSlotId);
      if (!discovered) {
        return {
          ok: false,
          error: `No uploaded clip found for slot "${safeSlotId}". Upload a video clip first.`,
        };
      }
      inputClip = discovered;
    }

    const overlayScript = path.join(root, 'scripts', 'overlay_engine.py');
    if (!fs.existsSync(overlayScript)) {
      return {
        ok: false,
        error: `Overlay engine script not found at ${overlayScript}.`,
      };
    }

    const outDir = path.join(root, 'outputs', 'quick_overlays');
    ensureDir(outDir);
    const outPath = path.join(outDir, `${safeEpisodeId}_${safeSlotId}_overlay.mp4`);

    const headlinesOn = opts.enableHeadlines !== false;
    const symbolsOn = opts.enableSymbols !== false;

    const headline = headlinesOn
      ? (opts.headline ?? slot?.defaultOverlay.headline ?? '').trim()
      : '';
    const subline = headlinesOn
      ? (opts.subline ?? slot?.defaultOverlay.subline ?? '').trim()
      : '';
    const badge = (opts.badge ?? slot?.defaultOverlay.badge ?? 'BREAKING').trim();
    const symbol = symbolsOn
      ? (isNbaSymbolId(opts.symbol) ? opts.symbol : slot?.defaultOverlay.symbol ?? 'basketball')
      : 'none';
    const watermark = (opts.watermark ?? episode?.watermark ?? 'HARDWOOD BREAKDOWN').trim();

    const args = [
      'scripts/overlay_engine.py',
      '--input',
      inputClip,
      '--output',
      outPath,
      '--headline',
      headline,
      '--subline',
      subline,
      '--badge',
      badge,
      '--symbol',
      symbol,
      '--watermark',
      watermark,
    ];

    const res = await runPythonScript(root, args, QUICK_OVERLAY_TIMEOUT_MS);
    const combinedLog = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();

    if (res.spawnError) {
      return {
        ok: false,
        log: combinedLog,
        error: `Failed to start Python overlay engine: ${res.spawnError}`,
      };
    }

    if (res.timedOut) {
      return {
        ok: false,
        log: combinedLog,
        error: 'Quick overlay render timed out.',
      };
    }

    if (!res.ok) {
      const tail = (res.stderr || res.stdout).trim().split(/\r?\n/).slice(-4).join(' ');
      return {
        ok: false,
        log: combinedLog,
        error: `Overlay engine failed (exit ${res.code ?? 'unknown'}): ${tail || 'check log'}`,
      };
    }

    if (!fs.existsSync(outPath)) {
      return {
        ok: false,
        log: combinedLog,
        error: `Overlay engine completed, but output file was not created at ${outPath}.`,
      };
    }

    return {
      ok: true,
      outputPath: outPath,
      log: combinedLog,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Unexpected error during quick overlay render.',
    };
  }
}

/**
 * Resolves the local FastAPI Hardwood Breakdown Studio server URL (default http://127.0.0.1:8787).
 * Restricts to loopback URLs by default for safety.
 */
export function resolveNbaStudioApiUrl(overrideUrl?: string): string {
  const raw = (overrideUrl || process.env.NBA_STUDIO_API_URL || NBA_STUDIO_DEFAULT_API_URL).trim();
  const normalized = raw.replace(/\/+$/, '');
  try {
    const parsed = new URL(normalized);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return NBA_STUDIO_DEFAULT_API_URL;
    }
    return normalized;
  } catch {
    return NBA_STUDIO_DEFAULT_API_URL;
  }
}

/**
 * Executes a natural-language command against the local FastAPI NBA Studio
 * (`POST /api/homebot/command`), such as:
 *   - "Generate today's NBA episode"
 *   - "Show me the funniest clips"
 *   - "Make the second host more savage"
 *   - "Regenerate the opening joke"
 *   - "Show me outstanding copyright issues"
 *   - "Render today's episode"
 *   - "Create five Shorts"
 *   - "Prepare the episode for YouTube"
 */
export async function runNbaStudioCommand(
  command: string,
  options?: NbaStudioCommandOptions,
): Promise<NbaStudioCommandResult> {
  const cleaned = String(command ?? '').trim();
  if (!cleaned) {
    return { ok: false, error: 'Command text cannot be empty.' };
  }

  const baseUrl = resolveNbaStudioApiUrl(options?.apiUrl);
  const endpoint = `${baseUrl}/api/homebot/command`;
  const token = (options?.token ?? process.env.STUDIO_API_TOKEN ?? '').trim();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token && token !== 'change-me-local-token') {
    headers['X-Studio-Token'] = token;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        command: cleaned,
        episode_id: options?.episodeId ?? null,
        intensity: options?.intensity ?? null,
        allow_fixture_fallback: options?.allowFixtureFallback !== false,
      }),
    });

    const text = await resp.text();
    let body: Record<string, any> = {};
    try {
      body = text ? (JSON.parse(text) as Record<string, any>) : {};
    } catch {
      body = { raw: text };
    }

    if (!resp.ok) {
      const detail =
        typeof body.detail === 'string'
          ? body.detail
          : typeof body.error === 'string'
            ? body.error
            : `Studio API returned HTTP ${resp.status}`;
      return { ok: false, command: cleaned, error: detail, data: body };
    }

    const episodeId =
      typeof body.episode_id === 'string'
        ? body.episode_id
        : typeof body.data?.episode_id === 'string'
          ? body.data.episode_id
          : undefined;

    return {
      ok: Boolean(body.ok ?? true),
      action: typeof body.action === 'string' ? body.action : undefined,
      command: cleaned,
      episodeId,
      summary: typeof body.summary === 'string' ? body.summary : undefined,
      data: body,
      error: body.ok === false ? String(body.summary || body.detail || 'Command failed.') : undefined,
    };
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      command: cleaned,
      error: isAbort
        ? `NBA Studio API request timed out (${baseUrl}).`
        : `Could not reach Hardwood Breakdown Studio API at ${baseUrl}. Launch start_studio.bat first (${err?.message || 'connection refused'}).`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One-click helper to fetch today's live NBA slate & generate Katt & Kev's
 * full verified daily episode + 3 YouTube thumbnail concepts via the FastAPI studio.
 */
export async function generateTodayNbaShow(
  options?: NbaStudioCommandOptions,
): Promise<NbaStudioCommandResult> {
  return runNbaStudioCommand("Generate today's NBA episode", options);
}
