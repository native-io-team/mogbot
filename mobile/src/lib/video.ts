/**
 * Videos in a message (issue 101): what counts as one, its limits, the frames the
 * agent looks at, the words each state says, and the run from picked to
 * staged (frames, then the upload) with what each failure leaves you to do.
 *
 * The limits and the failure sentences are the Mac's (`agents/attachments.rs`,
 * through the protocol), so the phone and the desk say the same thing. The
 * frames are taken here, on the phone (`videoFrames.ts`), so the Mac needs
 * no ffmpeg. Pure apart from what `runVideo` is handed, so it is tested
 * without a picker, a camera roll or a Mac.
 */

import {
  MAX_VIDEO_BYTES,
  MAX_VIDEO_FRAMES,
  MAX_VIDEO_MS,
  VIDEO_CANT_READ,
  VIDEO_EXTS,
  VIDEO_MAC_FULL,
  VIDEO_TOO_BIG,
} from '@shipstudio/companion-protocol';
import type { PickedFile } from './files';
import type { PendingAttachment } from './sync';
import { Cancelled, WireFailure } from './transport';

/** About a dozen: the first, the last, and evenly between. */
export const VIDEO_FRAMES = 12;
/** The last frame is read this far before the end, where every decoder has one. */
const END_MARGIN_MS = 100;
const MB = 1024 * 1024;

const VIDEO_MIMES = ['video/mp4', 'video/quicktime', 'video/x-m4v', 'video/webm'];

/** A video the agent is handed with frames; anything else that plays is an ordinary file. */
export function isVideo(file: { name: string; mime: string }): boolean {
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
  return (VIDEO_EXTS as readonly string[]).includes(ext) || VIDEO_MIMES.includes(file.mime);
}

/** Over 200 MB or 10 minutes, by what the picker said. Unknown counts as fitting: the Mac checks. */
export function tooBig(file: { size?: number; durationMs?: number }): boolean {
  return (
    (file.size != null && file.size > MAX_VIDEO_BYTES) ||
    (file.durationMs != null && file.durationMs > MAX_VIDEO_MS)
  );
}

/**
 * When to read each frame, in ms: the first, the last and evenly between,
 * `count` of them. A length the phone doesn't know gets the first frame
 * only (the Mac reads its own length); a very short clip gets fewer, at
 * least a quarter second apart.
 */
export function frameTimes(durationMs: number | undefined, count = VIDEO_FRAMES): number[] {
  const n = Math.min(Math.max(1, Math.floor(count)), MAX_VIDEO_FRAMES);
  if (!durationMs || !(durationMs > 0)) return [0];
  const end = Math.max(0, durationMs - END_MARGIN_MS);
  const fits = Math.min(n, Math.floor(end / 250) + 1);
  if (fits <= 1) return [0];
  return Array.from({ length: fits }, (_, i) => Math.round((end * i) / (fits - 1)));
}

