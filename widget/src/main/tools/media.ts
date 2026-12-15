/**
 * media.ts — Media Studio jobs, drivable from chat.
 *
 * Phase 1 of the Media Studio plan. The state machine lives in
 * ../media-studio.ts (pure rules, no I/O); this file adds persistence and the
 * tool surface, so the pipeline is reachable the same way everything else in
 * HomeBot is: by asking for it.
 *
 * The approval gate is enforced in the state machine, not here. That is
 * deliberate — a guardrail implemented in the tool layer would be bypassed by
 * the next caller that talks to the store directly.
 */

import * as fs from 'fs';
import { isScenePictureFailure, SCENE_PICTURE_FAILURE } from '../../shared/scene-picture-qa';
import { canEditMediaOutput, hasExternalMediaRenderer, resolveBurnSubtitles, resolveStudioOutputSpec, type StudioRenderedOutput, type StudioExportAttempt } from '../../shared/media-output';
import { resolveVisualStylePrompt } from '../../shared/media-styles';
import { resolveCaptionStyle } from '../../shared/caption-style';
import { createStudioExportReview } from '../movie/studio-export-review';
import { randomUUID } from 'crypto';
import * as path from 'path';
import { app } from 'electron';
import { assertMediaJobReviewable, mediaFileDigest, mediaJobSourceRevision, mediaJobInputRevision, mediaScriptDigest, readMediaJobExportState, snapshotMediaFile } from '../media-job-export-state';
import type { ToolDefinition, ToolHandler, ToolResult } from './types';
import { homebotWebhookHeaders } from '../webhook-auth';
import {
  createJob,
  transition,
  allowedNext,
  describeProgress,
  isValidState,
  type MediaJob,
  type MediaJobState,
  type MediaFormat,
} from '../media-studio';

// ---- Store (mirrors automation.ts: atomic write, corrupt-file backup) ----
const renderingJobs = new Set<string>();

function jobsFilePath(): string {
  try {
    return path.join(app.getPath('userData'), 'media-jobs.json');
  } catch {
    // app.getPath is absent in tests.
    return path.join(process.env.TEMP || '/tmp', 'homebot-media-jobs.json');
  }
}

export function readJobs(): MediaJob[] {
  try {
    const file = jobsFilePath();
    if (!fs.existsSync(file)) return [];
    const arr = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(arr)) return [];
    // The 'analysing' state was removed (it was enterable, terminal, and
    // consumed by nothing — a one-way trap door). A job persisted in it is in
    // fact a published video whose analysis never ran, so it reads back as
    // what is true: published. History keeps the record of where it went.
    let migrated = false;
    for (const j of arr) {
      if (j?.state === 'analysing') {
        j.state = 'published';
        migrated = true;
      }
    }
    for (const j of arr) {
      for (const variant of ['landscape', 'portrait', 'square']) {
        const saved = j?.variantExportAttempts?.[variant];
        if (saved && ['preparing', 'rendering', 'validating'].includes(saved.status) && !renderingJobs.has(j.id)) {
          j.variantExportAttempts[variant] = { ...saved, status: 'interrupted', finishedAt: new Date().toISOString(),
            error: 'The app stopped before this format finished. Its previous movie and other formats are kept. Retry this format when ready.' };
          migrated = true;
        }
      }
      if (j?.latestExportAttempt && ['preparing', 'rendering', 'validating'].includes(j.latestExportAttempt.status) && !renderingJobs.has(j.id)) {
        j.latestExportAttempt = { ...j.latestExportAttempt, status: 'interrupted', finishedAt: new Date().toISOString(),
          error: 'The app stopped before this export finished. Your previous movie is kept. Render again when ready.' };
        migrated = true;
      }
      if (typeof j?.renderPath === 'string' && /\.rejected\.mp4$/i.test(j.renderPath)) {
        j.rejectedRenderPath = j.renderPath;
        const name = j.renderedOutput?.filename;
        const old = typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.mp4$/.test(name) && !name.includes('.rejected.')
          ? path.join(mediaAssetsDir(j.id), name) : undefined;
        j.renderPath = old && fs.existsSync(old) ? old : undefined;
        migrated = true;
      }
    }
    if (migrated) {
      try { fs.copyFileSync(file, `${file}.analysing-backup-${Date.now()}`); } catch { /* best effort */ }
      writeJobs(arr);
    }
    return arr;
  } catch (e) {
    // Back up rather than discard — the next write would otherwise overwrite
    // recoverable work, and a media job can represent hours of rendering.
    try {
      const file = jobsFilePath();
      if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
    } catch { /* best effort */ }
    console.error('[Media Studio] media-jobs.json unreadable:', e);
    return [];
  }
}

export async function getMediaJobExportState(id: string) {
  const job = readJobs().find(item => item.id === id);
  if (!job) throw new Error('That video is no longer in the list.');
  return readMediaJobExportState(job, mediaAssetsDir(job.id));
}

export function writeJobs(jobs: MediaJob[]): void {
  const file = jobsFilePath();
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(jobs, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** Test seam — clears the store so suites do not leak into each other. */
export function __resetMediaJobsForTests(): void {
  try { fs.unlinkSync(jobsFilePath()); } catch { /* already gone */ }
}

function upsert(job: MediaJob): void {
  const jobs = readJobs();
  const i = jobs.findIndex(j => j.id === job.id);
  if (i >= 0) jobs[i] = job; else jobs.push(job);
  writeJobs(jobs);
}

/**
 * What a model says when it means "the one we have been talking about".
 *
 * Driving the pipeline from chat, the second turn is "Write the script for
 * IT". The model passes that through verbatim, no title matched, and the whole
 * chain stopped at the first stage with a job sitting right there.
 */
const VAGUE_JOB_REFERENCES = new Set([
  '', 'it', 'that', 'this', 'the video', 'the job', 'the short', 'my video', 'current', 'latest',
]);

/** Most recently touched — what "it" means when more than one job is open. */
function mostRecent(jobs: MediaJob[]): MediaJob {
  return [...jobs].sort((a, b) => {
    const at = (j: MediaJob) => j.history[j.history.length - 1]?.at ?? '';
    return at(b).localeCompare(at(a));
  })[0];
}

function findJob(idOrTitle: string): MediaJob | undefined {
  const jobs = readJobs();
  if (!jobs.length) return undefined;
  const needle = (idOrTitle || '').trim().toLowerCase();

  const exact = jobs.find(j => j.id.toLowerCase() === needle)
    ?? jobs.find(j => j.title.toLowerCase() === needle);
  if (exact) return exact;

  // With one job in flight a pronoun is unambiguous; with several, the one
  // most recently worked on is what a person means.
  if (VAGUE_JOB_REFERENCES.has(needle)) {
    return jobs.length === 1 ? jobs[0] : mostRecent(jobs);
  }

  // Guarded: `includes('')` is true for every title, so an empty argument used
  // to select the first job silently.
  if (!needle) return undefined;
  return jobs.find(j => j.title.toLowerCase().includes(needle));
}

/**
 * What happens after this tool, expressed as data — not as a hint sentence.
 *
 * Measured driving the pipeline from chat: a model that had just created a job
 * wrote ABOUT writing the script rather than calling the tool that writes it.
 * A "Next: ..." sentence in the result text is advisory; it competes with the
 * rest of the conversation for the model's attention and loses. A structured
 * `next` directive names the exact tool and the exact job id, so the follow-up
 * call needs no inference at all.
 *
 * Only stages with exactly one valid next tool carry a directive. Approval and
 * human-decision stages deliberately carry none — a directive there would be a
 * lie, and a model that follows directives would act on it.
 */
export interface MediaNextStep {
  tool: string;
  job: string;
}

/** The single tool that advances this job, or null where only a person may move it. */
export function nextToolFor(job: MediaJob): MediaNextStep | null {
  if (job.reviewSource && job.state === 'needs_revision') return null;
  switch (job.state) {
    case 'idea':
    case 'researching':
      return { tool: 'media_write_script', job: job.id };
    case 'script_draft':
    case 'script_qa':
      return { tool: 'media_narrate', job: job.id };
    case 'media_production':
      return { tool: 'media_render', job: job.id };
    case 'render_qa':
    case 'awaiting_approval':
    case 'needs_revision':
    case 'approved':
    case 'scheduled':
    default:
      return null;
  }
}

/**
 * The step after this one, named as the tool that performs it.
 *
 * Refusals already steer a model — "run media_write_script first" is enough to
 * redirect it. Successes said nothing, so a turn that had just advanced the
 * job left the model to infer the next stage from a pipeline it cannot see.
 * Measured driving this from chat: a 7B created the job and then wrote about
 * writing the script rather than calling the tool that writes it.
 *
 * One function, so the hint cannot drift away from the state machine the way a
 * sentence copied into six success messages would.
 */
function nextStepFor(job: MediaJob): string {
  if (job.reviewSource && job.state === 'needs_revision') return 'Changes requested. Open the source project to edit and export a new movie; this review keeps its original file.';
  switch (job.state) {
    case 'idea':
    case 'researching':
      return 'Next: write the script — media_write_script.';
    case 'script_draft':
    case 'script_qa':
      return 'Next: record the narration — media_narrate.';
    case 'media_production':
      return 'Next: render the video — media_render.';
    case 'render_qa':
      return 'Next: watch it, then approve with media_approve_job (or send it back with media_reject_job).';
    case 'awaiting_approval':
      return 'Waiting on a person: media_approve_job or media_reject_job. Nothing else may move it.';
    case 'needs_revision':
      return 'Next: revise the script — media_write_script.';
    case 'approved':
    case 'scheduled':
      return 'Publishing is a human decision and is switched off by default.';
    default:
      return '';
  }
}

/** Append the next step to a success message, when there is one to give. */
function withNextStep(lines: string[], job: MediaJob): string {
  const next = nextStepFor(job);
  return (next ? [...lines, '', next] : lines).join('\n');
}

/**
 * Attach the machine-readable next-step directive to a tool result.
 *
 * The result text carries the human hint (kept: people read transcripts, and
 * the existing tests pin it). The `next` field carries the same step as data
 * for the model: the tool result reaches it as JSON, so a structured directive
 * survives where a "Next: ..." sentence gets skimmed. Stages with no valid
 * next tool leave the result untouched — see nextToolFor.
 */
function withNextTool<T extends { success: boolean; result?: any }>(res: T, job: MediaJob): T {
  const next = nextToolFor(job);
  if (!next || !res.success) return res;
  const result = res.result;
  if (result !== null && typeof result === 'object' && !Array.isArray(result)) {
    return { ...res, result: { ...result, next } };
  }
  return { ...res, result: { text: typeof result === 'string' ? result : result, next } };
}

/** Shape the next-step directive asserts against in tests. */
export function __nextToolForTests(job: MediaJob): MediaNextStep | null {
  return nextToolFor(job);
}

/**
 * Per-job asset folder. Under userData rather than temp, because a rendered
 * narration is work product that should survive a reboot — temp is swept.
 */
function mediaAssetsDir(jobId: string): string {
  try {
    return path.join(app.getPath('userData'), 'media-assets', jobId);
  } catch {
    return path.join(process.env.TEMP || '/tmp', 'homebot-media-assets', jobId);
  }
}

/**
 * Bytes a job is holding on disk.
 *
 * Nothing ever deletes these. A minute of 1080x1920 is 10-20MB before the
 * scene images, so a channel that ships weekly quietly accumulates gigabytes
 * in AppData with no cap, no cleanup and — until now — no way to even see it.
 * Reported rather than enforced: a rendered video is work product, and
 * deleting a person's work to save disk is not a decision a tool should make
 * on its own.
 */
function assetsSizeBytes(jobId: string): number {
  const dir = mediaAssetsDir(jobId);
  let total = 0;
  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else { try { total += fs.statSync(full).size; } catch { /* vanished mid-walk */ } }
    }
  };
  walk(dir);
  return total;
}

