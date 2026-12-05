/**
 * media-studio.ts — the job model and state machine for the Media Studio.
 *
 * Phase 1 of the plan recorded in the brain ("SADIE Media Studio — Automated
 * YouTube Content Pipeline"). The plan's own build principle is to get one
 * vertical slice reliable before adding autonomy, so this file owns the part
 * everything else depends on: what a job is, what states it may be in, and
 * which transitions are legal.
 *
 * Deliberately has NO dependency on Electron, n8n, or any provider. It is pure
 * data and rules, so it can be tested exhaustively without a running app —
 * which matters because every later phase (TTS, FFmpeg rendering, YouTube publishing)
 * trusts these transitions to be enforced.
 *
 * The single most important rule here: nothing reaches `published` without
 * passing through `approved`, and `approved` can only be set by an explicit
 * human decision. The plan states that as a guardrail; this makes it
 * structural rather than a matter of remembering.
 */

import { resolveBurnSubtitles, resolveStudioOutputSpec, type StudioOutputSpec, type StudioRenderedOutput, type StudioExportAttempt } from '../shared/media-output';
import type { CaptionStyle } from '../shared/caption-style';

/** Pipeline states, in the order the plan defines them. */
export const MEDIA_STATES = [
  'idea',
  'researching',
  'script_draft',
  'script_qa',
  'media_production',
  'render_qa',
  'awaiting_approval',
  'approved',
  'scheduled',
  'published',
] as const;

/** Explicit, retryable failure states — a stall must be visible, not implicit. */
export const MEDIA_FAILURE_STATES = [
  'blocked',
  'failed',
  'needs_revision',
  'rejected',
] as const;

export type MediaState = (typeof MEDIA_STATES)[number];
export type MediaFailureState = (typeof MEDIA_FAILURE_STATES)[number];
export type MediaJobState = MediaState | MediaFailureState;

export type MediaFormat = 'short' | 'long';

export interface MediaJobEvent {
  at: string;
  from: MediaJobState;
  to: MediaJobState;
  /** Who caused it — 'human' for approval decisions, else the stage name. */
  by: string;
  note?: string;
}

export interface MediaRenderInputs {
  imagePath: string | null;
  scenePaths: Array<string | null>;
  musicPath: string | null;
  zoom: boolean;
  visuals: string;
  style?: string;
  /** Accepted input identity, excluding output framing/resolution. */
  inputRevision?: string;
}

export interface MediaJob {
  id: string;
  title: string;
  format: MediaFormat;
  state: MediaJobState;
  /** Free-text topic or brief the idea started from. */
  brief?: string;
  /** Optional exact target runtime in seconds (supports any length: 15s, 30s, 60s, 3m, 5m, 10m, 15m, custom). */
  targetDurationSeconds?: number;
  /** Optional visual art-direction preset id (e.g. 'cinematic', 'anime', 'documentary') or custom style prompt. */
  visualStyle?: string;
  /** Optional narrative tone preset id or custom voice/pacing direction. */
  tone?: string;
  script?: string;
  /** Sources gathered by the research stage — kept for attribution. */
  sources?: string[];
  /** Absolute path to the recorded narration audio, once it exists. */
  narrationPath?: string;
  /** Which engine actually rendered the narration ('edge' | 'kokoro') — a
   *  silent fallback must be visible on the job, not discoverable by ear. */
  narratedWith?: string;
  /** Absolute path to the SRT subtitles generated alongside the narration. */
  captionsPath?: string;
  /** Explicit burn-in preference. Absent on legacy jobs means captions on. */
  burnSubtitles?: boolean;
  /** Absent on legacy jobs: preserve their original short/long geometry. */
  outputSpec?: StudioOutputSpec;
  /** How burned-in captions look; omitted means the default style. */
  captionStyle?: CaptionStyle;
  renderedOutput?: StudioRenderedOutput;
  renderInputs?: MediaRenderInputs;
  narrationScriptHash?: string;
  latestExportAttempt?: StudioExportAttempt;
  variantExportAttempts?: Partial<Record<'landscape' | 'portrait' | 'square', StudioExportAttempt>>;
  /** Review entries cannot be edited into a different movie. */
  reviewSource?: { type: 'job' | 'storyboard'; id: string };
  /** Once exports have independent reviews, narrowing future outputs cannot duplicate their approval on this parent. */
  perExportReview?: boolean;
  /** A QA-rejected diagnostic is never the successful movie in renderPath. */
  rejectedRenderPath?: string;
  /** External bridges have their own output settings, not HomeBot's renderer. */
  externalRenderer?: 'ancient-pathways';
  /** True spoken length, measured from the audio rather than estimated. */
  durationSeconds?: number;
  /**
   * Absolute paths to the generated scene images, in running order, once the
   * render stage has made them. `null` marks a scene whose image failed and
   * which reuses a neighbour — kept rather than dropped so the preview shows
   * the same number of slides the video actually has.
   *
   * These were previously computed, written into the ffmpeg concat file, and
   * thrown away — so nothing could show the user what they were approving.
   */
  scenePaths?: Array<string | null>;
  /** Absolute path to a rendered file, once one exists. */
  renderPath?: string;
  /** YouTube video id, only ever set after publishing. */
  videoId?: string;
  /** When the video actually went out. Set with videoId, never alone. */
  publishedAt?: string;
  createdAt: string;
  updatedAt: string;
  history: MediaJobEvent[];
}

