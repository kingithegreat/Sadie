/**
 * HomeBot Viral Clip Studio Chat Tools
 *
 * Lets users scan any local video for high-energy viral highlight moments,
 * render transformative 9:16 vertical or 16:9 remixed shorts with color
 * grading, pace boost, -14 LUFS audio mastering, hook banners & creator
 * attribution, and list exported clips.
 *
 * Tools:
 *   clip_detect_highlights — detect top viral moments in a local video
 *   clip_create_short      — render a transformative 9:16 or 16:9 short clip
 *   clip_batch_shorts      — auto-detect top 3–5 highlights and render all into shorts
 *   clip_install_ytdlp     — download & verify managed yt-dlp binary in one click
 *   clip_list_exports      — list rendered clips saved in Clip Studio
 */

import { ToolDefinition, ToolHandler } from './types';
import {
  detectVideoHighlights,
  getClipStudioStatus,
  installClipYtDlp,
  renderBatchTransformativeClips,
  renderTransformativeClip,
} from '../clip-studio';
import type { ClipColorGrade, ClipFramingMode } from '../../shared/clip-studio';

const FRAMING_VALUES: ClipFramingMode[] = [
  'blurred_backdrop_9x16',
  'center_punch_9x16',
  'landscape_16x9',
];

const COLOR_GRADE_VALUES: ClipColorGrade[] = [
  'cinematic_punch',
  'warm_amber',
  'high_contrast',
  'natural',
];

export const clipDetectHighlightsDef: ToolDefinition = {
  name: 'clip_detect_highlights',
  description:
    'Scan a local video file inside the user folder and detect the top high-energy, non-overlapping viral highlight windows using scene transitions and audio loudness peaks.',
  category: 'clips',
  parameters: {
    type: 'object',
    properties: {
      source_path: {
        type: 'string',
        description: 'Absolute path (inside the user home folder) to the source video file.',
      },
      target_clip_sec: {
        type: 'number',
        description: 'Target length for each highlight window in seconds (5 to 180, default 30).',
      },
      max_clips: {
        type: 'number',
        description: 'Maximum number of non-overlapping highlight windows to return (1 to 12, default 5).',
      },
    },
    required: ['source_path'],
  },
};

export const clipCreateShortDef: ToolDefinition = {
  name: 'clip_create_short',
  description:
    'Render a transformative short-form clip (9:16 1080x1920 vertical or 16:9 widescreen) from a local video with cinematic color grading, subtle dynamic zoom, optional pace boost, -14 LUFS loudness mastering, hook banner text, creator attribution, and optional commentary voiceover.',
  category: 'clips',
  parameters: {
    type: 'object',
    properties: {
      source_path: {
        type: 'string',
        description: 'Absolute path (inside the user home folder) to the source video file.',
      },
      start_sec: {
        type: 'number',
        description: 'Start timestamp in seconds (>= 0).',
      },
      duration_sec: {
        type: 'number',
        description: 'Duration to clip in seconds (between 5 and 180).',
      },
      title: {
        type: 'string',
        description: 'Optional display title for the exported clip.',
      },
      hook_banner_text: {
        type: 'string',
        description: 'Optional bold top hook banner burned into the clip (e.g. "WAIT FOR THE ENDING").',
      },
      credit_text: {
        type: 'string',
        description: 'Optional creator attribution badge placed in the lower corner (e.g. "Credit: @creator").',
      },
      framing: {
        type: 'string',
        enum: FRAMING_VALUES,
        description: 'Output framing mode: blurred_backdrop_9x16 (default), center_punch_9x16, or landscape_16x9.',
      },
      color_grade: {
        type: 'string',
        enum: COLOR_GRADE_VALUES,
        description: 'Color grading preset: cinematic_punch (default), warm_amber, high_contrast, or natural.',
      },
      pace_multiplier: {
        type: 'number',
        description: 'Subtle playback pace boost from 1.0 to 1.15 (default 1.0).',
      },
      dynamic_zoom: {
        type: 'boolean',
        description: 'Enable subtle progressive zoom push-in across the clip (default true).',
      },
      normalize_audio: {
        type: 'boolean',
        description: 'Apply -14 LUFS broadcast loudness mastering (default true).',
      },
      commentary_audio_path: {
        type: 'string',
        description: 'Optional path (inside user home folder) to a commentary voiceover audio file to mix over ducked source audio.',
      },
      encoder: {
        type: 'string',
        enum: ['auto', 'nvenc', 'cpu'],
        description: 'Video encoder preference: auto (NVENC with CPU fallback, default), nvenc, or cpu.',
      },
    },
    required: ['source_path', 'start_sec', 'duration_sec'],
  },
};