function humanSize(bytes: number): string {
  if (bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function summarise(j: MediaJob): string {
  const size = assetsSizeBytes(j.id);
  const disk = size > 0 ? ` — ${humanSize(size)} on disk` : '';
  return `${j.title} [${j.format}] — ${describeProgress(j)}${disk} (id: ${j.id})`;
}

// ---- Tool definitions ----

export const createMediaJobDef: ToolDefinition = {
  name: 'media_create_job',
  description:
    'Start a new video in the Media Studio pipeline. Creates the job at the "idea" stage; ' +
    'it then moves through research, scripting, QA, production and render before reaching ' +
    'you for approval. Nothing is ever published without your explicit approval.',
  category: 'media',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Working title, e.g. "One-Minute Bible: Jonah"' },
      format: { type: 'string', description: '"short" (up to 90s) or "long" (over 90s). Auto-inferred from targetDurationSeconds if omitted.', enum: ['short', 'long'] },
      targetDurationSeconds: { type: 'number', description: 'Exact target length in seconds (any length: 15, 30, 60, 180, 300, 600, 900, etc.).' },
      visualStyle: { type: 'string', description: 'Visual style preset id (cinematic, documentary, anime, 3d_animated, modern_explainer, cyberpunk, noir, storybook, retro_vhs) or any custom art-direction description.' },
      tone: { type: 'string', description: 'Narrative tone preset id (engaging, storytelling, documentary, energetic, educational, dramatic) or custom tone guidance.' },
      brief: { type: 'string', description: 'Optional topic, outline, or angle for the video' },
      aspectRatio: {
        type: 'string',
        enum: ['16:9', '9:16', '1:1'],
        description: 'Video shape: "16:9" (landscape 1920x1080), "9:16" (vertical Shorts/Reels 1080x1920), or "1:1" (square 1080x1080). Preferred shorthand over building outputSpec manually.',
      },
      burnSubtitles: { type: 'boolean', description: 'Burn captions into the video; defaults to off for a new production.' },
      outputSpec: { type: 'object', description: 'Optional explicit output spec (1080p/720p): {schemaVersion:1,durationIntent:"short"|"long",variants:[{id:"landscape"|"portrait"|"square",aspectRatio:"16:9"|"9:16"|"1:1",width:1080,height:1920,fps:30,framing:{mode:"fit"|"crop",x:0.5,y:0.5}}]}. If omitted, aspectRatio automatically sets valid 1080p dimensions.' },
    },
    required: ['title'],
  },
};

export const listMediaJobsDef: ToolDefinition = {
  name: 'media_list_jobs',
  description:
    'List videos in the Media Studio, with the stage each has reached. Use this to answer ' +
    '"what videos are in progress", "what is waiting for approval", or "what failed".',
  category: 'media',
  parameters: {
    type: 'object',
    properties: {
      state: { type: 'string', description: 'Optional filter, e.g. "awaiting_approval", "failed", "published"' },
    },
    required: [],
  },
};

export const advanceMediaJobDef: ToolDefinition = {
  name: 'media_advance_job',
  description:
    'Move a video to its next pipeline stage. Refuses illegal jumps, and cannot approve a ' +
    'video — approval is a separate human decision made with media_approve_job.',
  category: 'media',
  parameters: {
    type: 'object',
    properties: {
      job: { type: 'string', description: 'Job id or title' },
      to: { type: 'string', description: 'Target stage, e.g. "researching", "script_draft", "awaiting_approval"' },
      note: { type: 'string', description: 'Optional reason, recorded in the job history' },
    },
    required: ['job', 'to'],
  },
};

export const approveMediaJobDef: ToolDefinition = {
  name: 'media_approve_job',
  description:
    'Approve a video that is waiting for review, allowing it to be scheduled and published. ' +
    'This is the human approval gate — only use it when the user has clearly said to approve.',
  category: 'media',
  requiresConfirmation: true,
  parameters: {
    type: 'object',
    properties: {
      job: { type: 'string', description: 'Job id or title' },
      note: { type: 'string', description: 'Optional note recorded with the approval' },
    },
    required: ['job'],
  },
};

export const rejectMediaJobDef: ToolDefinition = {
  name: 'media_reject_job',
  description:
    'Reject a video waiting for review, or send it back for revision. Use reason="revise" to ' +
    'send it back for another pass, or reason="reject" to close it.',
  category: 'media',
  requiresConfirmation: true,
  parameters: {
    type: 'object',
    properties: {
      job: { type: 'string', description: 'Job id or title' },
      reason: { type: 'string', description: '"revise" to send back, "reject" to close', enum: ['revise', 'reject'] },
      note: { type: 'string', description: 'What was wrong — recorded in the job history' },
    },
    required: ['job'],
  },
};

// ---- Handlers ----

const ok = (result: any): ToolResult => ({ success: true, result } as ToolResult);
const err = (error: string): ToolResult => ({ success: false, error } as ToolResult);

/**
 * Not everything thrown is an Error.
 *
 * msedge-tts rejects with a bare string, so `e.message` is undefined and the
 * user was told "Could not record the narration: undefined" — a message that
 * names the stage and then says nothing at all. Found by running the pipeline
 * for real; every mocked test passed.
 */
function errText(e: any): string {
  if (typeof e === 'string') return e;
  return e?.message || String(e ?? 'unknown error');
}

const CHAT_SHAPE_PRESETS = {
  '16:9': { id: 'landscape', aspectRatio: '16:9', width: 1920, height: 1080, defaultMode: 'fit' },
  '9:16': { id: 'portrait', aspectRatio: '9:16', width: 1080, height: 1920, defaultMode: 'crop' },
  '1:1': { id: 'square', aspectRatio: '1:1', width: 1080, height: 1080, defaultMode: 'crop' },
} as const;

function parseAspectRatioHint(value: unknown): '16:9' | '9:16' | '1:1' | undefined {
  const s = String(value || '').trim().toLowerCase();
  if (s === '16:9' || s === 'landscape' || s === 'widescreen') return '16:9';
  if (s === '9:16' || s === 'portrait' || s === 'vertical' || s === 'shorts' || s === 'reels') return '9:16';
  if (s === '1:1' || s === 'square') return '1:1';
  return undefined;
}

/**
 * Normalizes friendly chat tool inputs (`aspectRatio: "9:16"`, partial `outputSpec`,
 * or swapped portrait/landscape pixel dimensions) into a strictly valid 1080p/720p StudioOutputSpec.
 */