/**
 * Legal transitions.
 *
 * Written as an explicit map rather than "any state to any state" because the
 * plan's guardrails are only real if something enforces them. Note that
 * `awaiting_approval` leads to `approved` or `rejected` and nowhere else, and
 * that `published` is reachable only from `scheduled` or `approved`.
 */
const TRANSITIONS: Record<MediaJobState, readonly MediaJobState[]> = {
  idea:             ['researching', 'blocked', 'rejected'],
  researching:      ['script_draft', 'blocked', 'failed'],
  script_draft:     ['script_qa', 'needs_revision', 'blocked', 'failed'],
  script_qa:        ['media_production', 'needs_revision', 'failed'],
  media_production: ['render_qa', 'blocked', 'failed'],
  render_qa:        ['awaiting_approval', 'needs_revision', 'failed'],
  // The human gate. Nothing else may set `approved`.
  awaiting_approval:['approved', 'rejected', 'needs_revision'],
  approved:         ['scheduled', 'published', 'rejected'],
  scheduled:        ['published', 'blocked', 'rejected'],
  // Terminal by choice: the video is out, with the platform id recorded.
  // An 'analysing' state used to live here — enterable from published via the
  // panel's carry-on button, terminal by declaration, consumed by no code and
  // exited by nothing. A job entered it and was stranded with "delete" as its
  // only remaining action. When real analytics exists it returns WITH its exit;
  // until then the honest terminal state for a published video is this one.
  published:        [],

  // Failure states are retryable — each returns to the stage that can redo it.
  blocked:          ['idea', 'researching', 'script_draft', 'media_production', 'scheduled', 'rejected'],
  failed:           ['researching', 'script_draft', 'script_qa', 'media_production', 'render_qa', 'rejected'],
  needs_revision:   ['script_draft', 'media_production', 'rejected'],
  // Terminal by choice: a rejected idea is closed, not silently revived.
  rejected:         [],
};

export function isFailureState(s: MediaJobState): s is MediaFailureState {
  return (MEDIA_FAILURE_STATES as readonly string[]).includes(s);
}

export function isValidState(s: string): s is MediaJobState {
  return (MEDIA_STATES as readonly string[]).includes(s)
    || (MEDIA_FAILURE_STATES as readonly string[]).includes(s);
}

export function allowedNext(from: MediaJobState): readonly MediaJobState[] {
  return TRANSITIONS[from] ?? [];
}

export function canTransition(from: MediaJobState, to: MediaJobState): boolean {
  return allowedNext(from).includes(to);
}

/** States that require an explicit human decision to leave. */
export function requiresHumanDecision(s: MediaJobState): boolean {
  return s === 'awaiting_approval';
}

