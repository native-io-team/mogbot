/**
 * Video attachments on the desk (#101, spec-video-attachments.md): what a
 * video may be, the words for each state, and its frames, taken here in the
 * webview so the Mac needs no ffmpeg. The agent gets the file, about twelve
 * still frames (the first, the last and evenly between, 1024 px JPEG), its
 * length and its size; it reads the frames like any picture.
 *
 * Nothing here talks to the Mac; the composer and the bubble use it.
 */

import { expectedMessage } from './errors';
import { formatBytes, MAX_VIDEO_BYTES, MAX_VIDEO_MS, VIDEO_MAC_FULL } from './agents';

/** One video per message, up to 200 MB and ten minutes: the Mac's own limits. */
export { MAX_VIDEO_BYTES };
export const MAX_VIDEO_SECONDS = MAX_VIDEO_MS / 1000;
/** How many frames the agent gets. */
export const VIDEO_FRAMES = 12;
/** A frame's longer side. */
export const FRAME_SIDE = 1024;

const VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime', 'video/x-m4v', 'video/webm']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'webm']);

/** Whether a picked file is a video this can take: by its type, else its name. */
export function isVideo(file: { mime?: string; name: string }): boolean {
  if (file.mime && VIDEO_MIMES.has(file.mime)) return true;
  return VIDEO_EXTENSIONS.has(extensionOf(file.name));
}

/** "mov", "mp4": the name's extension, lower case. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** "0:42", "1:12", "10:00", "1:02:05": a length as people read it. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** The words for each state, one place (the spec's exact copy). */
export const videoWords = {
  meta: (seconds: number | undefined, bytes: number) =>
    seconds === undefined ? videoBytes(bytes) : `${formatDuration(seconds)} · ${videoBytes(bytes)}`,
  taking: (done: number, of: number) => `Taking frames · ${done} of ${of}`,
  tooBig: expectedMessage('Too big. Videos can be up to 200 MB and 10 minutes.'),
  cantRead: expectedMessage("Can't read this video. Export it again as an mp4."),
  noFrames: expectedMessage("Couldn't read frames from this video. It goes as a file only."),
  /** The Mac's own words when it has under 2 GB free (agents_send refuses with them). */
  macFull: expectedMessage(VIDEO_MAC_FULL),
  oneVideo: expectedMessage('You can send one video at a time.'),
  lookedFrames: (frames: number) => `Looked at ${frames} frames of a video`,
  looked: (frames: number, seconds: number) =>
    `Looked at ${frames} frames of a ${formatDuration(seconds)} video`,
  tryAgain: 'Try again',
  cantPlay: "This video can't play here.",
  open: 'Open',
};

/** "38 MB", "2.1 GB": a video's size (attachments elsewhere stop at MB). */
export function videoBytes(bytes: number): string {
  const gb = bytes / (1024 * 1024 * 1024);
  return gb >= 1 ? `${gb.toFixed(1)} GB` : formatBytes(bytes);
}

/** Whether a video is over the limits: the refusal to show, or null. */
export function videoRefusal(video: { size: number; duration?: number }): string | null {
  if (video.size > MAX_VIDEO_BYTES) return videoWords.tooBig;
  if (video.duration !== undefined && video.duration > MAX_VIDEO_SECONDS) return videoWords.tooBig;
  return null;
}

/**
 * When to take each frame: the first, the last, and evenly between. A frame
 * a hair before the end, since a seek to the very end shows nothing in some
 * decoders. A clip shorter than a second gives fewer frames, never repeats.
 */
export function frameTimes(duration: number, count = VIDEO_FRAMES): number[] {
  if (!Number.isFinite(duration) || duration <= 0) return [0];
  const n = Math.max(1, Math.min(count, Math.floor(duration * 4) + 1));
  const last = Math.max(0, duration - 0.05);
  if (n === 1) return [0];
  return Array.from({ length: n }, (_, i) => Math.round(((last * i) / (n - 1)) * 1000) / 1000);
}