function normalizeChatOutputSpec(
  rawOutputSpec: unknown,
  rawAspectRatio: unknown,
  durationIntent: 'short' | 'long',
): unknown {
  if (rawOutputSpec === undefined && rawAspectRatio === undefined) return undefined;

  // Already strictly valid? Preserve untouched (keeps explicit 720p/1080p choices).
  if (rawOutputSpec !== undefined && typeof rawOutputSpec === 'object' && rawOutputSpec !== null) {
    try {
      return resolveStudioOutputSpec(rawOutputSpec, durationIntent);
    } catch {
      // Fall through to normalize partial/mis-dimensioned LLM specs below.
    }
  }

  const ratioFromArg = parseAspectRatioHint(rawAspectRatio) || parseAspectRatioHint(rawOutputSpec);
  if (ratioFromArg && (rawOutputSpec === undefined || typeof rawOutputSpec === 'string')) {
    const p = CHAT_SHAPE_PRESETS[ratioFromArg];
    return {
      schemaVersion: 1,
      durationIntent,
      variants: [
        {
          id: p.id,
          aspectRatio: p.aspectRatio,
          width: p.width,
          height: p.height,
          fps: 30,
          framing: { mode: p.defaultMode, x: 0.5, y: 0.5 },
        },
      ],
    };
  }

  if (rawOutputSpec && typeof rawOutputSpec === 'object' && !Array.isArray(rawOutputSpec)) {
    const obj = rawOutputSpec as Record<string, unknown>;
    const rawVariants = Array.isArray(obj.variants)
      ? obj.variants
      : obj.aspectRatio || obj.id
        ? [obj]
        : [];
    if (rawVariants.length > 0) {
      const normalizedVariants = rawVariants
        .map((entry: any) => {
          const ratio = parseAspectRatioHint(entry?.aspectRatio) || parseAspectRatioHint(entry?.id) || ratioFromArg;
          if (!ratio) return null;
          const p = CHAT_SHAPE_PRESETS[ratio];
          const w = Number(entry?.width);
          const h = Number(entry?.height);
          const is720p =
            w === Math.round((p.width * 2) / 3) && h === Math.round((p.height * 2) / 3);
          const mode = entry?.framing?.mode === 'fit' || entry?.framing?.mode === 'crop'
            ? entry.framing.mode
            : p.defaultMode;
          const fx = typeof entry?.framing?.x === 'number' && entry.framing.x >= 0 && entry.framing.x <= 1 ? entry.framing.x : 0.5;
          const fy = typeof entry?.framing?.y === 'number' && entry.framing.y >= 0 && entry.framing.y <= 1 ? entry.framing.y : 0.5;
          return {
            id: p.id,
            aspectRatio: p.aspectRatio,
            width: is720p ? Math.round((p.width * 2) / 3) : p.width,
            height: is720p ? Math.round((p.height * 2) / 3) : p.height,
            fps: 30 as const,
            framing: { mode, x: fx, y: fy },
          };
        })
        .filter(Boolean);
      if (normalizedVariants.length > 0) {
        return {
          schemaVersion: 1,
          durationIntent: obj.durationIntent === 'long' || obj.durationIntent === 'short' ? obj.durationIntent : durationIntent,
          variants: normalizedVariants,
        };
      }
    }
  }

  return rawOutputSpec;
}

const createMediaJobHandler: ToolHandler = async (args) => {
  try {
    const targetSec = typeof args.targetDurationSeconds === 'number' ? args.targetDurationSeconds : undefined;
    const inferredFormat: MediaFormat | undefined =
      args.format !== undefined
        ? (args.format === 'long' ? 'long' : 'short')
        : targetSec !== undefined
          ? (targetSec > 90 ? 'long' : 'short')
          : undefined;
    const durationIntent: 'short' | 'long' = inferredFormat ?? 'short';
    const normalizedOutputSpec = normalizeChatOutputSpec(args.outputSpec, args.aspectRatio, durationIntent);

    const job = createJob({
      title: String(args.title || ''),
      burnSubtitles: args.burnSubtitles,
      outputSpec: normalizedOutputSpec,
      format: inferredFormat,
      targetDurationSeconds: targetSec,
      visualStyle: typeof args.visualStyle === 'string' ? args.visualStyle : undefined,
      tone: typeof args.tone === 'string' ? args.tone : undefined,
      brief: args.brief ? String(args.brief) : undefined,
    });
    upsert(job);
    return withNextTool(
      ok(withNextStep([`Created "${job.title}" (${job.format}) at the idea stage. id: ${job.id}`], job)),
      job,
    );
  } catch (e: any) {
    return err(`media_create_job failed: ${errText(e)}`);
  }
};

const listMediaJobsHandler: ToolHandler = async (args) => {
  try {
    let jobs = readJobs();
    const filter = args.state ? String(args.state).trim().toLowerCase() : '';
    if (filter) jobs = jobs.filter(j => j.state === filter);
    if (jobs.length === 0) {
      return ok(filter ? `No videos are at "${filter}".` : 'No videos in the Media Studio yet.');
    }
    // Total at the end, because nothing else in the app shows what the Media
    // Studio is holding and it only ever grows.
    const total = jobs.reduce((sum, j) => sum + assetsSizeBytes(j.id), 0);
    const lines = jobs.map(summarise);
    if (total > 0) lines.push('', `${humanSize(total)} across ${jobs.length} video(s). media_delete_job frees a job's files.`);
    return ok(lines.join('\n'));
  } catch (e: any) {
    return err(`media_list_jobs failed: ${errText(e)}`);
  }
};

const advanceMediaJobHandler: ToolHandler = async (args) => {
  try {
    const job = findJob(String(args.job || ''));
    if (!job) return err(`No media job matching "${args.job}".`);

    const to = String(args.to || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!isValidState(to)) {
      return err(`"${args.to}" is not a pipeline stage. From "${job.state}" you can go to: ${allowedNext(job.state).join(', ') || '(nowhere — terminal)'}.`);
    }

    // The kill switch is read from settings here rather than defaulted true,
    // so "publishing is off" is a real user setting and not a flag a caller
    // can forget. transition() refuses the publishing states without it.
    const { getSettings } = await import('../config-manager');
    const publishingEnabled = !!(getSettings() as any)?.mediaPublishingEnabled;

    if (to === 'awaiting_approval' || to === 'approved') {
      await assertMediaJobReviewable(job);
      if (JSON.stringify(findJob(job.id)) !== JSON.stringify(job)) return err('This video changed during review. Reload it before continuing.');
    }
    const moved = transition(job, to as MediaJobState, {
      by: 'chat',
      note: args.note ? String(args.note) : undefined,
      publishingEnabled,
    });
    upsert(moved);
    return withNextTool(ok(withNextStep([`"${moved.title}" → ${describeProgress(moved)}`], moved)), moved);
  } catch (e: any) {
    // The state machine's messages already name the allowed next states.
    return err(errText(e));
  }
};

const approveMediaJobHandler: ToolHandler = async (args) => {
  try {
    const job = findJob(String(args.job || ''));
    if (!job) return err(`No media job matching "${args.job}".`);
    if (job.state !== 'awaiting_approval') {
      return err(`"${job.title}" is at ${describeProgress(job)}, not waiting for approval.`);
    }
    await assertMediaJobReviewable(job);
    if (JSON.stringify(findJob(job.id)) !== JSON.stringify(job)) return err('This video changed during review. Reload it before continuing.');
    const moved = transition(job, 'approved', {
      by: 'human', humanDecision: true, note: args.note ? String(args.note) : undefined,
    });
    upsert(moved);
    return ok(`Approved "${moved.title}". It can now be scheduled and published.`);
  } catch (e: any) {
    return err(errText(e));
  }
};

const rejectMediaJobHandler: ToolHandler = async (args) => {
  try {
    const job = findJob(String(args.job || ''));
    if (!job) return err(`No media job matching "${args.job}".`);
    const revise = String(args.reason || 'reject').toLowerCase() === 'revise';
    const target: MediaJobState = revise ? 'needs_revision' : 'rejected';
    const moved = transition(job, target, {
      by: 'human', humanDecision: true, note: args.note ? String(args.note) : undefined,
    });
    upsert(moved);
    return withNextTool(ok(revise
      ? withNextStep([`Sent "${moved.title}" back for revision.`], moved)
      : `Rejected "${moved.title}".`), moved);
  } catch (e: any) {
    return err(errText(e));
  }
};

export const writeMediaScriptDef: ToolDefinition = {
  name: 'media_write_script',
  description:
    'Research a video and write its narration script, using the model already configured. ' +
    'Moves the job to script_draft and reports any problems found (over-length, unverified ' +
    'claims). Does not approve or publish anything.',
  category: 'media',
  parameters: {
    type: 'object',
    properties: {
      job: { type: 'string', description: 'Job id or title' },
    },
    required: ['job'],
  },
};