export const clipBatchShortsDef: ToolDefinition = {
  name: 'clip_batch_shorts',
  description:
    'Auto-detect the top 1–5 high-energy highlight windows in a local video and batch-render all of them sequentially into verified transformative 9:16 shorts (or 16:9 remixes) in one call.',
  category: 'clips',
  parameters: {
    type: 'object',
    properties: {
      source_path: {
        type: 'string',
        description: 'Absolute path (inside the user home folder) to the source video file.',
      },
      max_clips: {
        type: 'number',
        description: 'Number of top highlight shorts to render (clamped 1 to 5, default 3).',
      },
      target_clip_sec: {
        type: 'number',
        description: 'Target length for each short in seconds (5 to 180, default 30).',
      },
      framing: {
        type: 'string',
        enum: FRAMING_VALUES,
        description: 'Output framing mode: blurred_backdrop_9x16 (default), center_punch_9x16, or landscape_16x9.',
      },
      color_grade: {
        type: 'string',
        enum: COLOR_GRADE_VALUES,
        description: 'Color grading preset: cinematic_punch (default), warm_amber, high_contrast, or natural.',
      },
      pace_multiplier: {
        type: 'number',
        description: 'Subtle playback pace boost from 1.0 to 1.15 (default 1.0).',
      },
      dynamic_zoom: {
        type: 'boolean',
        description: 'Enable subtle progressive zoom push-in across each clip (default true).',
      },
      normalize_audio: {
        type: 'boolean',
        description: 'Apply -14 LUFS broadcast loudness mastering (default true).',
      },
      hook_banner_prefix: {
        type: 'string',
        description: 'Optional hook banner prefix applied to each short (e.g. "PART" renders "PART #1", "PART #2", ...).',
      },
      credit_text: {
        type: 'string',
        description: 'Optional creator attribution badge placed in the lower corner (e.g. "Credit: @creator").',
      },
      encoder: {
        type: 'string',
        enum: ['auto', 'nvenc', 'cpu'],
        description: 'Video encoder preference: auto (NVENC with CPU fallback, default), nvenc, or cpu.',
      },
    },
    required: ['source_path'],
  },
};

export const clipInstallYtDlpDef: ToolDefinition = {
  name: 'clip_install_ytdlp',
  description:
    'Download, install, and verify HomeBot’s managed yt-dlp binary into the app tools folder so trending video URLs can be ingested directly inside Clip Studio.',
  category: 'clips',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
};

export const clipListExportsDef: ToolDefinition = {
  name: 'clip_list_exports',
  description:
    'List rendered viral clips saved in HomeBot Clip Studio along with FFmpeg and yt-dlp readiness and the exports folder path.',
  category: 'clips',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
};

export const clipToolDefs: ToolDefinition[] = [
  clipDetectHighlightsDef,
  clipCreateShortDef,
  clipBatchShortsDef,
  clipInstallYtDlpDef,
  clipListExportsDef,
];

function formatClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