/**
 * States that put a video in front of the public, or queue it to be.
 *
 * The plan requires a kill switch for publishing. Entering either of these
 * needs `publishingEnabled: true` passed explicitly, so the switch is
 * fail-closed and cannot be forgotten by a new caller — the same shape as the
 * approval gate, for the same reason: a guardrail that depends on every future
 * caller remembering it is not a guardrail.
 */
export function isPublishingState(s: MediaJobState): boolean {
  return s === 'scheduled' || s === 'published';
}

export class InvalidTransitionError extends Error {
  constructor(public readonly from: MediaJobState, public readonly to: MediaJobState) {
    super(
      `Cannot move a job from "${from}" to "${to}". ` +
      (allowedNext(from).length
        ? `From "${from}" the allowed next states are: ${allowedNext(from).join(', ')}.`
        : `"${from}" is a terminal state.`),
    );
    this.name = 'InvalidTransitionError';
  }
}

export interface TransitionOptions {
  by?: string;
  note?: string;
  /**
   * Set only by a real human decision from the UI or an explicit chat
   * approval. Leaving `awaiting_approval` requires it, so an automated stage
   * cannot approve its own work even if it asks for a legal transition.
   */
  humanDecision?: boolean;
  /**
   * The publishing kill switch. Required to enter `scheduled` or `published`.
   * Absent or false means publishing is off, and the transition is refused —
   * fail-closed, so a caller that never heard of the switch cannot publish.
   */
  publishingEnabled?: boolean;
  /** Injected in tests; defaults to now. */
  now?: () => Date;
}

/**
 * Apply a transition, returning a NEW job. Throws on an illegal move rather
 * than clamping or ignoring, because a silently-ignored transition is how a
 * pipeline ends up with a job that looks published and is not.
 */
export function transition(job: MediaJob, to: MediaJobState, opts: TransitionOptions = {}): MediaJob {
  if ((job.perExportReview || job.outputSpec?.variants.length === 2) && ['awaiting_approval', 'approved', 'scheduled', 'published'].includes(to)) {
    throw new Error('Review each exported format separately. This production cannot approve or publish both movies together.');
  }
  if (job.reviewSource && ['idea', 'researching', 'script_draft', 'script_qa', 'media_production'].includes(to)) {
    throw new Error('This review belongs to one saved movie. Edit and render its source project to create a new review.');
  }
  if (!isValidState(to)) throw new InvalidTransitionError(job.state, to as MediaJobState);
  if (!canTransition(job.state, to)) throw new InvalidTransitionError(job.state, to);

  if (requiresHumanDecision(job.state) && !opts.humanDecision) {
    throw new Error(
      `Leaving "${job.state}" needs a human decision. ` +
      `This is the approval gate: an automated stage cannot approve or reject its own work.`,
    );
  }

  if (isPublishingState(to) && !opts.publishingEnabled) {
    throw new Error(
      `Publishing is switched off, so "${job.title}" cannot move to ${to.replace(/_/g, ' ')}. ` +
      `Turn publishing on in Settings to allow it.`,
    );
  }

  // Idempotency. The plan requires that a retry cannot publish twice, and a
  // retry is exactly what happens when a network call times out after the
  // upload succeeded. The video id is the natural key: once a job has one, it
  // is out, and re-entering a publishing state would mean a second upload.
  if (isPublishingState(to) && job.videoId) {
    throw new Error(
      `"${job.title}" has already been published as ${job.videoId}. ` +
      `Refusing to publish it again.`,
    );
  }

  const at = (opts.now?.() ?? new Date()).toISOString();
  return {
    ...job,
    state: to,
    updatedAt: at,
    history: [...job.history, { at, from: job.state, to, by: opts.by ?? 'system', note: opts.note }],
  };
}

const FORWARD_TO_PRODUCTION: MediaJobState[] =
  ['idea', 'researching', 'script_draft', 'script_qa', 'media_production'];