const writeMediaScriptHandler: ToolHandler = async (args) => {
  try {
    const job = findJob(String(args.job || ''));
    if (!job) return err(`No media job matching "${args.job}".`);
    if (job.reviewSource) return err('This review keeps one saved movie. Write the script on its source project instead.');
    // A job can reach script_draft WITHOUT a script: the panel's generic
    // "Move to …" button advances the state and does none of the work. That
    // left a job wedged with no way out — media_narrate refused for having no
    // script, and scripting refused for being past the scripting stage.
    //
    // Reported from real use: "is there a god" sat in script draft offering
    // "Record narration", which answered "has no script yet".
    //
    // So writing IS allowed from the script stages, but only when there is no
    // script to lose. A job that already has one goes through needs_revision,
    // which is what that state is for.
    const atScriptStage = job.state === 'script_draft' || job.state === 'script_qa';
    const recoveringEmptyScript = atScriptStage && !job.script?.trim();
    if (
      !recoveringEmptyScript &&
      job.state !== 'idea' && job.state !== 'researching' && job.state !== 'needs_revision'
    ) {
      return err(
        `"${job.title}" is at ${describeProgress(job)} — scripting runs from idea, researching or needs_revision. ` +
        `To rewrite a script that already exists, send it back first with media_reject_job.`,
      );
    }

    // Imported here rather than at module load: this pulls in the LLM client,
    // and media.ts is loaded during tool registration at startup.
    const { generateResearch, generateScript, checkScript, estimateSpokenSeconds } =
      await import('../media-generate');

    const research = await generateResearch(job);
    const script = await generateScript(job, research.text);

    // Record the work first, then move the job — so a failed transition never
    // loses a script that cost real generation time.
    let updated: MediaJob = {
      ...job,
      script: script.text,
      sources: research.text.split('\n').filter(l => l.trim()).slice(0, 12),
    };
    if (recoveringEmptyScript) {
      // Already parked at the right stage — the state was reached without the
      // work, so filling in the work is the whole fix. Transitioning would
      // throw anyway: script_draft leads to script_qa or needs_revision, never
      // back to researching.
      updated = {
        ...updated,
        history: [
          ...updated.history,
          {
            at: new Date().toISOString(),
            from: updated.state,
            to: updated.state,
            by: 'script stage',
            note: `script filled in by ${script.via} (the stage had been reached without one)`,
          },
        ],
      };
      upsert(updated);
    } else {
      if (updated.state !== 'researching') {
        updated = transition(updated, 'researching', { by: 'script stage' });
      }
      updated = transition(updated, 'script_draft', { by: 'script stage', note: `written by ${script.via}` });
      upsert(updated);
    }

    const problems = checkScript(updated, script.text);
    const seconds = estimateSpokenSeconds(script.text);
    return withNextTool(ok(withNextStep([
      `Wrote a script for "${updated.title}" using ${script.via} (~${seconds}s spoken).`,
      problems.length ? `Worth checking:\n- ${problems.join('\n- ')}` : 'No problems found.',
      '',
      script.text,
    ], updated)), updated);
  } catch (e: any) {
    return err(`Could not write the script: ${errText(e)}`);
  }
};

export const narrateMediaJobDef: ToolDefinition = {
  name: 'media_narrate',
  description:
    'Record the narration for a video whose script is ready. Produces an audio file and ' +
    'moves the job to media_production. No account or API key is needed. The result names ' +
    'the engine that actually rendered — Kokoro requests fall back to Edge when the local ' +
    'model cannot run.',
  category: 'media',
  parameters: {
    type: 'object',
    properties: {
      job: { type: 'string', description: 'Job id or title' },
      voice: { type: 'string', description: 'Optional voice name; defaults to HomeBot\'s configured voice' },
      engine: {
        type: 'string',
        enum: ['edge', 'kokoro'],
        description: "Narration engine. 'kokoro' runs locally (English, downloads ≈90 MB of weights on first use); anything it cannot do falls back to 'edge'. Default: the saved narrationEngine preference.",
      },
    },
    required: ['job'],
  },
};

const narrateMediaJobHandler: ToolHandler = async (args) => {
  try {
    const job = findJob(String(args.job || ''));
    if (!job) return err(`No media job matching "${args.job}".`);
    if (job.reviewSource) return err('This review keeps one saved movie. Record narration on its source project instead.');
    if (!job.script?.trim()) {
      return err(`"${job.title}" has no script yet — run media_write_script first.`);
    }
    if (job.state !== 'script_draft' && job.state !== 'script_qa') {
      return err(`"${job.title}" is at ${describeProgress(job)} — narration runs from script_draft or script_qa.`);
    }

    // Imported lazily: voice.ts pulls in the TTS engine, and media.ts loads
    // during tool registration at startup.
    const { renderNarrationToFile } = await import('./voice');

    const dir = mediaAssetsDir(job.id);
    const out = path.join(dir, 'narration.mp3');
    const audio = await renderNarrationToFile(job.script, out, {
      voice: args.voice ? String(args.voice) : undefined,
      engine: args.engine === 'kokoro' || args.engine === 'edge' ? args.engine : undefined,
    });

    // Captions come from the script we already have, timed against the real
    // audio length — no speech recognition, because we are not recovering
    // unknown text, only its timing. Written next to the audio so the render
    // stage finds them without a separate step anyone could forget.
    //
    // The duration itself should come from measuring the real file, not from
    // assuming a bitrate: `audio.bytes` is only actually MP3-96kbit/s-shaped
    // for the edge engine. Kokoro writes a WAV at a very different effective
    // bitrate, so the byte-count estimate is roughly 4x too long for it —
    // wrong enough that the render-time duration-drift QA check would fail a
    // correctly-rendered Kokoro video against its own (short, correct) audio.
    const { buildCaptions } = await import('../media-captions');
    let measuredSeconds: number | null = null;
    try {
      const { findFfmpeg } = await import('../media-render');
      const { findManagedFfmpeg } = await import('../ffmpeg-setup');
      const { inspectRender } = await import('../media-qa');
      const ffmpeg = await findFfmpeg(findManagedFfmpeg());
      if (ffmpeg) {
        measuredSeconds = (await inspectRender(ffmpeg, audio.path)).durationSeconds;
      }
    } catch (e) {
      // Not fatal: media_render requires ffmpeg and will fail closed later if
      // it's genuinely missing, so falling back to the estimate here can never
      // let a bad duration slip through as a false QA pass.
      console.warn('[Media Studio] could not measure narration duration from the real file; using the bitrate estimate:', e);
    }
    const caps = buildCaptions(job.script, audio.bytes, { durationSeconds: measuredSeconds ?? undefined });
    const srtPath = path.join(dir, 'captions.srt');
    const vttPath = path.join(dir, 'captions.vtt');
    try {
      fs.writeFileSync(srtPath, caps.srt, 'utf8');
      fs.writeFileSync(vttPath, caps.vtt, 'utf8');
    } catch (e) {
      // Captions are not worth losing a finished narration over.
      console.error('[Media Studio] could not write captions:', e);
    }

    // Record the audio before transitioning, so a failed transition cannot
    // discard a render that took real time. `narratedWith` records WHICH
    // engine produced it — a Kokoro request that silently fell back to Edge
    // must be visible on the job, not discoverable by ear after publishing.
    let updated: MediaJob = {
      ...job,
      narrationPath: audio.path,
      narrationScriptHash: mediaScriptDigest(job.script),
      narratedWith: audio.engine,
      captionsPath: fs.existsSync(srtPath) ? srtPath : undefined,
      durationSeconds: Math.round(caps.durationSeconds),
    };
    if (updated.state === 'script_draft') {
      updated = transition(updated, 'script_qa', { by: 'narration stage' });
    }
    updated = transition(updated, 'media_production', { by: 'narration stage' });
    upsert(updated);

    const kb = Math.round(audio.bytes / 1024);
    // Report the MEASURED duration, not the word-count estimate — the estimate
    // was only ever a stand-in until real audio existed. Name the engine: a
    // Kokoro request answered by Edge is a fact the user needs, not trivia.
    return withNextTool(ok(withNextStep([
      `Recorded narration for "${updated.title}" — ${Math.round(caps.durationSeconds)}s, ${kb} KB, engine: ${audio.engine}.`,
      audio.engine === 'edge' && args.engine === 'kokoro'
        ? 'Requested Kokoro but it could not render — Edge was used instead (see the job record).'
        : `audio:    ${audio.path}`,
      updated.captionsPath ? `captions: ${updated.captionsPath} (${caps.cues.length} cues)` : 'captions: not written',
    ].filter(Boolean) as string[], updated)), updated);
  } catch (e: any) {
    return err(`Could not record the narration: ${errText(e)}`);
  }
};

export const setupMediaResearchDef: ToolDefinition = {
  name: 'media_setup_research',
  description:
    'Deploy the Media Studio research workflow to n8n, so scripts are written from real ' +
    'fetched sources instead of the model recalling facts. Optional — without it the ' +
    'research stage still works, just from the model alone. Also reports whether it is ' +
    'already deployed.',
  category: 'media',
  requiresConfirmation: true,
  parameters: { type: 'object', properties: {}, required: [] },
};

/**
 * Ask the deployed workflow one real question and check it answers with sources.
 *
 * A ping only proves something is registered on the path. This workflow
 * answered pings perfectly while returning an empty brief for every real
 * query, because the source it scraped served the n8n container a bot-check
 * page instead of results — so "deployed and answering" was true and useless
 * for the entire life of the feature.
 *
 * One query costs a couple of seconds at setup time and is the difference
 * between a health check and a health claim.
 */
async function researchActuallyReturnsSources(): Promise<{ ok: boolean; detail: string }> {
  try {
    const axios = (await import('axios')).default;
    const { MEDIA_RESEARCH_PATH } = await import('../n8n-media-workflows');
    const { getSettings } = await import('../config-manager');
    const base = String((getSettings() as any)?.n8nUrl || 'http://localhost:5678').replace(/\/$/, '');

    const res = await axios.post(
      `${base}/webhook/${MEDIA_RESEARCH_PATH}`,
      { topic: 'Book of Jonah' },
      { timeout: 45_000, validateStatus: () => true, headers: homebotWebhookHeaders() },
    );
    if (res.status !== 200) return { ok: false, detail: `the webhook answered HTTP ${res.status}` };

    const data: any = Array.isArray(res.data) ? res.data[0] : res.data;
    const sources = Array.isArray(data?.sources) ? data.sources : [];
    const text = String(data?.text || '').trim();
    if (!sources.length || !text) {
      return { ok: false, detail: `it returned ${sources.length} sources and ${text.length} characters of text` };
    }
    return { ok: true, detail: `a test query returned ${sources.length} sources` };
  } catch (e: any) {
    return { ok: false, detail: errText(e) };
  }
}