export const clipDetectHighlightsHandler: ToolHandler = async (args) => {
  try {
    const sourcePath = String(args.source_path ?? args.sourcePath ?? '').trim();
    if (!sourcePath) {
      return { success: false, error: 'source_path is required.' };
    }
    const targetClipSec =
      args.target_clip_sec !== undefined
        ? Number(args.target_clip_sec)
        : args.targetClipSec !== undefined
          ? Number(args.targetClipSec)
          : undefined;
    const maxClips =
      args.max_clips !== undefined
        ? Number(args.max_clips)
        : args.maxClips !== undefined
          ? Number(args.maxClips)
          : undefined;

    const highlights = await detectVideoHighlights(sourcePath, {
      targetClipSec,
      maxClips,
    });

    const summary =
      highlights.length > 0
        ? `Found ${highlights.length} highlight window(s). Top pick: ${formatClock(highlights[0].startSec)}–${formatClock(highlights[0].endSec)} (score ${highlights[0].score}, ${highlights[0].reason}).`
        : 'No highlight windows could be extracted from this video.';

    return {
      success: true,
      result: {
        sourcePath,
        count: highlights.length,
        highlights,
        message: summary,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to detect video highlights.',
    };
  }
};

export const clipCreateShortHandler: ToolHandler = async (args) => {
  try {
    const sourcePath = String(args.source_path ?? args.sourcePath ?? '').trim();
    if (!sourcePath) {
      return { success: false, error: 'source_path is required.' };
    }

    const startSec = Number(args.start_sec ?? args.startSec);
    const durationSec = Number(args.duration_sec ?? args.durationSec);

    const rawFraming = String(args.framing ?? 'blurred_backdrop_9x16') as ClipFramingMode;
    const framing: ClipFramingMode = FRAMING_VALUES.includes(rawFraming)
      ? rawFraming
      : 'blurred_backdrop_9x16';

    const rawGrade = String(args.color_grade ?? args.colorGrade ?? 'cinematic_punch') as ClipColorGrade;
    const colorGrade: ClipColorGrade = COLOR_GRADE_VALUES.includes(rawGrade)
      ? rawGrade
      : 'cinematic_punch';

    const rawEncoder = String(args.encoder ?? 'auto');
    const encoder: 'auto' | 'nvenc' | 'cpu' =
      rawEncoder === 'nvenc' || rawEncoder === 'cpu' ? rawEncoder : 'auto';

    const clip = await renderTransformativeClip({
      sourcePath,
      startSec,
      durationSec,
      title: args.title ? String(args.title) : undefined,
      hookBannerText:
        args.hook_banner_text !== undefined
          ? String(args.hook_banner_text)
          : args.hookBannerText !== undefined
            ? String(args.hookBannerText)
            : undefined,
      creditText:
        args.credit_text !== undefined
          ? String(args.credit_text)
          : args.creditText !== undefined
            ? String(args.creditText)
            : undefined,
      framing,
      colorGrade,
      paceMultiplier:
        args.pace_multiplier !== undefined
          ? Number(args.pace_multiplier)
          : args.paceMultiplier !== undefined
            ? Number(args.paceMultiplier)
            : 1.0,
      dynamicZoom:
        args.dynamic_zoom !== undefined
          ? Boolean(args.dynamic_zoom)
          : args.dynamicZoom !== undefined
            ? Boolean(args.dynamicZoom)
            : true,
      normalizeAudio:
        args.normalize_audio !== undefined
          ? Boolean(args.normalize_audio)
          : args.normalizeAudio !== undefined
            ? Boolean(args.normalizeAudio)
            : true,
      commentaryAudioPath:
        args.commentary_audio_path !== undefined
          ? String(args.commentary_audio_path)
          : args.commentaryAudioPath !== undefined
            ? String(args.commentaryAudioPath)
            : undefined,
      encoder,
    });

    const mb = (clip.sizeBytes / (1024 * 1024)).toFixed(2);
    return {
      success: true,
      result: {
        ...clip,
        message: `Rendered "${clip.title}" (${clip.width}x${clip.height}, ${clip.durationSec}s, ${mb} MB, ${clip.framing}) and verified output at ${clip.outputPath}.`,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to render transformative short clip.',
    };
  }
};

export const clipBatchShortsHandler: ToolHandler = async (args) => {
  try {
    const sourcePath = String(args.source_path ?? args.sourcePath ?? '').trim();
    if (!sourcePath) {
      return { success: false, error: 'source_path is required.' };
    }

    const maxClips =
      args.max_clips !== undefined
        ? Number(args.max_clips)
        : args.maxClips !== undefined
          ? Number(args.maxClips)
          : undefined;
    const targetClipSec =
      args.target_clip_sec !== undefined
        ? Number(args.target_clip_sec)
        : args.targetClipSec !== undefined
          ? Number(args.targetClipSec)
          : undefined;

    const rawFraming = String(args.framing ?? 'blurred_backdrop_9x16') as ClipFramingMode;
    const framing: ClipFramingMode = FRAMING_VALUES.includes(rawFraming)
      ? rawFraming
      : 'blurred_backdrop_9x16';

    const rawGrade = String(args.color_grade ?? args.colorGrade ?? 'cinematic_punch') as ClipColorGrade;
    const colorGrade: ClipColorGrade = COLOR_GRADE_VALUES.includes(rawGrade)
      ? rawGrade
      : 'cinematic_punch';

    const rawEncoder = String(args.encoder ?? 'auto');
    const encoder: 'auto' | 'nvenc' | 'cpu' =
      rawEncoder === 'nvenc' || rawEncoder === 'cpu' ? rawEncoder : 'auto';

    const batch = await renderBatchTransformativeClips({
      sourcePath,
      maxClips,
      targetClipSec,
      framing,
      colorGrade,
      paceMultiplier:
        args.pace_multiplier !== undefined
          ? Number(args.pace_multiplier)
          : args.paceMultiplier !== undefined
            ? Number(args.paceMultiplier)
            : 1.0,
      dynamicZoom:
        args.dynamic_zoom !== undefined
          ? Boolean(args.dynamic_zoom)
          : args.dynamicZoom !== undefined
            ? Boolean(args.dynamicZoom)
            : true,
      normalizeAudio:
        args.normalize_audio !== undefined
          ? Boolean(args.normalize_audio)
          : args.normalizeAudio !== undefined
            ? Boolean(args.normalizeAudio)
            : true,
      hookBannerPrefix:
        args.hook_banner_prefix !== undefined
          ? String(args.hook_banner_prefix)
          : args.hookBannerPrefix !== undefined
            ? String(args.hookBannerPrefix)
            : undefined,
      creditText:
        args.credit_text !== undefined
          ? String(args.credit_text)
          : args.creditText !== undefined
            ? String(args.creditText)
            : undefined,
      encoder,
    });

    if (batch.clips.length === 0 && batch.failedCount > 0) {
      return {
        success: false,
        error: `Batch render failed for all ${batch.failedCount} highlight(s): ${batch.errors.join('; ')}`,
      };
    }

    const message =
      batch.clips.length > 0
        ? `Batch rendered ${batch.clips.length} verified short(s)${batch.failedCount > 0 ? ` (${batch.failedCount} failed)` : ''}.`
        : 'No highlight shorts were rendered from this video.';

    return {
      success: true,
      result: {
        ...batch,
        renderedCount: batch.clips.length,
        message,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to batch render transformative shorts.',
    };
  }
};

export const clipInstallYtDlpHandler: ToolHandler = async () => {
  try {
    const res = await installClipYtDlp();
    if (!res.ok) {
      return {
        success: false,
        error: res.error || 'Failed to install managed yt-dlp.',
      };
    }
    return {
      success: true,
      result: {
        path: res.path,
        version: res.version,
        message: `Installed and verified yt-dlp${res.version ? ` (${res.version})` : ''} at ${res.path}.`,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to install managed yt-dlp.',
    };
  }
};

export const clipListExportsHandler: ToolHandler = async () => {
  try {
    const status = await getClipStudioStatus();
    return {
      success: true,
      result: {
        ...status,
        message:
          status.clipCount > 0
            ? `Found ${status.clipCount} exported clip(s) in ${status.exportsDir}.`
            : `No clips rendered yet. Exports will be saved to ${status.exportsDir}.`,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to list exported clips.',
    };
  }
};

export const clipToolHandlers: Record<string, ToolHandler> = {
  clip_detect_highlights: clipDetectHighlightsHandler,
  clip_create_short: clipCreateShortHandler,
  clip_batch_shorts: clipBatchShortsHandler,
  clip_install_ytdlp: clipInstallYtDlpHandler,
  clip_list_exports: clipListExportsHandler,
};