/** A frame's size: the longer side at most `side`, never larger than the video. */
export function frameSize(width: number, height: number, side = FRAME_SIDE) {
  const scale = Math.min(1, side / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** What taking frames found. */
export interface VideoFrames {
  duration: number;
  width: number;
  height: number;
  /** JPEGs in time order; empty when the webview couldn't decode a frame. */
  frames: Blob[];
}

/** The video couldn't be read at all: no length, no picture. */
export class VideoReadError extends Error {
  constructor() {
    super(videoWords.cantRead);
    this.name = 'VideoReadError';
  }
}

/** What taking frames needs from the page: here so a test can stand in for the decoder. */
export interface FrameDeps {
  video: () => HTMLVideoElement;
  canvas: () => HTMLCanvasElement;
}

const pageDeps: FrameDeps = {
  video: () => document.createElement('video'),
  canvas: () => document.createElement('canvas'),
};

function once(target: EventTarget, ok: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      target.removeEventListener(ok, done);
      target.removeEventListener('error', fail);
      signal?.removeEventListener('abort', abort);
      resolve();
    };
    const fail = () => {
      target.removeEventListener(ok, done);
      target.removeEventListener('error', fail);
      signal?.removeEventListener('abort', abort);
      reject(new VideoReadError());
    };
    const abort = () => {
      target.removeEventListener(ok, done);
      target.removeEventListener('error', fail);
      reject(new DOMException('Stopped', 'AbortError'));
    };
    target.addEventListener(ok, done);
    target.addEventListener('error', fail);
    signal?.addEventListener('abort', abort);
  });
}

/**
 * Take the frames of the video at `url` (a local file the webview may load).
 * Throws VideoReadError when it has no length or picture at all; a decoder
 * that gives the length but no pictures (Linux without gstreamer) returns no
 * frames, and the video goes as a file only.
 */
export async function takeFrames(
  url: string,
  {
    onProgress,
    signal,
    deps = pageDeps,
  }: {
    onProgress?: (done: number, of: number) => void;
    signal?: AbortSignal;
    deps?: FrameDeps;
  } = {}
): Promise<VideoFrames> {
  const video = deps.video();
  video.muted = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.src = url;
  try {
    await once(video, 'loadeddata', signal);
    const { duration, videoWidth: width, videoHeight: height } = video;
    if (!Number.isFinite(duration) || duration <= 0 || !width || !height) {
      throw new VideoReadError();
    }
    const times = frameTimes(duration);
    const size = frameSize(width, height);
    const canvas = deps.canvas();
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    const frames: Blob[] = [];
    onProgress?.(0, times.length);
    for (const time of times) {
      signal?.throwIfAborted();
      video.currentTime = time;
      await once(video, 'seeked', signal);
      const frame = context ? await draw(context, canvas, video, size) : null;
      if (!frame) return { duration, width, height, frames: [] };
      frames.push(frame);
      onProgress?.(frames.length, times.length);
    }
    return { duration, width, height, frames };
  } finally {
    video.removeAttribute('src');
    video.load?.();
  }
}

function draw(
  context: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  size: { width: number; height: number }
): Promise<Blob | null> {
  try {
    context.drawImage(video, 0, 0, size.width, size.height);
  } catch {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.82));
}

/** A step's own words for reading one of a video's frames ("Read frame-01.jpg"). */
const FRAME_READ = /^Read frame-\d{2}\.(?:jpe?g|png)$/;

/** A run of the timeline: one step as it was, or the frames of a video read in a row. */
export type FoldedStep<S> = { step: S; index: number } | { frames: S[]; index: number };

/**
 * What it did, with a video's frames read in a row folded into one line
 * ("Looked at 12 frames of a 0:42 video", #101): each frame on its own was
 * twelve lines saying the same thing. A single frame read stays a step.
 */
export function foldFrameReads<S extends { kind: string; label: string }>(
  steps: readonly S[]
): FoldedStep<S>[] {
  const out: FoldedStep<S>[] = [];
  for (let i = 0; i < steps.length; i++) {
    let end = i;
    while (end < steps.length && steps[end].kind === 'read' && FRAME_READ.test(steps[end].label))
      end++;
    if (end - i >= 2) {
      out.push({ frames: steps.slice(i, end), index: i });
      i = end - 1;
    } else out.push({ step: steps[i], index: i });
  }
  return out;
}
