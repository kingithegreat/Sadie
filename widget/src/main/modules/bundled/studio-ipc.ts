import { ipcMain as electronIpcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ToolResult } from '../../tools/types';
import type { YouTubeConnection } from '../../integrations/youtube-connection';
import type { YouTubeConnectionReply } from '../../../shared/youtube-connection';

export type StudioIpcInvokeHandler = (
  event: IpcMainInvokeEvent,
  ...args: any[]
) => any;

export type StudioIpcGuard = (
  channel: string,
  handler: StudioIpcInvokeHandler,
) => StudioIpcInvokeHandler;

/** Register the existing Media Studio IPC surface through a host-owned guard. */
export function registerStudioIpc(
  guard: StudioIpcGuard,
  invokeTool: (event: IpcMainInvokeEvent, name: string, args: Record<string, unknown>) => Promise<ToolResult>,
  assertEnabled: () => void,
): void {
  // Keep literal ipcMain.handle calls below so the IPC/docs contract scanners see them.
  const ipcMain = {
    handle(channel: string, handler: StudioIpcInvokeHandler): void {
      electronIpcMain.handle(channel, guard(channel, handler));
    },
  };

  // Created only when the user opens this connection; no OAuth work at startup.
  let youtube: Promise<YouTubeConnection> | undefined;
  const getYouTube = () => {
    if (!youtube) youtube = (async () => {
      const { YouTubeConnection } = await import('../../integrations/youtube-connection');
      const { loadIntegrationSecret, saveIntegrationSecret } = await import('../../config-manager');
      const { assertProviderOnlineAccess } = await import('../../utils/provider-network-policy');
      const { shell } = await import('electron');
      return new YouTubeConnection({
        load: () => loadIntegrationSecret('youtube.desktop'),
        save: value => saveIntegrationSecret('youtube.desktop', value),
        assertAccess: () => { assertEnabled(); assertProviderOnlineAccess('YouTube'); },
        openBrowser: url => shell.openExternal(url),
      });
    })();
    return youtube;
  };
  const youtubeAction = async (action: (service: YouTubeConnection) => Promise<YouTubeConnectionReply> | YouTubeConnectionReply): Promise<YouTubeConnectionReply> => {
    try { return await action(await getYouTube()); }
    catch (error) {
      const { YouTubeConnectionError } = await import('../../integrations/youtube-connection');
      return { ok: false, error: error instanceof YouTubeConnectionError ? error.message : 'HomeBot could not complete that Google connection request.' };
    }
  };

  ipcMain.handle('homebot:media:youtube:status', () => youtubeAction(service => ({ ok: true, status: service.status() })));
  ipcMain.handle('homebot:media:youtube:connect', () => youtubeAction(async service => ({ ok: true, status: await service.connect() })));
  ipcMain.handle('homebot:media:youtube:connect-upload', () => youtubeAction(async service => ({ ok: true, status: await service.connect({ upload: true }) })));
  ipcMain.handle('homebot:media:youtube:refresh', () => youtubeAction(async service => ({ ok: true, status: await service.refresh() })));
  ipcMain.handle('homebot:media:youtube:cancel', () => youtubeAction(service => ({ ok: true, status: service.cancel() })));
  ipcMain.handle('homebot:media:youtube:remove', () => youtubeAction(service => ({ ok: true, status: service.remove() })));
  ipcMain.handle('homebot:media:youtube:upload', async (_e, jobId: string, metadata: any) => {
    try {
      assertEnabled();
      const { assertProviderOnlineAccess } = await import('../../utils/provider-network-policy');
      assertProviderOnlineAccess('YouTube');
      const { YouTubeUploader } = await import('../../media-youtube-uploader');
      const uploader = new YouTubeUploader({ youtube: await getYouTube() });
      return await uploader.upload(jobId, metadata);
    } catch (err: any) {
      return { ok: false, error: err?.message || 'HomeBot could not complete that YouTube upload request.' };
    }
  });
  ipcMain.handle('homebot:media:youtube:import', () => youtubeAction(async service => {
    const { dialog } = await import('electron');
    const { isWithinHomeDir } = await import('../../utils/home-boundary');
    const { YouTubeConnectionError } = await import('../../integrations/youtube-connection');
    const choice = await dialog.showOpenDialog({ title: 'Choose Google Desktop app credentials',
      properties: ['openFile'], filters: [{ name: 'Google Desktop app JSON', extensions: ['json'] }] });
    if (choice.canceled || !choice.filePaths[0]) return { ok: true, cancelled: true, status: service.status() };
    assertEnabled();
    // The path comes from the owner's file picker, never from renderer input.
    const resolved = fs.realpathSync(choice.filePaths[0]);
    if (!isWithinHomeDir(resolved, fs.realpathSync(os.homedir()))) throw new YouTubeConnectionError('Choose a credentials file inside your user folder, such as Downloads.');
    const fd = fs.openSync(resolved, 'r');
    try {
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.size > 65_536) throw new YouTubeConnectionError('Choose the small Desktop app JSON file downloaded from Google Cloud.');
      const buffer = Buffer.alloc(65_537);
      const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
      return { ok: true, status: service.importClient(buffer.subarray(0, count).toString('utf8')) };
    } finally { fs.closeSync(fd); }
  }));

  ipcMain.handle('homebot:media:list', async () => {
    const { readJobs } = await import('../../tools/media');
    return readJobs();
  });

  ipcMain.handle('homebot:media:export-state', async (_e, id: string) => {
    const { getMediaJobExportState } = await import('../../tools/media');
    return getMediaJobExportState(id);
  });

  // List a podcast feed's episodes so the panel can offer "make a recap of
  // this one". Read-only: nothing is created until the user picks an episode,
  // which then goes through the ordinary homebot:media:create path — a
  // feed-sourced video faces the same approval gate as everything else.
  ipcMain.handle('homebot:media:parse-feed', async (_e, url: string) => {
    const { fetchFeedXml, parsePodcastFeed } = await import('../../podcast-feed');
    try {
      const xml = await fetchFeedXml(String(url || ''));
      const feed = parsePodcastFeed(xml, 10);
      return { ok: true, feed };
    } catch (e: any) {
      // parse/fetch errors here are already written for a person; pass through.
      const msg = e?.code === 'ECONNABORTED'
        ? 'That feed took too long to answer. Check the link, or try again in a minute.'
        : (e?.message || 'Could not read that feed.');
      return { ok: false, error: msg };
    }
  });

  ipcMain.handle('homebot:media:create', async (_e, input: any) => {
    const { readJobs, writeJobs } = await import('../../tools/media');
    const { createJob } = await import('../../media-studio');
    try {
      const job = createJob({
        title: String(input?.title || ''),
        format: input?.format === undefined ? undefined : input?.format === 'long' ? 'long' : 'short',
        burnSubtitles: input?.burnSubtitles,
        outputSpec: input?.outputSpec,
        brief: input?.brief ? String(input.brief) : undefined,
        targetDurationSeconds: typeof input?.targetDurationSeconds === 'number' ? input.targetDurationSeconds : undefined,
        visualStyle: typeof input?.visualStyle === 'string' ? input.visualStyle : undefined,
        tone: typeof input?.tone === 'string' ? input.tone : undefined,
      });
      writeJobs([...readJobs(), job]);
      return { ok: true, job };
    } catch (e: any) {
      return { ok: false, error: e.message };
    }
  });

  /** Shared by advance/approve/reject so the transition rules live in one place. */
  const applyMediaTransition = async (
    id: string, to: string, opts: { humanDecision?: boolean; note?: string; by: string }, expectedRenderPath?: string,
  ) => {
    const { readJobs, writeJobs } = await import('../../tools/media');
    const { transition, isValidState } = await import('../../media-studio');
    const { getSettings } = await import('../../config-manager');
    // Same kill switch as the chat path — the panel must not be a way around it.
    const publishingEnabled = !!(getSettings() as any)?.mediaPublishingEnabled;
    const jobs = readJobs();
    const i = jobs.findIndex(j => j.id === id);
    if (i < 0) return { ok: false, error: 'That video is no longer in the list.' };
    if (!isValidState(to)) return { ok: false, error: `"${to}" is not a pipeline stage.` };
    try {
      if (to === 'awaiting_approval' || to === 'approved') {
        const { assertMediaJobReviewable } = await import('../../media-job-export-state');
        await assertMediaJobReviewable(jobs[i], expectedRenderPath);
        if (JSON.stringify(readJobs().find(job => job.id === id)) !== JSON.stringify(jobs[i])) {
          return { ok: false, error: 'This video changed during review. Reload it before continuing.' };
        }
      }
      jobs[i] = transition(jobs[i], to as any, { ...opts, publishingEnabled });
      writeJobs(readJobs().map(job => job.id === id ? jobs[i] : job));
      return { ok: true, job: jobs[i] };
    } catch (e: any) {
      return { ok: false, error: e.message };
    }
  };

  /**
   * Ancient Pathways judges its own success by exit code + file existence —
   * no read of frame content, duration, or audio on either side. Reuses the
   * same real ffmpeg-based QA the job-based render pipeline already has
   * (frame-variance placeholder detection, track presence, dimensions) so a
   * placeholder solid-color clip can't reach render_qa here either.
   * `narrationSeconds`/`captionCues` are deliberately left unset — AP owns
   * its own audio and captions internally, so those specific sub-checks
   * don't apply to output HomeBot didn't generate the audio for.
   */
  const verifyAncientPathwaysRender = async (filePath: string): Promise<{ ok: boolean; failures: string[] }> => {
    try {
      const { findFfmpeg } = await import('../../media-render');
      const { findManagedFfmpeg } = await import('../../ffmpeg-setup');
      const { inspectRender, evaluateRenderQa } = await import('../../media-qa');
      const ffmpeg = await findFfmpeg(findManagedFfmpeg());
      if (!ffmpeg) return { ok: true, failures: [] }; // Can't verify without ffmpeg; don't block on an unrelated missing tool.
      const facts = await inspectRender(ffmpeg, filePath);
      const verdict = evaluateRenderQa(facts, { width: 1920, height: 1080 });
      return { ok: verdict.ok, failures: verdict.failures };
    } catch (err: any) {
      return { ok: false, failures: [`could not verify the render: ${err?.message || String(err)}`] };
    }
  };

  // Run a long stage (script, narration) from the panel.
  //
  // These take 30-60s on a local model. Without a way to start them from the
  // UI the panel could only shuffle states, so the user pressed a button, saw
  // a state change, and had no idea whether any work had happened.
  ipcMain.handle('homebot:media:run', async (_e, id: string, action: string, opts?: { voice?: string; image?: string; visuals?: string; regenerateScenes?: boolean; burnSubtitles?: boolean; outputSpec?: unknown; variantId?: unknown }) => {
    const { readJobs } = await import('../../tools/media');
    const job = readJobs().find(j => j.id === id);
    if (!job) return { ok: false, error: 'That video is no longer in the list.' };

    // 'render' was missing here, which made rendering chat-only: the panel
    // could write a script and record narration, then had no button for the
    // one step that actually produces the video. A panel-first workflow that
    // dead-ends before the deliverable is not a workflow.
    const tool = action === 'output' ? 'media_set_output'
      : action === 'render' ? 'media_render'
      : action === 'narrate' ? 'media_narrate'
      : 'media_write_script';
    try {
      const args: Record<string, unknown> = { job: job.id };
      if (action === 'narrate' && opts?.voice) args.voice = opts.voice;
      // Lets a caller render against a specific image instead of generated
      // scenes — the panel doesn't use this today, but the real-IPC QA tests
      // need a way to exercise the placeholder-detection gate without a
      // network image-generation call.
      if (action === 'render' && opts?.image) args.image = opts.image;
      if (action === 'render' && opts?.visuals) args.visuals = opts.visuals;
      if (action === 'render' && opts?.regenerateScenes !== undefined) args.regenerateScenes = opts.regenerateScenes;
      if (action === 'render' && opts?.variantId !== undefined) args.variantId = opts.variantId;
      if (action === 'output') {
        args.burnSubtitles = opts?.burnSubtitles;
        if (opts?.outputSpec !== undefined) args.outputSpec = opts.outputSpec;
        if ((opts as { captionStyle?: unknown } | undefined)?.captionStyle !== undefined) args.captionStyle = (opts as { captionStyle?: unknown }).captionStyle;
      }
      if (!['render', 'narrate', 'script', 'output'].includes(action)) return { ok: false, error: 'Unknown Studio stage.' };
      const res = await invokeTool(_e, tool, args);
      return res?.success
        ? { ok: true, message: typeof res.result === 'string' ? res.result : res.result?.message || 'Export saved. Review the selected movie before approval.' }
        : { ok: false, error: String(res?.error ?? 'That stage failed.') };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  ipcMain.handle('homebot:media:advance', async (_e, id: string, to: string, note?: string) =>
    applyMediaTransition(id, to, { by: 'studio', note }));

  ipcMain.handle('homebot:media:approve', async (_e, id: string, note?: string, expectedRenderPath?: string) =>
    applyMediaTransition(id, 'approved', { by: 'human', humanDecision: true, note }, expectedRenderPath));

  ipcMain.handle('homebot:media:reject', async (_e, id: string, revise: boolean, note?: string) =>
    applyMediaTransition(id, revise ? 'needs_revision' : 'rejected', { by: 'human', humanDecision: true, note }));

  // Is the video engine available, and did HomeBot install it?
  //
  // Reports `ready` from actually running the binary, not from the file being
  // present — the two came apart for sd.cpp when a rename left an exe that
  // existed and could not be used.
  ipcMain.handle('homebot:media:ffmpeg-status', async () => {
    const { findFfmpeg } = await import('../../media-render');
    const { findManagedFfmpeg, isFfmpegSetupRunning } = await import('../../ffmpeg-setup');
    const managed = findManagedFfmpeg();
    const found = await findFfmpeg(managed);
    return {
      ready: !!found,
      path: found,
      managed: !!found && found === managed,
      running: isFfmpegSetupRunning(),
      supported: process.platform === 'win32',
    };
  });

  // Download and unpack the video engine, streaming progress to the panel.
  //
  // The old copy told a non-technical user to run `winget install Gyan.FFmpeg`.
  // This is the same answer `sd-cpp-setup` gave for local image generation:
  // do it for them, and say what is happening while it runs.
  ipcMain.handle('homebot:media:ffmpeg-setup', async (e) => {
    const { runFfmpegSetup } = await import('../../ffmpeg-setup');
    const send = (p: any) => {
      try { e.sender.send('homebot:media:ffmpeg-progress', p); } catch { /* window closed mid-download */ }
    };
    try {
      const bin = await runFfmpegSetup(send);
      return { ok: true, path: bin, message: 'Ready — videos can now be made on this PC.' };
    } catch (err: any) {
      // These messages are already written for a person; pass them through.
      const message = err?.message || 'The video engine could not be set up.';
      send({ phase: 'error', note: message });
      return { ok: false, error: message };
    }
  });

  // Record that a video went out, and where.
  //
  // `markPublished` was exported, unit-tested and called by nothing: the only
  // route a user could reach was `advance(id, 'published')`, a plain transition
  // that set the state and no id. That is the failure the state machine's own
  // comment warns about — "a job that looks published and is not" — because
  // without an id there is nothing to tell the two apart, and the idempotency
  // guard (which keys on `videoId`) could never fire.
  //
  // HomeBot does not upload. There is no uploader in this codebase, and adding
  // one needs Google OAuth client credentials that are not ours to hold. So the
  // honest operation is "record that this went out, and where" — the user
  // uploads, then pastes the link back. The guard then does real work: a second
  // attempt is refused rather than silently overwriting the id of the copy
  // already online.
  ipcMain.handle('homebot:media:mark-published', async (_e, id: string, videoId: string, note?: string) => {
    const { readJobs, writeJobs } = await import('../../tools/media');
    const { markPublished } = await import('../../media-studio');
    const { getSettings } = await import('../../config-manager');
    // Same kill switch as every other route into a publishing state.
    const publishingEnabled = !!(getSettings() as any)?.mediaPublishingEnabled;
    const jobs = readJobs();
    const i = jobs.findIndex(j => j.id === id);
    if (i < 0) return { ok: false, error: 'That video is no longer in the list.' };
    try {
      jobs[i] = markPublished(jobs[i], String(videoId || ''), {
        by: 'human', humanDecision: true, note, publishingEnabled,
      });
      writeJobs(jobs);
      return { ok: true, job: jobs[i] };
    } catch (e: any) {
      return { ok: false, error: e.message };
    }
  });

  // Deleting was chat-only. The panel could fill the disk with renders, scene
  // images and narration and offered no way to remove any of it — so the one
  // surface that shows you the queue was the one that could not shorten it.
  // Goes through the tool handler so the containment check that keeps a bad id
  // from deleting outside the media-assets root applies here too.
  ipcMain.handle('homebot:media:delete', async (_e, id: string, keepFiles?: boolean) => {
    try {
      const res = await invokeTool(_e, 'media_delete_job',
        { job: id, keepFiles: !!keepFiles },
      );
      return res?.success
        ? { ok: true, message: String(res.result ?? '') }
        : { ok: false, error: String(res?.error ?? 'Could not delete that video.') };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  // ---- Video Editing (FFmpeg-based trim & splice) ----
  ipcMain.handle('homebot:media:trim-clip', async (_e, args: { videoPath: string; startSec: number; durationSec: number }) => {
    try {
      const res = await invokeTool(_e, 'media_trim_clip', args);
      return res?.success
        ? { ok: true, result: res.result }
        : { ok: false, error: String(res?.error ?? 'Could not trim the video.') };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  ipcMain.handle('homebot:media:splice-video', async (_e, args: { clips: string[]; outputPath: string }) => {
    try {
      const res = await invokeTool(_e, 'media_splice_video', args);
      return res?.success
        ? { ok: true, result: res.result }
        : { ok: false, error: String(res?.error ?? 'Could not splice the videos.') };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  // ---- Ancient Pathways (Animated Documentary Pipeline) ----
  ipcMain.handle('homebot:media:ancient-pathways-episodes', async () => {
    const { ANCIENT_PATHWAYS_EPISODES, resolveAncientPathwaysDir, findEpisodeDeliverable } = await import('../../ancient-pathways');
    const dir = resolveAncientPathwaysDir();
    const episodes = ANCIENT_PATHWAYS_EPISODES.map(ep => {
      const deliverablePath = dir ? findEpisodeDeliverable(dir, ep.id) : null;
      return { ...ep, deliverablePath };
    });
    return { ok: true, episodes, available: !!dir, dir };
  });

  ipcMain.handle('homebot:media:deliver-finished', async (_e, payload: { episodeId?: string; jobId?: string; customDir?: string }) => {
    try {
      assertEnabled();
      if (payload?.episodeId) {
        const { deliverEpisodeToFinished } = await import('../../ancient-pathways');
        const res = deliverEpisodeToFinished(payload.episodeId, undefined, payload.customDir);
        return res;
      }
      if (payload?.jobId) {
        const { readJobs } = await import('../../tools/media');
        const { deliverJobToFinished } = await import('../../ancient-pathways');
        const jobs = readJobs();
        const job = jobs.find(j => j.id === payload.jobId);
        if (!job) return { ok: false, error: `Job not found: ${payload.jobId}` };
        const res = deliverJobToFinished(job, payload.customDir);
        return res;
      }
      return { ok: false, error: 'Provide either episodeId or jobId to deliver.' };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Delivery to finished folder failed.' };
    }
  });

  ipcMain.handle('homebot:media:music:list', async (_e, folderOverride?: string) => {
    try {
      assertEnabled();
      const { getSettings } = await import('../../config-manager');
      const { listMusicTracks } = await import('../../media-music');
      const settings = getSettings() as any;
      const folder = (folderOverride || settings?.mediaMusicFolder || '').trim();
      if (!folder || !fs.existsSync(folder)) {
        return { ok: true, enabled: !!settings?.mediaMusicEnabled, folder: folder || '', tracks: [] };
      }
      const tracks = listMusicTracks(folder).map(p => ({
        path: p,
        name: path.basename(p),
      }));
      return { ok: true, enabled: !!settings?.mediaMusicEnabled, folder, tracks };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Could not list music tracks.' };
    }
  });

  ipcMain.handle('homebot:media:music:save-config', async (_e, config: { enabled?: boolean; folder?: string }) => {
    try {
      assertEnabled();
      const { getSettings, saveSettings } = await import('../../config-manager');
      const current = getSettings() as any;
      const next: any = {};
      if (typeof config?.enabled === 'boolean') next.mediaMusicEnabled = config.enabled;
      if (typeof config?.folder === 'string') next.mediaMusicFolder = config.folder;
      saveSettings(next);
      return { ok: true, enabled: next.mediaMusicEnabled ?? current.mediaMusicEnabled, folder: next.mediaMusicFolder ?? current.mediaMusicFolder };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Could not save music settings.' };
    }
  });

  ipcMain.handle('homebot:media:ancient-pathways-status', async () => {
    const { resolveAncientPathwaysDir, checkRenderLock } = await import('../../ancient-pathways');
    const dir = resolveAncientPathwaysDir();
    if (!dir) return { ok: true, available: false, dir: null, lock: { locked: false } };
    const lock = checkRenderLock(dir);
    return { ok: true, available: true, dir, lock };
  });

  ipcMain.handle('homebot:media:ancient-pathways-doctor', async (_e, episodeId: string) => {
    const { runDoctorChecks } = await import('../../ancient-pathways');
    const result = await runDoctorChecks(episodeId);
    return { ok: true, ...result };
  });

  ipcMain.handle('homebot:media:ancient-pathways-run', async (e, episodeId: string) => {
    const {
      ANCIENT_PATHWAYS_EPISODES,
      runEpisodePipeline,
      resolveAncientPathwaysDir,
    } = await import('../../ancient-pathways');
    const { readJobs, writeJobs } = await import('../../tools/media');
    const { createJob, transition, fastForwardToMediaProduction } = await import('../../media-studio');

    const ep = ANCIENT_PATHWAYS_EPISODES.find(x => x.id.toLowerCase() === String(episodeId || '').toLowerCase());
    if (!ep) return { ok: false, error: `Unknown episode '${episodeId}'.` };

    const dir = resolveAncientPathwaysDir();
    if (!dir) {
      return {
        ok: false,
        error: 'Ancient Pathways directory not found. Please ensure it is installed at Desktop/Ancient Pathways.',
      };
    }

    const jobs = readJobs();
    let job = jobs.find(j => j.title.toLowerCase().includes(ep.title.toLowerCase()) || j.title.toLowerCase().includes(ep.id));
    if (!job) {
      job = createJob({
        title: `Ancient Pathways: ${ep.title}`,
        format: 'long',
        brief: `${ep.code} · ${ep.era} · ${ep.mainCharacter}`,
      });
      jobs.push(job);
    }

    // A single-hop jump to media_production is only actually legal from
    // script_qa — from a fresh job (state idea) it throws, which used to
    // report a successful Python render as a failure. Walks the chain instead.
    job = fastForwardToMediaProduction(job, { by: 'studio', note: 'Ancient Pathways pipeline runs its own stages internally' });
    job = { ...job, externalRenderer: 'ancient-pathways', burnSubtitles: undefined, outputSpec: undefined };
    // transition() returns a NEW object; `jobs` still holds whatever `job`
    // pointed to before that call (the array push above captured the
    // pre-transition object too), so the array must be re-synced or the
    // fast-forwarded state is never actually persisted.
    const jobIdx = jobs.findIndex(j => j.id === job!.id);
    if (jobIdx >= 0) jobs[jobIdx] = job; else jobs.push(job);
    writeJobs(jobs);

    const onProgress = (p: { stage: string; note: string }) => {
      try {
        e.sender.send('homebot:media:ancient-pathways-progress', {
          jobId: job.id,
          episodeId: ep.id,
          ...p,
        });
      } catch {
        /* window closed */
      }
    };

    try {
      const res = await runEpisodePipeline({
        episodeId: ep.id,
        dir,
        onProgress,
      });

      if (!res.ok) {
        return { ok: false, error: res.error || 'Episode render failed.' };
      }

      const qa = await verifyAncientPathwaysRender(res.renderPath!);

      const updatedJobs = readJobs();
      const idx = updatedJobs.findIndex(j => j.id === job.id);
      if (idx >= 0) {
        updatedJobs[idx].renderPath = res.renderPath;
        if (updatedJobs[idx].state === 'media_production') {
          updatedJobs[idx] = transition(updatedJobs[idx], 'render_qa', {
            by: 'studio',
            note: '1080p master render complete',
          });
        }
        if (!qa.ok && updatedJobs[idx].state === 'render_qa') {
          updatedJobs[idx] = transition(updatedJobs[idx], 'needs_revision', {
            by: 'studio',
            note: `Automatic render QA: ${qa.failures.join('; ')}`,
          });
        }
        writeJobs(updatedJobs);
        if (!qa.ok) {
          return { ok: false, error: `Rendered, but it did not pass checks: ${qa.failures.join('; ')}.`, job: updatedJobs[idx], renderPath: res.renderPath };
        }
        return { ok: true, job: updatedJobs[idx], renderPath: res.renderPath };
      }

      if (!qa.ok) {
        return { ok: false, error: `Rendered, but it did not pass checks: ${qa.failures.join('; ')}.`, renderPath: res.renderPath };
      }
      return { ok: true, renderPath: res.renderPath };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('homebot:media:ancient-pathways-showrunner', async (e, options: {
    prompt: string;
    duration: number;
    characters: string;
    name: string;
  }) => {
    const {
      runShowrunner,
      resolveAncientPathwaysDir,
    } = await import('../../ancient-pathways');
    const { readJobs, writeJobs } = await import('../../tools/media');
    const { createJob, transition, fastForwardToMediaProduction } = await import('../../media-studio');

    const dir = resolveAncientPathwaysDir();
    if (!dir) {
      return { ok: false, error: 'Ancient Pathways directory not found.' };
    }

    // Every Showrunner job starts fresh (state idea) and, before this fix,
    // jumped straight to render_qa — idea has no legal edge to render_qa, so
    // this threw on every single production regardless of whether the Python
    // render succeeded. Fast-forward to media_production now instead.
    let job = createJob({
      title: `Production: ${options.name}`,
      format: 'long',
      brief: `Showrunner — ${options.prompt.slice(0, 120)}`,
    });
    job = fastForwardToMediaProduction(job, { by: 'studio', note: 'Showrunner runs its own stages internally' });
    job = { ...job, externalRenderer: 'ancient-pathways', burnSubtitles: undefined, outputSpec: undefined };
    const jobs = readJobs();
    jobs.push(job);
    writeJobs(jobs);

    const onProgress = (p: { stage: string; note: string }) => {
      try {
        e.sender.send('homebot:media:ancient-pathways-progress', {
          jobId: job.id,
          ...p,
        });
      } catch {
        /* window closed */
      }
    };

    try {
      const res = await runShowrunner({
        prompt: options.prompt,
        duration: options.duration,
        characters: options.characters,
        name: options.name,
        dir,
        onProgress,
      });

      if (!res.ok) {
        return { ok: false, error: res.error || 'Showrunner failed.' };
      }

      const qa = await verifyAncientPathwaysRender(res.outputPath!);

      const updatedJobs = readJobs();
      const idx = updatedJobs.findIndex(j => j.id === job.id);
      if (idx >= 0) {
        updatedJobs[idx].renderPath = res.outputPath;
        if (updatedJobs[idx].state === 'media_production') {
          updatedJobs[idx] = transition(updatedJobs[idx], 'render_qa', {
            by: 'studio',
            note: 'Showrunner production complete',
          });
        }
        if (!qa.ok && updatedJobs[idx].state === 'render_qa') {
          updatedJobs[idx] = transition(updatedJobs[idx], 'needs_revision', {
            by: 'studio',
            note: `Automatic render QA: ${qa.failures.join('; ')}`,
          });
        }
        writeJobs(updatedJobs);
        if (!qa.ok) {
          return { ok: false, error: `Rendered, but it did not pass checks: ${qa.failures.join('; ')}.`, job: updatedJobs[idx], renderPath: res.outputPath };
        }
        return { ok: true, job: updatedJobs[idx], renderPath: res.outputPath };
      }

      if (!qa.ok) {
        return { ok: false, error: `Rendered, but it did not pass checks: ${qa.failures.join('; ')}.`, renderPath: res.outputPath };
      }
      return { ok: true, renderPath: res.outputPath };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  // Character Anchor Workbench. Reads are free; a save that would replace a
  // hand-placed box is refused (CONFIRM_OVERWRITE) unless the owner confirmed it.
  ipcMain.handle('homebot:media:ancient-pathways-get-anchors', async (_e, character?: string) => {
    const { getCharacterAnchors } = await import('../../ancient-pathways');
    return getCharacterAnchors(character);
  });

  ipcMain.handle('homebot:media:ancient-pathways-get-sprite', async (_e, character: string, group: string, pose: string) => {
    const { getCharacterPoseSprite } = await import('../../ancient-pathways');
    return getCharacterPoseSprite(character, group, pose);
  });

  ipcMain.handle('homebot:media:ancient-pathways-save-anchor', async (_e, args: any) => {
    const { saveCharacterAnchor } = await import('../../ancient-pathways');
    return saveCharacterAnchor(args);
  });

  ipcMain.handle('homebot:media:ancient-pathways-suggest-anchors', async (_e, character?: string) => {
    const { suggestCharacterAnchors } = await import('../../ancient-pathways');
    return suggestCharacterAnchors(character);
  });

  // ── Movie Generation Router ────────────────────────────────────────────────
  // Wires MovieProjectRunner.runProject() (which uses GenerationRouter + all 5
  // providers, including the Ancient Pathways local 2D adapter) behind an IPC
  // channel reachable from the MediaStudio UI.
  ipcMain.handle('homebot:media:movie:run', async (_e, options: {
    projectDir: string;
    freeOnly?: boolean;
    allowDeferred?: boolean;
    allowWatermark?: boolean;
  }) => {
    try {
      const { MovieProjectRunner } = await import('../../movie/project-runner');
      const { isWithinHomeDir } = await import('../../utils/home-boundary');

      const homeDir = os.homedir();
      let resolved: string;
      try {
        resolved = path.resolve(options.projectDir);
      } catch {
        return { ok: false, error: 'Project directory path is invalid.' };
      }

      if (!isWithinHomeDir(resolved, homeDir)) {
        return {
          ok: false,
          error: 'The project directory must be inside your user folder.',
        };
      }

      const projectPath = path.join(resolved, 'project.json');
      if (!fs.existsSync(projectPath)) {
        return {
          ok: false,
          error: `No project.json found in ${resolved}. Create a movie project first.`,
        };
      }

      const report = await MovieProjectRunner.runProject(resolved, {
        freeOnly: options.freeOnly,
        allowDeferred: options.allowDeferred,
        allowWatermark: options.allowWatermark,
      });

      if (report.failedShots > 0) {
        const detail = report.results.find(result => result.error)?.error;
        // Keep the full routing diagnostics in the report/log. The panel should
        // lead with the action the person can take, not six probe explanations.
        const guidance = detail?.includes('needs Online access.')
          ? 'Online access is off. Turn on Online in Settings, or use a provider on this PC.'
          : detail || 'Check the project log for details.';
        return {
          ok: false,
          report,
          error: `${report.failedShots} ${report.failedShots === 1 ? 'shot' : 'shots'} failed. ${guidance}`,
        };
      }
      return { ok: true, report };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('homebot:media:movie:list-projects', async () => {
    try {
      const homeDir = os.homedir();
      const projectsRoot = path.join(homeDir, 'Desktop', 'homebot-movie-projects');
      if (!fs.existsSync(projectsRoot)) {
        return { ok: true, projects: [] };
      }
      const dirs = fs.readdirSync(projectsRoot).filter((f) => {
        const fp = path.join(projectsRoot, f);
        return fs.statSync(fp).isDirectory() && fs.existsSync(path.join(fp, 'project.json'));
      });
      const projects = dirs.map((d) => {
        const p = JSON.parse(fs.readFileSync(path.join(projectsRoot, d, 'project.json'), 'utf-8'));
        return { id: d, projectDir: path.join(projectsRoot, d), ...p };
      });
      return { ok: true, projects };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  // ── Storyboard & Visual Deck IPC Handlers ────────────────────────────────────
  ipcMain.handle('homebot:media:movie:colab:list', async (_e, args: { projectDir?: unknown }) => {
    try {
      const { listColabJobs } = await import('../../movie/colab-queue');
      return { ok: true, jobs: listColabJobs(String(args?.projectDir ?? '')) };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Could not refresh the Colab queue.' };
    }
  });

  ipcMain.handle('homebot:media:movie:colab:cancel', async (_e, args: {
    projectDir?: unknown;
    ticketId?: unknown;
    expectedAttempts?: unknown;
  }) => {
    try {
      const { cancelColabJob } = await import('../../movie/colab-queue');
      const job = cancelColabJob({
        projectDir: String(args?.projectDir ?? ''),
        ticketId: String(args?.ticketId ?? ''),
        expectedAttempts: args?.expectedAttempts as number | undefined,
      });
      return { ok: true, job };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Could not cancel that pending Colab ticket.' };
    }
  });

  ipcMain.handle('homebot:media:movie:colab:retry', async (_e, args: {
    projectDir?: unknown;
    ticketId?: unknown;
    expectedAttempts?: unknown;
  }) => {
    try {
      const { retryColabJob } = await import('../../movie/colab-queue');
      const job = retryColabJob({
        projectDir: String(args?.projectDir ?? ''),
        ticketId: String(args?.ticketId ?? ''),
        expectedAttempts: args?.expectedAttempts as number | undefined,
      });
      return { ok: true, job };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Could not retry that Colab ticket.' };
    }
  });

  ipcMain.handle('homebot:media:storyboard:create', async (_ev, args: any) => {
    const res = await invokeTool(_ev, 'media_create_storyboard', args || {});
    return { ok: res.success, result: res.result, error: res.error };
  });

  ipcMain.handle('homebot:media:storyboard:list', async (event) => {
    const res = await invokeTool(event, 'media_list_storyboards', {});
    return { ok: res.success, storyboards: (res.result as any)?.storyboards || [], error: res.error };
  });

  // The Storyboard's explicit frame provider choice: status, per-project choice,
  // and the first-use confirmation a paid provider needs. None generates anything.
  ipcMain.handle('homebot:media:storyboard:frame-providers', async () => {
    const { describeStoryboardFrameProviders } = await import('../../movie/storyboard-frame-providers');
    return { ok: true, providers: await describeStoryboardFrameProviders() };
  });

  ipcMain.handle('homebot:media:storyboard:set-frame-provider', async (_ev, args: { projectId: string; frameProvider: string }) => {
    const { setStoryboardFrameProvider } = await import('../../tools/media-storyboard');
    const res = await setStoryboardFrameProvider(args || {});
    return res.success ? { ok: true, frameProvider: (res.result as any).frameProvider } : { ok: false, error: res.error };
  });

  ipcMain.handle('homebot:media:storyboard:set-video-model', async (_ev, args: { projectId: string; videoModelRef: string }) => {
    const { setStoryboardVideoModel } = await import('../../tools/media-storyboard');
    const res = await setStoryboardVideoModel(args || {});
    return res.success ? { ok: true, videoModelRef: (res.result as any).videoModelRef } : { ok: false, error: res.error };
  });

  ipcMain.handle('homebot:media:storyboard:confirm-paid-frames', async (_ev, frameProvider: string) => {
    const { recordPaidFrameConfirmation } = await import('../../movie/storyboard-frame-providers');
    return recordPaidFrameConfirmation(frameProvider);
  });

  ipcMain.handle('homebot:media:storyboard:get', async (_ev, projectId: string) => {
    const res = await invokeTool(_ev, 'media_get_storyboard', { projectId });
    return { ok: res.success, result: res.result, error: res.error };
  });

  ipcMain.handle('homebot:media:storyboard:generate-frame', async (_ev, args: { projectId: string; sceneId?: string; shotId: string; prompt?: string }) => {
    const res = await invokeTool(_ev, 'media_generate_storyboard_frame', args || {});
    return { ok: res.success, result: res.result, error: res.error };
  });

  ipcMain.handle('homebot:media:storyboard:set-shot-image', async (_ev, args: { projectId: string; sceneId?: string; shotId: string; imagePath: string }) => {
    const res = await invokeTool(_ev, 'media_set_storyboard_image', args || {});
    return { ok: res.success, result: res.result, error: res.error };
  });

  ipcMain.handle('homebot:media:storyboard:save', async (_ev, args: { projectId: string; sceneId?: string; shots: any[]; burnSubtitles?: boolean; captionStyle?: unknown; outputSpec?: unknown; musicEnabled?: boolean; musicVolume?: number }) => {
    // The Storyboard Deck always sends the whole scene; a shot it omits was deleted.
    const res = await invokeTool(_ev, 'media_save_storyboard', { ...(args || {}), replaceShotList: true });
    return res.success
      ? { ok: true, message: String((res.result as any)?.message ?? 'Storyboard updated successfully.') }
      : { ok: false, error: res.error };
  });

  ipcMain.handle('homebot:media:storyboard:render', async (_ev, args: { projectId: string; sceneId?: string; motion?: boolean; burnSubtitles?: boolean; outputSpec?: unknown; variantId?: unknown; narrationEngine?: unknown; colorGrade?: string; musicEnabled?: boolean; musicTrack?: string; musicVolume?: number; encoder?: 'auto' | 'nvenc' | 'cpu' }) => {
    try {
      const res = await invokeTool(_ev, 'media_render_storyboard', {
        projectId: args.projectId,
        sceneId: args.sceneId,
        motion: args.motion !== false,
        burnSubtitles: args.burnSubtitles,
        ...(args.colorGrade ? { colorGrade: args.colorGrade } : {}),
        ...(args.outputSpec === undefined ? {} : { outputSpec: args.outputSpec }),
        ...(args.variantId === undefined ? {} : { variantId: args.variantId }),
        ...(args.narrationEngine === undefined ? {} : { narrationEngine: args.narrationEngine }),
        ...(args.musicEnabled === undefined ? {} : { musicEnabled: args.musicEnabled }),
        ...(args.musicTrack === undefined ? {} : { musicTrack: args.musicTrack }),
        ...(args.musicVolume === undefined ? {} : { musicVolume: args.musicVolume }),
        ...(args.encoder === undefined ? {} : { encoder: args.encoder }),
      });
      return res.success || res.result?.variants
          ? { ok: res.success, moviePath: res.result.moviePath, durationSec: res.result.durationSec, totalShots: res.result.totalShots, jobId: res.result.jobId,
              ...(res.result.outputSpec ? { outputSpec: res.result.outputSpec } : {}), renderedOutput: res.result.renderedOutput,
              ...(res.result.variants ? { variants: res.result.variants } : {}), ...(res.error ? { error: res.error } : {}),
              ...(res.result.warning ? { warning: res.result.warning } : {}) }
        : { ok: false, error: res.error, code: res.code };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('homebot:media:storyboard:breakdown', async (_ev, args: { script: string; genre?: string; shotCount?: number; title?: string; projectId?: string; autoGenerateFrames?: boolean; frameProvider?: string }) => {
    try {
      const res = await invokeTool(_ev, 'media_breakdown_script', args || {});
      if (!res.success) return { ok: false, error: res.error, code: res.code };
      const { projectId, title, genre, shots, totalDurationSec, projectDir, framesGenerated, framesSkipped } = res.result;
      return {
        ok: true, projectId, title, genre, shots, totalDurationSec, projectDir,
        // Present only when frames were requested, keeping the legacy result shape otherwise.
        ...(framesGenerated !== undefined ? { framesGenerated } : {}),
        ...(framesSkipped ? { framesSkipped } : {}),
      };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  // ── Generate episode script (premise → owner's OpenAI-compatible provider) ──
  // Main process only: the API key is read here and never sent to the renderer.
  // Generating writes nothing; save-script persists through the same director
  // save path as Auto-Direct, so Media Studio loads it like any storyboard.
  ipcMain.handle('homebot:media:storyboard:generate-script', async (_ev, args: { premise?: string; shotCount?: number; genre?: string }) => {
    try {
      assertEnabled();
      const { generateEpisodeScript } = await import('../../movie/episode-script-generator');
      const { getSettings } = await import('../../config-manager');
      const { resolveCloudLLM } = await import('../../../shared/cloud-llm');
      const { assertProviderOnlineAccess } = await import('../../utils/provider-network-policy');
      const config = resolveCloudLLM(getSettings() as any).config ?? undefined;
      const script = await generateEpisodeScript(
        { premise: String(args?.premise ?? ''), shotCount: args?.shotCount, genre: args?.genre },
        { config, assertOnline: assertProviderOnlineAccess },
      );
      return { ok: true, script };
    } catch (err: any) {
      return { ok: false, code: err?.code, error: err?.message || 'Could not generate an episode script.' };
    }
  });

  ipcMain.handle('homebot:media:storyboard:save-script', async (_ev, args: { script?: unknown; premise?: string }) => {
    try {
      assertEnabled();
      const { parseEpisodeScriptPayload } = await import('../../movie/episode-script-generator');
      const { directScriptToStoryboard } = await import('../../movie/script-director');
      const script = parseEpisodeScriptPayload(args?.script);
      const res = await directScriptToStoryboard({
        script: String(args?.premise || script.logline || script.title),
        title: script.title,
        notes: script.logline,
        directed: script,
      });
      if (!res.ok) return { ok: false, error: res.error };
      return { ok: true, projectId: res.projectId, title: res.title, genre: res.genre, shots: res.shots, totalDurationSec: res.totalDurationSec };
    } catch (err: any) {
      return { ok: false, code: err?.code, error: err?.message || 'Could not save the episode script as a storyboard.' };
    }
  });

  // ── Series Settings Catalog & Multi-Plane IPC Handlers ───────────────────────
  ipcMain.handle('homebot:media:series-settings:list', async (_ev, seriesId: string) => {
    try {
      assertEnabled();
      const { listSeriesSettings } = await import('../../series-settings');
      const settings = await listSeriesSettings(seriesId);
      return { ok: true, settings };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('homebot:media:series-settings:get', async (_ev, seriesId: string, settingId: string) => {
    try {
      assertEnabled();
      const { getSetting } = await import('../../series-settings');
      const bundle = await getSetting(seriesId, settingId);
      return { ok: true, bundle };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('homebot:media:series-settings:save', async (_ev, args: {
    seriesId: string;
    manifest: any;
    bgBase64: string;
    fgBase64?: string;
    previewBase64?: string;
  }) => {
    try {
      assertEnabled();
      const { saveSetting } = await import('../../series-settings');
      const bgBuf = Buffer.from(args.bgBase64, 'base64');
      const fgBuf = args.fgBase64 ? Buffer.from(args.fgBase64, 'base64') : undefined;
      const previewBuf = args.previewBase64 ? Buffer.from(args.previewBase64, 'base64') : undefined;
      const bundle = await saveSetting(args.seriesId, args.manifest, bgBuf, fgBuf, previewBuf);
      return { ok: true, bundle };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('homebot:media:series-settings:delete', async (_ev, seriesId: string, settingId: string) => {
    try {
      assertEnabled();
      const { deleteSetting } = await import('../../series-settings');
      const deleted = await deleteSetting(seriesId, settingId);
      return { ok: true, deleted };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('homebot:media:series-settings:segment', async (_ev, args: { imageBase64?: string; bgPath?: string; preferCpu?: boolean }) => {
    try {
      assertEnabled();
      const { segmentSettingImage } = await import('../../tools/media-foreground-segmenter');

      // The sandboxed renderer cannot read files, so it may name the plate instead of
      // posting its bytes. Confine that path to the series storage root before reading
      // it — a caller-supplied path is otherwise an arbitrary-file-read primitive.
      let inBuf: Buffer | undefined;
      if (args.bgPath) {
        const { getSeriesStorageBaseDir } = await import('../../series-settings');
        const root = getSeriesStorageBaseDir();
        const resolved = path.resolve(args.bgPath);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(resolved);
        } catch {
          return { ok: false, error: 'Plate file not found.' };
        }
        if (!resolved.startsWith(root + path.sep) || stat.isDirectory()) {
          return { ok: false, error: 'Plate path is outside the series settings storage.' };
        }
        inBuf = fs.readFileSync(resolved);
      } else if (args.imageBase64) {
        inBuf = Buffer.from(args.imageBase64, 'base64');
      } else {
        return { ok: false, error: 'Segment needs either imageBase64 or bgPath.' };
      }

      const result = await segmentSettingImage(inBuf, { preferCpu: args.preferCpu !== false });
      return {
        ok: result.ok,
        bgBase64: result.bgBuffer.toString('base64'),
        fgBase64: result.fgBuffer.toString('base64'),
        engineUsed: result.engineUsed,
        error: result.error,
      };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

}