/**
 * Steps a job forward through the legal chain to `media_production`.
 *
 * For a bridge like Ancient Pathways, which does scripting, narration and
 * rendering in one external call, HomeBot's job record only needs to land in
 * the right place afterward — not track each stage for real. Calling
 * `transition(job, 'media_production', ...)` directly on a fresh job (state
 * `idea`) throws: `idea`'s only legal next states are researching/blocked/
 * rejected, so a single-hop jump is illegal from every state except
 * `script_qa`. This walks the chain instead. A no-op if the job is already
 * at or past `media_production`.
 */
export function fastForwardToMediaProduction(
  job: MediaJob,
  opts: TransitionOptions = {},
): MediaJob {
  const startIdx = FORWARD_TO_PRODUCTION.indexOf(job.state);
  if (startIdx === -1) return job;
  let current = job;
  for (let i = startIdx; i < FORWARD_TO_PRODUCTION.length - 1; i++) {
    current = transition(current, FORWARD_TO_PRODUCTION[i + 1], opts);
  }
  return current;
}

/**
 * Record that a video actually went out, with the id the platform gave it.
 *
 * Separate from `transition` because publishing has a fact attached — the
 * video id — and the id is what makes the operation idempotent. Calling this
 * twice is refused rather than silently overwriting, so a retried publish
 * cannot quietly replace the id of the copy already online.
 */
export function markPublished(
  job: MediaJob,
  videoId: string,
  opts: TransitionOptions = {},
): MediaJob {
  const id = (videoId || '').trim();
  if (!id) throw new Error('A published video needs the id the platform assigned it.');
  if (job.videoId) {
    throw new Error(`"${job.title}" is already published as ${job.videoId}.`);
  }

  const moved = transition(job, 'published', opts);
  return {
    ...moved,
    videoId: id,
    publishedAt: moved.updatedAt,
  };
}

export interface NewJobInput {
  title: string;
  burnSubtitles?: boolean;
  outputSpec?: unknown;
  format?: MediaFormat;
  brief?: string;
  targetDurationSeconds?: number;
  visualStyle?: string;
  tone?: string;
  id?: string;
  now?: () => Date;
}

export function createJob(input: NewJobInput): MediaJob {
  const title = (input.title || '').trim();
  if (!title) throw new Error('A media job needs a title.');

  const targetSec = typeof input.targetDurationSeconds === 'number' && Number.isFinite(input.targetDurationSeconds) && input.targetDurationSeconds >= 10
    ? Math.round(Math.min(3600, Math.max(10, input.targetDurationSeconds)))
    : undefined;
  const inferredFormat: MediaFormat = input.format ?? (targetSec && targetSec > 90 ? 'long' : 'short');
  const outputSpec = resolveStudioOutputSpec(input.outputSpec, inferredFormat);
  if (input.format && input.format !== outputSpec.durationIntent) throw new Error('The content length and output settings disagree.');

  const at = (input.now?.() ?? new Date()).toISOString();
  return {
    id: input.id || `media_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    title,
    burnSubtitles: resolveBurnSubtitles(input.burnSubtitles, false),
    format: outputSpec.durationIntent,
    outputSpec,
    state: 'idea',
    brief: input.brief?.trim() || undefined,
    ...(targetSec ? { targetDurationSeconds: targetSec } : {}),
    ...(input.visualStyle?.trim() ? { visualStyle: input.visualStyle.trim() } : {}),
    ...(input.tone?.trim() ? { tone: input.tone.trim() } : {}),
    createdAt: at,
    updatedAt: at,
    history: [],
  };
}

/**
 * Human-readable progress, for the UI and for chat replies.
 * Failure states report the stage they are stuck at rather than a percentage,
 * because "60% complete and failed" tells nobody anything useful.
 */
export function describeProgress(job: MediaJob): string {
  if (isFailureState(job.state)) {
    const last = job.history[job.history.length - 1];
    const stuckAt = last ? last.from : 'an earlier stage';
    return `${job.state.replace(/_/g, ' ')} (at ${stuckAt.replace(/_/g, ' ')})`;
  }
  const idx = (MEDIA_STATES as readonly string[]).indexOf(job.state);
  return `${job.state.replace(/_/g, ' ')} — step ${idx + 1} of ${MEDIA_STATES.length}`;
}
