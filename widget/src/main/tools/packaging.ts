/**
 * HomeBot YouTube Packaging & Thumbnail Studio Chat Tools
 *
 * Generates high-CTR titles, scaled chapter timestamps, SEO description,
 * deduplicated tags & hashtags, and a rendered PNG thumbnail (1280x720 or
 * 1080x1920) for any local video inside the user's home folder.
 *
 * Tools:
 *   media_create_youtube_package — generate titles, chapters, SEO description & thumbnail PNG
 */

import { ToolDefinition, ToolHandler } from './types';
import { createYouTubePackage } from '../youtube-packaging';
import type { YouTubePackageFormat } from '../../shared/youtube-packaging';

export const mediaCreateYouTubePackageDef: ToolDefinition = {
  name: 'media_create_youtube_package',
  description:
    'Create a complete YouTube packaging bundle for a local video inside the user home folder: 3 high-CTR title angles, scaled chapter timestamps, SEO description, deduplicated tags & hashtags, a rendered PNG thumbnail (1280x720 landscape or 1080x1920 short) with optional bold headline text, and a saved JSON package.',
  category: 'media',
  parameters: {
    type: 'object',
    properties: {
      video_path: {
        type: 'string',
        description: 'Absolute path (inside the user home folder) to the rendered video file.',
      },
      topic: {
        type: 'string',
        description: 'Topic or working title for the video (inferred from filename if omitted).',
      },
      channel_name: {
        type: 'string',
        description: 'Optional YouTube channel name for description CTA and branding tags.',
      },
      format: {
        type: 'string',
        enum: ['landscape', 'short'],
        description: 'Target YouTube format: landscape (1280x720 16:9) or short (1080x1920 9:16). Auto-detected from video dimensions if omitted.',
      },
      thumbnail_headline: {
        type: 'string',
        description: 'Optional bold centered text headline burned onto the thumbnail PNG (e.g. "THE HIDDEN TRUTH").',
      },
      duration_sec: {
        type: 'number',
        description: 'Optional fallback duration in seconds (real duration is probed from the video via FFmpeg).',
      },
      notes: {
        type: 'string',
        description: 'Optional extra context or key points to weave into the SEO description and tags.',
      },
    },
    required: ['video_path'],
  },
};

export const packagingToolDefs: ToolDefinition[] = [
  mediaCreateYouTubePackageDef,
];

export const mediaCreateYouTubePackageHandler: ToolHandler = async (args) => {
  try {
    const videoPath = String(args.video_path ?? args.videoPath ?? '').trim();
    if (!videoPath) {
      return { success: false, error: 'video_path is required.' };
    }

    const rawFormat = args.format !== undefined ? String(args.format).trim().toLowerCase() : '';
    const format: YouTubePackageFormat | undefined =
      rawFormat === 'landscape' || rawFormat === 'short' ? rawFormat : undefined;

    const rawDuration = args.duration_sec ?? args.durationSec;
    const durationSec =
      rawDuration !== undefined && Number.isFinite(Number(rawDuration))
        ? Number(rawDuration)
        : undefined;

    const pkg = await createYouTubePackage({
      videoPath,
      topic: args.topic !== undefined ? String(args.topic) : undefined,
      channelName:
        args.channel_name !== undefined
          ? String(args.channel_name)
          : args.channelName !== undefined
            ? String(args.channelName)
            : undefined,
      format,
      thumbnailHeadline:
        args.thumbnail_headline !== undefined
          ? String(args.thumbnail_headline)
          : args.thumbnailHeadline !== undefined
            ? String(args.thumbnailHeadline)
            : undefined,
      durationSec,
      notes: args.notes !== undefined ? String(args.notes) : undefined,
    });

    return {
      success: true,
      result: {
        ...pkg,
        message: `Created YouTube ${pkg.format} package (${pkg.titles.length} CTR titles, ${pkg.chapters.length} chapters, ${pkg.tags.length} tags) with verified thumbnail at ${pkg.thumbnailPath} and metadata at ${pkg.packageJsonPath}.`,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to generate YouTube package.',
    };
  }
};

export const packagingToolHandlers: Record<string, ToolHandler> = {
  media_create_youtube_package: mediaCreateYouTubePackageHandler,
};