const setupMediaResearchHandler: ToolHandler = async () => {
  try {
    const { checkWebhook, describeWebhookStatus } = await import('../n8n-webhook-check');
    const { MEDIA_RESEARCH_PATH } = await import('../n8n-media-workflows');

    const before = await checkWebhook(MEDIA_RESEARCH_PATH, 'research for Media Studio scripts');
    if (before.status === 'n8n_unreachable') return err(describeWebhookStatus(before));

    if (before.status === 'available') {
      const proof = await researchActuallyReturnsSources();
      return proof.ok
        ? ok(`The research workflow is already deployed and working — ${proof.detail}`)
        : err(`The research workflow is deployed but returns nothing usable: ${proof.detail}`);
    }

    const { ensureMediaResearchWorkflow } = await import('../n8n-api');
    const res = await ensureMediaResearchWorkflow();
    if (!res.deployed) return err(`Could not deploy the research workflow: ${res.reason ?? 'unknown reason'}`);

    // Verify rather than assume: importing and activating can both succeed
    // while the webhook is still not registered until n8n reloads.
    const after = await checkWebhook(MEDIA_RESEARCH_PATH, 'research for Media Studio scripts');
    if (after.status !== 'available') {
      return ok(`Deployed, but the webhook is not answering yet (${after.status}). It usually registers once n8n reloads.`);
    }

    const proof = await researchActuallyReturnsSources();
    return proof.ok
      ? ok(`Research workflow deployed and working — ${proof.detail}. Scripts will now be written from fetched sources.`)
      : err(`Deployed and answering, but it returns nothing usable: ${proof.detail}`);
  } catch (e: any) {
    return err(`Could not set up the research workflow: ${errText(e)}`);
  }
};

const renderMediaJobDef: ToolDefinition = {
  name: 'media_render',
  description:
    'Render a narrated job into an actual video file: the narration audio over a background ' +
    'image with the captions burned in, sized for the format. Moves the job to render_qa. ' +
    'Needs ffmpeg installed; says so plainly if it is missing.',
  category: 'media',
  parameters: {
    type: 'object',
    properties: {
      job: { type: 'string', description: 'Job id or title' },
      image: { type: 'string', description: 'Optional single background image path' },
      variantId: { type: 'string', enum: ['landscape', 'portrait', 'square'], description: 'Retry only this saved output format. Omit to encode all explicitly selected formats.' },
      visuals: {
        type: 'string',
        enum: ['scenes', 'plain'],
        description: "'scenes' (default) generates a picture per scene from the script; 'plain' uses one backdrop",
      },
      regenerateScenes: { type: 'boolean', description: 'Explicitly regenerate this job\'s scene pictures, bypassing reused inputs and image cache for this render. Existing privacy and payment rules still apply.' },
      style: { type: 'string', description: 'Optional art direction for generated scenes' },
      zoom: { type: 'boolean', description: 'Slow zoom, single-image renders only. Default true.' },
      music: {
        type: 'boolean',
        description:
          'Mix background music under the narration, from the folder set in Settings. ' +
          'Defaults to the Settings choice; pass false to render this one silent.',
      },
      track: {
        type: 'string',
        description:
          'Specific music track filename from the folder set in Settings. ' +
          'Overrides the default seeded pick. Use media_list_music to see what is available.',
      },
    },
    required: ['job'],
  },
};

const renderMediaJobHandler: ToolHandler = async (args) => {
  const job = findJob(String(args.job || ''));
  if (!job) return err(`No media job matching "${args.job}".`);
  if (job.reviewSource) return err('This review keeps one saved movie. Render its source project to create a new review.');
  if (job.state !== 'media_production') return err(`"${job.title}" is at ${describeProgress(job)} — rendering runs from media_production.`);
  if (renderingJobs.has(job.id)) return err('This video is already rendering. Wait for its current export to finish.');
  renderingJobs.add(job.id);
  const batchId = randomUUID();
  let attempt: StudioExportAttempt = { id: batchId, status: 'preparing', sourceRevision: null, startedAt: new Date().toISOString() };
  let attempts: StudioExportAttempt[] = [];
  const record = (status: StudioExportAttempt['status'], error?: string, errorCode?: StudioExportAttempt['errorCode']) => {
    attempt.status = status;
    if (error) attempt.error = error;
    if (errorCode) attempt.errorCode = errorCode;
    if (status === 'succeeded' || status === 'failed') attempt.finishedAt = new Date().toISOString();
    const current = readJobs().find(item => item.id === job.id);
    if (current) upsert({ ...current, latestExportAttempt: { ...attempt },
      ...(attempt.variantId ? { variantExportAttempts: { ...current.variantExportAttempts, [attempt.variantId]: { ...attempt } } } : {}) });
  };
  try {
    record('preparing');
    const spec = job.outputSpec === undefined ? undefined : resolveStudioOutputSpec(job.outputSpec, job.format);
    const variants = spec?.variants ?? [undefined];
    if (args.variantId !== undefined && !variants.some(v => v?.id === args.variantId)) {
      throw new Error('Choose a saved output format to retry.');
    }
    const selected = args.variantId === undefined ? variants : variants.filter(v => v?.id === args.variantId);
    attempts = selected.map(v => ({ id: randomUUID(), status: 'preparing', sourceRevision: null,
      startedAt: attempt.startedAt, ...(v ? { variantId: v.id } : {}), ...(variants.length > 1 ? { batchId } : {}) }));
    for (const item of attempts) { attempt = item; record('preparing'); }
    const prepared = await prepareMediaJobInputs(args, job, attempts[0]);
    const results: ToolResult[] = [];
    for (let i = 0; i < selected.length; i++) {
      attempt = attempts[i];
      const variantJob = spec ? { ...job, outputSpec: { ...spec, variants: [selected[i]!] } } : job;
      const result = await renderMediaJobAttempt(variantJob, attempt, record, prepared, variants.length > 1 || !!job.perExportReview);
      record(result.success ? 'succeeded' : 'failed', result.success ? undefined : String(result.error || 'The export did not finish.'));
      results.push(result);
    }
    if (variants.length === 1) return results[0];
    const success = results.every(result => result.success);
    attempt = { id: batchId, status: 'preparing', sourceRevision: null, startedAt: attempts[0].startedAt };
    const errors = results.filter(result => !result.success).map(result => result.error).join('\n');
    record(success ? 'succeeded' : 'failed', success ? undefined : errors);
    return { success, ...(success ? {} : { error: errors }), result: {
      variants: results.map((result, i) => ({ variantId: selected[i]!.id, ...result })),
      message: `${results.filter(result => result.success).length} of ${results.length} selected formats exported. Review each saved movie separately; nothing is approved or published automatically.`,
    } };
  } catch (e: any) {
    const message = `Could not render the video: ${errText(e)}`;
    try {
      const sourceCode = isScenePictureFailure(e) ? SCENE_PICTURE_FAILURE : undefined;
      for (const item of attempts.filter(item => ['preparing', 'rendering', 'validating'].includes(item.status))) { attempt = item; record('failed', message, sourceCode); }
      record('failed', message, sourceCode);
    } catch { /* Preparing record recovers as interrupted after restart. */ }
    return { ...err(message), ...(typeof e?.code === 'string' ? { code: e.code } : {}) };
  } finally { renderingJobs.delete(job.id); }
};