/** "0:42", "10:00". */
export function formatLength(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** MB as the tile says it: whole from 10 MB, one decimal below. */
function mb(bytes: number, of: number): string {
  const n = bytes / MB;
  return of >= 10 * MB ? String(Math.round(n)) : n.toFixed(1);
}

/** Under the name, once picked: "0:42 · 38 MB". */
export function pickedLine(file: { size?: number; durationMs?: number }): string {
  const parts: string[] = [];
  if (file.durationMs) parts.push(formatLength(file.durationMs));
  if (file.size != null) parts.push(`${mb(file.size, file.size)} MB`);
  return parts.join(' · ');
}

export const framesLine = (done: number, of: number) => `Taking frames · ${done} of ${of}`;
export const uploadingLine = (sent: number, total: number) =>
  `Uploading · ${mb(sent, total)} of ${mb(total, total)} MB`;
export const cutOffLine = (sent: number, total: number) =>
  `Upload cut off at ${mb(sent, total)} of ${mb(total, total)} MB.`;

/** Why a video didn't go, each with its own sentence and only the actions that fix it. */
export type VideoProblem = 'too_big' | 'cant_read' | 'cut_off' | 'mac_full';

/** Try again re-sends this one file's upload; the others only come off with ×. */
export const canRetry = (p: VideoProblem) => p === 'cut_off' || p === 'mac_full';

export function problemLine(p: VideoProblem, sent = 0, total = 0): string {
  switch (p) {
    case 'too_big':
      return VIDEO_TOO_BIG;
    case 'cant_read':
      return VIDEO_CANT_READ;
    case 'mac_full':
      return VIDEO_MAC_FULL;
    case 'cut_off':
      return cutOffLine(sent, total);
  }
}

/** What an upload's failure was, for a video: the Mac's refusals by status, anything else cut it off. */
export function uploadProblem(e: unknown): VideoProblem | 'cancelled' {
  if (e instanceof Cancelled) return 'cancelled';
  if (e instanceof WireFailure) {
    if (e.status === 413) return 'too_big';
    if (e.status === 507) return 'mac_full';
    if (e.status === 415 || e.status === 422) return 'cant_read';
  }
  return 'cut_off';
}

/** A picked video and how far it got. */
export type VideoStage =
  | { phase: 'frames'; done: number; of: number; poster?: string }
  | { phase: 'uploading'; sent: number }
  | { phase: 'failed'; problem: VideoProblem; sent: number }
  | { phase: 'staged' };

export interface VideoRunDeps {
  /** Frames at these times, as local JPEG files, in order; `onFrame` after each (with the first one's file). */
  frames(
    uri: string,
    times: number[],
    onFrame: (done: number, first?: string) => void
  ): Promise<string[]>;
  /** One file's upload (`session.upload`): the fraction sent so far, and a stop. */
  upload(
    file: PickedFile,
    onProgress: (fraction: number) => void,
    signal: AbortSignal
  ): Promise<{ blobId: string; name: string; mime: string; size: number }>;
  onStage(stage: VideoStage): void;
}

/** A picked video, with what it knows of itself. */
export type PickedVideo = PickedFile & { durationMs?: number };

/** What a run keeps between tries: the frames, so Try again only uploads. */
export interface VideoRun {
  /** The frames taken, once there are any: the first is the poster. */
  frames: string[];
  /** Frames, then the upload; resolves with the video and its frames to send, or null. */
  start(): Promise<PendingAttachment[] | null>;
  /** Stops the upload; the run resolves null and says nothing more. */
  cancel(): void;
}

/**
 * Picked → frames → uploaded. Too big is said before anything is read; a
 * video no frame can be read from is "can't read"; the upload's failures
 * are the Mac's (too big, full) or cut off where it stopped. Cancel is
 * silent. `start` again after a failure goes straight to the upload.
 */
export function runVideo(video: PickedVideo, deps: VideoRunDeps): VideoRun {
  let controller: AbortController | null = null;
  const run: VideoRun = {
    frames: [],
    async start() {
      const fail = (problem: VideoProblem, sent = 0) => {
        deps.onStage({ phase: 'failed', problem, sent });
        return null;
      };
      if (tooBig(video)) return fail('too_big');
      const abort = new AbortController();
      controller = abort;
      if (!run.frames.length) {
        const times = frameTimes(video.durationMs);
        deps.onStage({ phase: 'frames', done: 0, of: times.length });
        try {
          run.frames = await deps.frames(video.uri, times, (done, first) =>
            deps.onStage({
              phase: 'frames',
              done,
              of: times.length,
              ...(first ? { poster: first } : {}),
            })
          );
        } catch {
          run.frames = [];
        }
        if (abort.signal.aborted) return null;
        if (!run.frames.length) return fail('cant_read');
      }
      const total = video.size ?? 0;
      let sent = 0;
      deps.onStage({ phase: 'uploading', sent: 0 });
      try {
        const ref = await deps.upload(
          video,
          (fraction) => {
            sent = Math.round(fraction * total);
            deps.onStage({ phase: 'uploading', sent });
          },
          abort.signal
        );
        // The frames are small: they follow, each its own blob, in time order.
        const frames: PendingAttachment[] = [];
        for (const [i, uri] of run.frames.entries()) {
          const name = `frame-${String(i + 1).padStart(2, '0')}.jpg`;
          const f = await deps.upload({ uri, name, mime: 'image/jpeg' }, () => {}, abort.signal);
          frames.push({ ...f, uri, role: 'frame' });
        }
        deps.onStage({ phase: 'staged' });
        return [
          {
            ...ref,
            uri: video.uri,
            role: 'video',
            poster: run.frames[0],
            ...(video.durationMs ? { durationMs: video.durationMs } : {}),
          },
          ...frames,
        ];
      } catch (e) {
        const problem = uploadProblem(e);
        if (problem === 'cancelled' || abort.signal.aborted) return null;
        return fail(problem, sent);
      }
    },
    cancel() {
      controller?.abort();
    },
  };
  return run;
}

/** A message's attachments as `agents.send` takes them: the video's role and length go with it. */
export function sendItems(
  files: PendingAttachment[]
): { blobId: string; role?: 'video' | 'frame'; durationMs?: number }[] {
  return files.map((f) => ({
    blobId: f.blobId,
    ...(f.role ? { role: f.role } : {}),
    ...(f.role === 'video' && f.durationMs ? { durationMs: Math.round(f.durationMs) } : {}),
  }));
}

/** Files the 10-file limit counts: a video's frames go free. */
export const counted = (files: { role?: string }[]) =>
  files.filter((f) => f.role !== 'frame').length;