async function prepareMediaJobInputs(args: Record<string, any>, job: MediaJob, attempt: StudioExportAttempt) {
    if (!job.narrationPath || !fs.existsSync(job.narrationPath)) {
      throw new Error(`"${job.title}" has no narration audio yet — run media_narrate first.`);
    }
    if (job.script && job.narrationScriptHash && job.narrationScriptHash !== mediaScriptDigest(job.script)) {
      throw new Error('The script changed after narration was recorded. Record narration again before rendering this revision.');
    }
    const dir = mediaAssetsDir(job.id);
    const snapshotDir = path.join(dir, `inputs-${attempt.id}`);
    fs.mkdirSync(snapshotDir, { recursive: true });
    const audioPath = snapshotMediaFile(job.narrationPath, snapshotDir, 'narration');
    const captionsPath = job.captionsPath && fs.existsSync(job.captionsPath) && fs.statSync(job.captionsPath).size > 0
      ? snapshotMediaFile(job.captionsPath, snapshotDir, 'captions') : null;
    const requestedImage = args.image ? String(args.image) : args.visuals !== undefined ? null : job.renderInputs?.imagePath ?? null;
    if (requestedImage && !fs.existsSync(requestedImage)) throw new Error(`No image at ${requestedImage}.`);
    const image = requestedImage ? snapshotMediaFile(requestedImage, snapshotDir, 'image') : null;
    const outputSpec = job.outputSpec === undefined ? undefined : resolveStudioOutputSpec(job.outputSpec, job.format);
    const outputVariant = outputSpec?.variants[0];

    const {
      findFfmpeg, FFMPEG_MISSING_MESSAGE,
    } = await import('../media-render');

    // The copy "Set it up for me" downloads lives in userData, not on PATH, so
    // it has to be handed to the finder — otherwise the download succeeds and
    // rendering still reports ffmpeg missing.
    const { findManagedFfmpeg } = await import('../ffmpeg-setup');
    const ffmpeg = await findFfmpeg(findManagedFfmpeg());
    // Not an error in the job's sense: nothing is wrong with the video, a tool
    // is missing from the machine. Leave the job where it is so rendering can
    // simply be retried once ffmpeg is there.
    if (!ffmpeg) throw new Error(FFMPEG_MISSING_MESSAGE);

    const { inspectRender } = await import('../media-qa');
    // Saved jobs historically round this value. Measuring before generation
    // prevents both a silent tail and cutting fractional seconds off speech.
    let narrationSeconds = job.durationSeconds || 60;
    if (outputVariant) {
      const sourceAudio = await inspectRender(ffmpeg, audioPath);
      if (!sourceAudio.hasAudio || typeof sourceAudio.durationSeconds !== 'number' ||
          !Number.isFinite(sourceAudio.durationSeconds) || sourceAudio.durationSeconds <= 0) {
        throw new Error('Could not measure the narration length. Check the audio before exporting.');
      }
      narrationSeconds = sourceAudio.durationSeconds;
    }

    // Background music, from the user's own folder. Chosen by the job's seed so
    // a re-render of the same video reuses the same track — a re-render should
    // be a re-render, not a different video.
    const { getSettings: getMediaSettings } = await import('../config-manager');
    const { chooseMusic } = await import('../media-music');
    const { seedForVideo: seedForMusic } = await import('../media-visuals');
    const mediaSettings = getMediaSettings();
    const musicWanted = args.music === undefined
      ? !!mediaSettings?.mediaMusicEnabled
      : Boolean(args.music);

    // A specific track the caller asked for. Validated against the folder so
    // the model cannot invent a path that does not exist.
    const requestedTrack = args.track ? String(args.track).trim() : '';
    let music = chooseMusic({
      enabled: musicWanted,
      folder: mediaSettings?.mediaMusicFolder || '',
      seed: seedForMusic(job.id),
    });
    if (requestedTrack && musicWanted) {
      const { listMusicTracks } = await import('../media-music');
      const folder = (mediaSettings?.mediaMusicFolder || '').trim();
      const tracks = listMusicTracks(folder);
      const found = tracks.find(t => path.basename(t).toLowerCase() === requestedTrack.toLowerCase());
      if (found) {
        music = { path: found, available: tracks.length };
      } else if (tracks.length > 0) {
        music = { path: null, available: tracks.length, reason: `"${requestedTrack}" is not in the music folder — use media_list_music to see what is` };
      }
    }

    if (job.renderInputs && args.music === undefined && args.track === undefined) {
      if (job.renderInputs.musicPath && !fs.existsSync(job.renderInputs.musicPath)) {
        throw new Error('The saved music track is missing. Restore it or explicitly choose different music before retrying.');
      }
      music = { path: job.renderInputs.musicPath, available: job.renderInputs.musicPath ? 1 : 0 };
    }

    // A reason, never a failure: a silent video is a legitimate outcome, and
    // the point of saying so is that "I chose no music" is distinguishable from
    // "it tried and quietly gave up".
    const musicNote = music.path
      ? `music: ${path.basename(music.path)}`
      : (music.reason ? `no music — ${music.reason}` : '');

    const musicPath = music.path ? snapshotMediaFile(music.path, snapshotDir, 'music') : null;
    const shape = outputVariant?.aspectRatio ?? (job.format === 'long' ? 'long' : 'short');
    // An empty file (a script that produced zero cues, or a write that landed
    // partway) is not a usable captions track. Treating it as one used to hand
    // ffmpeg's subtitles filter a file it cannot parse — "Unable to open ...
    // Error initializing filters" — which crashed the WHOLE render instead of
    // failing the specific, nameable QA check below.
    // A picture per scene, unless asked for a plain backdrop or handed a
    // single image. Best-effort: every failure here degrades the look and
    // none of them stops the video being made.
    let concatPath: string | null = null;
    let visualNote = '';
    // Kept so the panel can show the slides. Declared out here because the
    // scene block below is conditional and the transition happens after it.
    let scenePaths: Array<string | null> | undefined;
    const visuals = String(args.visuals ?? job.renderInputs?.visuals ?? 'scenes');
    const zoom = args.zoom === undefined ? job.renderInputs?.zoom ?? true : Boolean(args.zoom);
    const rawStyle = args.style ? String(args.style) : (job.renderInputs?.style ?? job.visualStyle);
    const style = resolveVisualStylePrompt(rawStyle);
    const wantScenes = visuals === 'scenes' && !image;
    if (args.regenerateScenes !== undefined && typeof args.regenerateScenes !== 'boolean') throw new Error('Scene regeneration must be an explicit choice.');
    const regenerateScenes = args.regenerateScenes === true;
    if (regenerateScenes && (!wantScenes || hasExternalMediaRenderer(job))) throw new Error('Scene regeneration applies only to HomeBot scene pictures, not a plain background, supplied artwork or external renderer.');
    if (wantScenes && captionsPath) {
      const { groupCues, buildConcatFileContent, timelineFromCues, dimensionsFor } = await import('../media-render');
      const { generateSceneImages, fillMissingImages, seedForVideo, defaultImageCacheDir } = await import('../media-visuals');
      const { parseSrtCues } = await import('../media-captions');

      const cues = parseSrtCues(fs.readFileSync(captionsPath, 'utf8'));
      const scenes = groupCues(cues, 5);
      if (scenes.length) {
        const { w, h } = outputVariant ? { w: outputVariant.width, h: outputVariant.height } : dimensionsFor(shape);
        const imageScale = Math.min(1, 1024 / Math.max(w, h));
        const reusable = !regenerateScenes && job.renderInputs?.scenePaths.length === scenes.length &&
          args.visuals === undefined && args.style === undefined && args.image === undefined &&
          (job.renderInputs?.inputRevision ? job.renderInputs.inputRevision === await mediaJobInputRevision(job)
            : !!job.latestExportAttempt?.sourceRevision && job.latestExportAttempt.sourceRevision === await mediaJobSourceRevision(job));
        const images = reusable ? job.renderInputs!.scenePaths.map((file, index) => ({ path: file, index })) : await generateSceneImages({
          scenes,
          videoTitle: job.title,
          outDir: path.join(snapshotDir, 'scenes'),
          // Generators cap at 1024; the renderer scales and crops to fill.
          width: outputVariant ? Math.round(w * imageScale) : Math.min(w, 1024),
          height: outputVariant ? Math.round(h * imageScale) : Math.min(h, 1024),
          style,
          // One seed for the whole video, derived from its identity, so the
          // scenes look like each other and a re-render reproduces them.
          seed: seedForVideo(job.id),
          // A re-render after tweaking timing/text regenerates every scene
          // from scratch without this — most prompts didn't change, and each
          // one is a call to a free, unSLA'd, queue-based provider.
          cacheDir: regenerateScenes ? null : defaultImageCacheDir(),
          fallbackPlates: true,
        });
        const frozenImages = images.map((entry, index) => ({ ...entry,
          path: entry.path && fs.existsSync(entry.path) ? snapshotMediaFile(entry.path, snapshotDir, `scene-${index}`) : null }));
        // Inspect every frozen source, including cached/reused bytes whose original
        // generation provenance may be absent. Captions cannot supply scene art.
        const { preflightScenePictures } = await import('../media-scene-source-qa');
        await preflightScenePictures(ffmpeg, frozenImages);
        const filled = fillMissingImages(frozenImages);
        const made = filled.filter(Boolean).length;
        // Record the slides whether or not the concat file gets built: if every
        // image failed, an empty list is still the honest answer, and the panel
        // says so rather than showing nothing and looking broken.
        scenePaths = frozenImages.map(i => i.path);
        if (made) {
          // The narration length, so the scenes cover the pauses too and the
          // render is not trimmed back to the spoken total.
          const timeline = timelineFromCues(
            scenes,
            i => filled[i],
            outputVariant ? Math.round(narrationSeconds * 1000)
              : job.durationSeconds ? Math.round(job.durationSeconds * 1000) : undefined,
          );
          concatPath = path.join(snapshotDir, 'scenes.txt');
          fs.writeFileSync(concatPath, buildConcatFileContent(timeline), 'utf8');
          const failed = images.filter(i => !i.path).length;
          visualNote = `${scenes.length} scenes` + (failed ? `, ${failed} image(s) failed and reuse a neighbour` : '');
        } else {
          visualNote = 'scene images all failed — rendered on the plain backdrop';
        }
      }
    }

    const renderInputs: NonNullable<MediaJob['renderInputs']> = { imagePath: requestedImage, scenePaths: scenePaths ?? [], musicPath: music.path, zoom, visuals, style };
    renderInputs.inputRevision = await mediaJobInputRevision({ ...job, narrationPath: audioPath,
      captionsPath: captionsPath ?? undefined }, { ...renderInputs, imagePath: image, musicPath }) ?? undefined;
    const beforeEncode = readJobs().find(item => item.id === job.id);
    if (!beforeEncode) throw new Error('This job was removed while preparing. No job was recreated.');
    upsert({ ...beforeEncode, renderInputs });
    return { dir, audioPath, captionsPath, image, musicPath, ffmpeg, narrationSeconds, music,
      scenePaths, visualNote, musicNote, concatPath, zoom, renderInputs };
}

async function renderMediaJobAttempt(
  job: MediaJob, attempt: StudioExportAttempt,
  record: (status: StudioExportAttempt['status'], error?: string) => void,
  prepared: Awaited<ReturnType<typeof prepareMediaJobInputs>>, batch: boolean,
): Promise<ToolResult> {
  try {
    const { dir, audioPath, captionsPath, image, musicPath, ffmpeg, narrationSeconds, music,
      scenePaths, visualNote, musicNote, concatPath, zoom, renderInputs } = prepared;
    const { renderVideo, subtitleStyleFor } = await import('../media-render');
    const { inspectRender, evaluateRenderQa, describeQa } = await import('../media-qa');
    const outputSpec = job.outputSpec === undefined ? undefined : resolveStudioOutputSpec(job.outputSpec, job.format);
    if (outputSpec && outputSpec.variants.length !== 1) throw new Error('Encode one selected format at a time.');
    const outputVariant = outputSpec?.variants[0];
    const shape = outputVariant?.aspectRatio ?? (job.format === 'long' ? 'long' : 'short');
    const exportId = attempt.id;
    attempt.exportId = exportId;
    const finalOut = path.join(dir, `video-${outputVariant?.id ?? 'legacy'}-${exportId}.mp4`);
    const out = path.join(dir, `video.rendering-${attempt.id}.mp4`);
    attempt.sourceRevision = await mediaJobSourceRevision({ ...job, narrationPath: audioPath,
      captionsPath: captionsPath ?? undefined }, { ...renderInputs, imagePath: image, musicPath });
    record('rendering');
    const rendered = await renderVideo({
      ffmpeg,
      audioPath,
      outputPath: out,
      shape,
      outputVariant,
      imagePath: image,
      captionsPath: resolveBurnSubtitles(job.burnSubtitles) ? captionsPath : null,
      subtitleStyle: subtitleStyleFor(shape, job.captionStyle),
      concatPath,
      durationSeconds: narrationSeconds,
      zoom,
      musicPath,
    });

    // The QA the `render_qa` state has always claimed and never done.
    //
    // A render can exit 0 and still be unwatchable: no audio track, digital
    // silence where the narration should be, the wrong frame size, or minutes
    // of picture after the speech ended. Asking a person to sit through one to
    // discover that is the expensive way to find out.
    //
    // A failed check does NOT throw away the file — it is on disk and named in
    // the reply, so a false negative costs a click, not a re-render.
    const { dimensionsFor: qaDimensions } = await import('../media-render');
    const { w: qaW, h: qaH } = outputVariant ? { w: outputVariant.width, h: outputVariant.height } : qaDimensions(shape);

    // Captions are burned in when they exist, but nothing has ever checked
    // that they actually do or that they cover the video — an unreadable or
    // truncated captions file has always looked identical to a good one.
    let captionCues: { count: number; lastCueEndSeconds: number } | null = null;
    if (captionsPath) {
      try {
        const { parseSrtCues } = await import('../media-captions');
        const cues = parseSrtCues(fs.readFileSync(captionsPath, 'utf8'));
        captionCues = cues.length
          ? { count: cues.length, lastCueEndSeconds: cues[cues.length - 1].endMs / 1000 }
          : { count: 0, lastCueEndSeconds: 0 };
      } catch {
        // An unreadable captions file is the same failure as a missing one.
        captionCues = { count: 0, lastCueEndSeconds: 0 };
      }
    }

    record('validating');
    let qa: { ok: boolean; failures: string[]; warnings: string[] };
    let measuredDuration: number | null = null;
    try {
      const { validateCompleteMediaDecode } = await import('../media-complete-decode');
      await validateCompleteMediaDecode(ffmpeg, rendered.path);
      const facts = await inspectRender(ffmpeg, rendered.path);
      measuredDuration = facts.durationSeconds;
      qa = evaluateRenderQa(facts, {
        width: qaW,
        height: qaH,
        narrationSeconds: outputVariant ? narrationSeconds : job.durationSeconds ?? null,
        hasMusic: !!music.path,
        captionCues: resolveBurnSubtitles(job.burnSubtitles) ? captionCues : undefined,
      });
      if (outputVariant && (typeof facts.durationSeconds !== 'number' || !Number.isFinite(facts.durationSeconds) || Math.abs(facts.durationSeconds - narrationSeconds) > 0.15)) {
        qa = { ...qa, ok: false, failures: [...qa.failures, 'The video duration does not match the measured narration.'] };
      }
    } catch (qaErr: any) {
      // No measurements means there is no evidence that the render is usable.
      // Fail closed through the same needs_revision path as a measured fault;
      // that path keeps the rendered file available for manual inspection.
      qa = {
        ok: false,
        failures: [`automatic render QA could not verify the file: ${errText(qaErr)}`],
        warnings: [],
      };
    }

    // Record that rendering completed before applying the QA verdict. The
    // state machine requires QA failures to leave render_qa, while persistence
    // happens only after the verdict so a rejected render is never stored as
    // ready for review.
    // Only a render that passed QA earns the real filename. A rejected one is
    // parked beside it so it can still be inspected, leaving any previously
    // good video.mp4 exactly where it was.
    let finalPath = rendered.path;
    try {
      if (qa.ok) {
        fs.copyFileSync(rendered.path, finalOut, fs.constants.COPYFILE_EXCL);
        fs.unlinkSync(rendered.path);
        finalPath = finalOut;
      } else {
        const rejected = path.join(dir, `video-${exportId}.rejected.mp4`);
        fs.copyFileSync(rendered.path, rejected, fs.constants.COPYFILE_EXCL);
        fs.unlinkSync(rendered.path);
        finalPath = rejected;
      }
    } catch (saveError) {
      return err(`The export could not be saved: ${errText(saveError)}. Your previous successful video is unchanged.`);
    }

    const renderedOutput: StudioRenderedOutput | undefined = qa.ok && measuredDuration !== null ? {
      exportId, filename: path.basename(finalPath), createdAt: new Date().toISOString(), sourceSavedAt: job.updatedAt,
      durationSeconds: measuredDuration, burnSubtitles: resolveBurnSubtitles(job.burnSubtitles),
      outputSpec: outputSpec ?? resolveStudioOutputSpec(undefined, job.format, job.format === 'long' ? '16:9' : '9:16'),
      fileSizeBytes: fs.statSync(finalPath).size,
      sha256: await mediaFileDigest(finalPath),
      scenePaths: scenePaths ?? (image ? [image] : []),
      ...(attempt.sourceRevision ? { sourceRevision: attempt.sourceRevision } : {}),
    } : undefined;
    if (renderedOutput) fs.writeFileSync(`${finalPath}.json`, JSON.stringify(renderedOutput, null, 2), { encoding: 'utf8', flag: 'wx' });

    const currentJob = readJobs().find(item => item.id === job.id);
    if (!currentJob) return err('This job was removed while rendering. The output file is kept; no job was recreated.');
    if (batch) {
      if (!qa.ok || !renderedOutput) {
        upsert({ ...currentJob, rejectedRenderPath: finalPath });
        return err(`${outputVariant!.id} did not pass checks: ${qa.failures.join('; ')}. Other successful movies are kept. Diagnostic: ${finalPath}`);
      }
      upsert({ ...currentJob, perExportReview: true, renderPath: finalPath, renderedOutput, scenePaths: renderedOutput.scenePaths, rejectedRenderPath: undefined });
      const reviewId = `jobexport_${renderedOutput.exportId}`;
      const review = createStudioExportReview({ source: { type: 'job', id: job.id }, title: job.title,
        moviePath: finalPath, output: renderedOutput, brief: job.brief }, readJobs().find(item => item.id === reviewId));
      upsert(review);
      return ok({
        moviePath: finalPath, renderedOutput, jobId: review.id,
        ...(rendered.warning ? { warning: rendered.warning } : {}),
      });
    }
    const renderedForQa = transition(
      { ...currentJob, ...(qa.ok ? { renderPath: finalPath, rejectedRenderPath: undefined, ...(renderedOutput ? { renderedOutput } : {}) }
        : { rejectedRenderPath: finalPath }), ...(qa.ok ? { scenePaths: scenePaths ?? (image ? [image] : []) } : {}) },
      'render_qa',
      { by: 'render stage' },
    );

    if (!qa.ok) {
      const blocked = transition(
        renderedForQa,
        'needs_revision',
        { by: 'render QA', note: describeQa(qa) },
      );
      upsert(blocked);
      return err([
        `Rendered "${blocked.title}", but it did not pass checks: ${qa.failures.join('; ')}.`,
        `video: ${finalPath}`,
        'The file is on disk if you want to look — but it is not worth approving as it stands.',
        ...(job.renderPath && fs.existsSync(job.renderPath) ? [`Your previous video is untouched: ${job.renderPath}`] : []),
      ].join('\n'));
    }

    // Successful QA keeps the existing render_qa checkpoint, including the
    // render path recorded above.
    const updated = renderedForQa;
    upsert(updated);

    const mb = (rendered.bytes / (1024 * 1024)).toFixed(1);
    const encoderNote = rendered.videoEncoder === 'h264_nvenc'
      ? 'encoded with NVIDIA NVENC'
      : rendered.videoEncoder === 'libx264' ? 'encoded with the CPU' : '';
    const notes = [visualNote, musicNote, encoderNote, rendered.warning, describeQa(qa)].filter(Boolean).join(', ');
    return withNextTool(ok(withNextStep([
      `Rendered "${updated.title}" — ${mb} MB, ${job.durationSeconds || '?'}s${notes ? `, ${notes}` : ''}.`,
      `video: ${finalPath}`,
      'Watch it before approving; nothing publishes on its own.',
    ], updated)), updated);
  } catch (e: any) {
    return err(`Could not render the video: ${errText(e)}`);
  }
}

const listMusicDef: ToolDefinition = {
  name: 'media_list_music',
  description:
    'List the tracks in the background-music folder, so you can pick one that fits the video. ' +
    'Shows each track’s name, duration, and whether it is the one the current job would use by default.',
  category: 'media',
  parameters: {
    type: 'object',
    properties: {
      job: { type: 'string', description: 'Job id or title — used to show which track the seed would pick' },
    },
    required: ['job'],
  },
};

const listMusicHandler: ToolHandler = async (args) => {
  try {
    const job = findJob(String(args.job || ''));
    if (!job) return err(`No media job matching "${args.job}".`);

    const { getSettings } = await import('../config-manager');
    const { listMusicTracks, chooseMusic, MUSIC_EXTENSIONS } = await import('../media-music');
    const { seedForVideo } = await import('../media-visuals');
    const { mp3DurationSeconds } = await import('../media-captions');

    const settings = getSettings() as any;
    const folder = (settings?.mediaMusicFolder || '').trim();
    if (!folder) {
      return err('No music folder is set in Settings. Set one first, then the tracks in it can be listed.');
    }
    if (!fs.existsSync(folder)) {
      return err(`The music folder was not found: ${folder}`);
    }

    const tracks = listMusicTracks(folder);
    if (tracks.length === 0) {
      return ok(`No music files in ${folder} (looked for ${MUSIC_EXTENSIONS.join(', ')}).`);
    }

    const seed = seedForVideo(job.id);
    const chosen = chooseMusic({ enabled: true, folder, seed });

    const lines = tracks.map((t, i) => {
      const name = path.basename(t);
      let duration = '';
      try {
        const bytes = fs.statSync(t).size;
        duration = `, ${Math.round(mp3DurationSeconds(bytes))}s`;
      } catch { /* unreadable file — skip duration */ }
      const marker = chosen.path === t ? ' ← default pick' : '';
      return `${i + 1}. ${name}${duration}${marker}`;
    });

    return ok([
      `Music folder: ${folder}`,
      `${tracks.length} track(s):`,
      ...lines,
      '',
      'Pass the filename to media_render as `track` to use a specific one, or omit to keep the default pick.',
    ].join('\n'));
  } catch (e: any) {
    return err(`Could not list music: ${errText(e)}`);
  }
};

const deleteMediaJobDef: ToolDefinition = {
  name: 'media_delete_job',
  description:
    'Delete a video from the Media Studio and remove its files — narration, captions, scene ' +
    'images and the rendered video. Irreversible. Use to free disk space once a video has ' +
    'been published or abandoned.',
  category: 'media',
  requiresConfirmation: true,
  parameters: {
    type: 'object',
    properties: {
      job: { type: 'string', description: 'Job id or title' },
      keepFiles: { type: 'boolean', description: 'Remove the job from the list but leave its files on disk. Default false.' },
    },
    required: ['job'],
  },
};

const deleteMediaJobHandler: ToolHandler = async (args) => {
  try {
    const job = findJob(String(args.job || ''));
    if (!job) return err(`No media job matching "${args.job}".`);

    const freed = assetsSizeBytes(job.id);
    const keepFiles = Boolean(args.keepFiles);

    if (!keepFiles) {
      const dir = mediaAssetsDir(job.id);
      // Containment: only ever remove a directory that is genuinely inside the
      // media-assets root and named for this job. A tool that deletes
      // recursively must not be one bad id away from removing something else.
      const root = path.dirname(mediaAssetsDir('probe'));
      const resolved = path.resolve(dir);
      const rel = path.relative(path.resolve(root), resolved);
      const contained = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
      if (!contained) {
        return err(`Refusing to delete ${resolved}: it is not inside the media assets folder.`);
      }
      // Windows keeps a lock on a file any handle is still open on, and a
      // <video>/<audio> element pointed at file:/// counts. The panel releases
      // its players before calling this, but a lock can also be held by a
      // player the user opened, an antivirus scan, or Explorer's preview pane —
      // and those clear on their own within a moment.
      //
      // Reported as "Delete keeps failing": before this, one EBUSY meant the
      // job could never be deleted at all.
      let lastError: any = null;
      for (const waitMs of [0, 120, 400]) {
        if (waitMs > 0) await new Promise(r => setTimeout(r, waitMs));
        try {
          fs.rmSync(resolved, { recursive: true, force: true });
          lastError = null;
          break;
        } catch (e: any) {
          lastError = e;
        }
      }

      if (lastError) {
        // The record is left alone on purpose — removing it while the files
        // survive would strand them with nothing pointing at them.
        const locked = /EBUSY|EPERM|ENOTEMPTY/i.test(String(lastError?.code || lastError?.message || ''));
        return err(
          `Could not remove the files for "${job.title}": ${errText(lastError)}` +
          (locked
            ? ' — something still has the video or audio open. Close any player showing it and try again, ' +
              'or use "keep files" to remove it from the list without deleting them.'
            : '')
        );
      }
    }

    writeJobs(readJobs().filter(j => j.id !== job.id));

    return ok(keepFiles
      ? `Removed "${job.title}" from the Media Studio. Its ${humanSize(freed)} of files are still on disk.`
      : `Deleted "${job.title}" and freed ${humanSize(freed)}.`);
  } catch (e: any) {
    return err(`Could not delete the job: ${errText(e)}`);
  }
};

const setMediaOutputDef: ToolDefinition = {
  name: 'media_set_output',
  description: 'Save captions and/or output format for an editable Media Studio video. Existing audio, timing cues and exports are preserved. Send reviewed or approved videos back for revision first.',
  category: 'media',
  parameters: {
    type: 'object',
    properties: {
      job: { type: 'string', description: 'Job id or title' },
      burnSubtitles: { type: 'boolean', description: 'Whether to burn captions into the next video export' },
      captionStyle: { type: 'object', description: 'How burned-in captions look: {size: small|medium|large, position: bottom|middle|top, font: Arial|Segoe UI|Verdana|Georgia|Impact|Trebuchet MS, color: #rrggbb, background: outline|box}. Omitted fields keep the default (medium, bottom, Arial, #ffffff, outline).' },
      outputSpec: { type: 'object', description: 'Same versioned outputSpec as media_create_job. Saves the next export shape/size/framing independently of content length.' },
    },
    required: ['job'],
  },
};

const setMediaOutputHandler: ToolHandler = async (args) => {
  try {
    const job = findJob(String(args.job || ''));
    if (!job) return err('That video is no longer in the list.');
    if (job.reviewSource) return err('This review belongs to one saved movie. Change output settings on its source project instead.');
    if (hasExternalMediaRenderer(job)) return err('Caption settings for this video are controlled by Ancient Pathways. HomeBot cannot change that external export yet.');
    if (renderingJobs.has(job.id)) return err('This video is rendering. Wait for its current export before changing output settings.');
    if (!canEditMediaOutput(job.state)) return err('Send this video back for revision before changing its output. The reviewed export is unchanged.');
    if (args.burnSubtitles === undefined && args.outputSpec === undefined && args.captionStyle === undefined) return err('Choose output settings to save.');
    const captionStyle = args.captionStyle === undefined ? undefined : resolveCaptionStyle(args.captionStyle);
    if (args.burnSubtitles !== undefined && typeof args.burnSubtitles !== 'boolean') return err('Choose whether captions are on or off.');
    const outputSpec = args.outputSpec === undefined ? undefined : resolveStudioOutputSpec(args.outputSpec, job.format);
    if (outputSpec && outputSpec.durationIntent !== job.format) return err('Output settings must retain this video’s content length. Shape is independent of length.');
    upsert({ ...job,
      ...(args.burnSubtitles === undefined ? {} : { burnSubtitles: args.burnSubtitles }),
      ...(captionStyle ? { captionStyle } : {}),
      ...(outputSpec ? { outputSpec } : {}), updatedAt: new Date().toISOString() });
    return ok(`Output settings saved for the next export. Existing audio and video files are unchanged.`);
  } catch (e) { return err(`Could not save output settings: ${errText(e)}`); }
};

export const mediaToolDefs: ToolDefinition[] = [
  setMediaOutputDef,
  deleteMediaJobDef,
  listMusicDef,
  writeMediaScriptDef,
  narrateMediaJobDef,
  renderMediaJobDef,
  setupMediaResearchDef,
  createMediaJobDef,
  listMediaJobsDef,
  advanceMediaJobDef,
  approveMediaJobDef,
  rejectMediaJobDef,
];

export const mediaToolHandlers: Record<string, ToolHandler> = {
  media_set_output: setMediaOutputHandler,
  media_write_script: writeMediaScriptHandler,
  media_narrate: narrateMediaJobHandler,
  media_render: renderMediaJobHandler,
  media_list_music: listMusicHandler,
  media_setup_research: setupMediaResearchHandler,
  media_create_job: createMediaJobHandler,
  media_list_jobs: listMediaJobsHandler,
  media_advance_job: advanceMediaJobHandler,
  media_approve_job: approveMediaJobHandler,
  media_reject_job: rejectMediaJobHandler,
  media_delete_job: deleteMediaJobHandler,
};
