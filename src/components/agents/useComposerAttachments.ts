/**
 * Files staged in the composer before they are sent, and the three ways they
 * arrive: pasted, dropped on the chat, or picked with the paperclip.
 *
 * A picked or dropped file is sent by path and copied by the backend; a
 * pasted image only exists in memory, so it is sent as bytes.
 *
 * @module components/agents/useComposerAttachments
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type RefObject,
} from 'react';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import {
  formatBytes,
  inspectFiles,
  MAX_VIDEO_FRAMES,
  isImageMime,
  localFileUrl,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  type OutgoingAttachment,
} from '../../lib/agents';
import {
  asCommandError,
  expectedMessage,
  formatCommandError,
  isExpectedCommandError,
} from '../../lib/errors';
import { dropPointToLogical, isPointInRect, type DropPoint } from '../../lib/dropTarget';
import { isWindows } from '../../lib/setup';
import {
  isVideo,
  takeFrames,
  VIDEO_FRAMES,
  videoRefusal,
  videoWords,
} from '../../lib/videoAttachment';
import type { VideoDraft, VideoStage } from './AgentVideoChip';

export interface DraftAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** On disk: picked, or dropped from Finder. */
  path?: string;
  /** In memory: pasted, or dropped in a browser. */
  file?: File;
  /** For images: what the chip shows. */
  previewUrl?: string;
  /** For a video: its length, frames and where it's at (#101). */
  video?: VideoDraft;
}

/** Whether a staged video keeps Send waiting: until its frames are in, and while it can't go. */
export function videoHoldsSend(items: readonly DraftAttachment[]): boolean {
  return items.some((item) => item.video && item.video.stage.kind !== 'ready');
}

let nextId = 0;
const draftId = () => `draft-${++nextId}`;

// Refusals the composer means to show: never filed as bugs.
const tooBig = (name: string, size: number) =>
  expectedMessage(
    `${name} is ${formatBytes(size)}. Files can be up to ${formatBytes(MAX_ATTACHMENT_BYTES)}.`
  );
const tooMany = expectedMessage(`You can attach up to ${MAX_ATTACHMENTS} files at a time.`);

/** A picked video, staged: over the size limit it stops there; else its frames are next. */
function videoDraft(
  base: Omit<DraftAttachment, 'video'>,
  url: string
): DraftAttachment & { video: VideoDraft } {
  const stage: VideoStage = videoRefusal({ size: base.size })
    ? { kind: 'failed', why: 'tooBig' }
    : { kind: 'frames', done: 0, of: VIDEO_FRAMES };
  return { ...base, video: { url, stage } };
}

/** A pasted screenshot arrives as "image.png"; give it a name worth keeping. */
function pastedName(file: File): string {
  if (file.name && file.name !== 'image.png') return file.name;
  const stamp = new Date().toISOString().slice(0, 19).replace('T', ' at ').replace(/:/g, '.');
  return `Pasted image ${stamp}.${file.type.split('/')[1] || 'png'}`;
}

function toBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',', 2)[1] ?? '');
    reader.onerror = () =>
      reject(
        reader.error ?? new Error(`Couldn't read ${file instanceof File ? file.name : 'a frame'}.`)
      );
    reader.readAsDataURL(file);
  });
}

/**
 * `onError(message, expected)`: `expected` is true for a refusal the app meant
 * to make (a folder, too many, too big), which is not a malfunction.
 */
export function useComposerAttachments(onError: (message: string, expected?: boolean) => void) {
  const [items, setItems] = useState<DraftAttachment[]>([]);
  const itemsRef = useRef(items);
  useLayoutEffect(() => {
    itemsRef.current = items;
  }, [items]);
  const objectUrls = useRef<string[]>([]);

  useEffect(
    () => () => {
      objectUrls.current.forEach((url) => URL.revokeObjectURL(url));
    },
    []
  );

  /** Move one staged video on: its stage, and what it has learned. */
  const updateVideo = useCallback((id: string, change: Partial<VideoDraft>) => {
    setItems((current) =>
      current.map((item) =>
        item.id === id && item.video ? { ...item, video: { ...item.video, ...change } } : item
      )
    );
  }, []);

  // Taking frames for each video, so a removed one stops.
  const reading = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const running = reading.current;
    return () => running.forEach((stop) => stop.abort());
  }, []);

  /** Take a staged video's frames, then say whether it can go. */
  const readVideo = useCallback(
    async (item: DraftAttachment & { video: VideoDraft }) => {
      const stop = new AbortController();
      reading.current.set(item.id, stop);
      try {
        const read = await takeFrames(item.video.url, {
          signal: stop.signal,
          onProgress: (done, of) => updateVideo(item.id, { stage: { kind: 'frames', done, of } }),
        });
        const poster = read.frames[0] ? URL.createObjectURL(read.frames[0]) : undefined;
        if (poster) objectUrls.current.push(poster);
        const refused = videoRefusal({ size: item.size, duration: read.duration });
        const stage: VideoStage = refused ? { kind: 'failed', why: 'tooBig' } : { kind: 'ready' };
        updateVideo(item.id, {
          duration: read.duration,
          posterUrl: poster,
          frames: read.frames,
          stage,
        });
      } catch {
        if (stop.signal.aborted) return;
        updateVideo(item.id, {
          stage: { kind: 'failed', why: 'cantRead' },
        });
      } finally {
        reading.current.delete(item.id);
      }
    },
    [updateVideo]
  );

  /** Adds what fits under the count limit and says what didn't. */
  const add = useCallback(
    (incoming: DraftAttachment[]) => {
      if (incoming.length === 0) return;
      const room = MAX_ATTACHMENTS - itemsRef.current.length;
      if (incoming.length > room) onError(tooMany, true);
      let accepted = incoming.slice(0, Math.max(room, 0));
      // One video per message: a second waits until the first has gone.
      let videos = itemsRef.current.filter((item) => item.video).length;
      accepted = accepted.filter((item) => {
        if (!item.video) return true;
        if (videos++ === 0) return true;
        onError(videoWords.oneVideo, true);
        return false;
      });
      if (accepted.length) setItems((current) => [...current, ...accepted]);
      for (const item of accepted)
        if (item.video?.stage.kind === 'frames') void readVideo({ ...item, video: item.video });
    },
    [onError, readVideo]
  );

  const addFiles = useCallback(
    (files: File[]) => {
      const fitting = files.filter((file) => {
        if (isVideo({ mime: file.type, name: file.name })) return true;
        if (file.size <= MAX_ATTACHMENT_BYTES) return true;
        onError(tooBig(file.name || 'That file', file.size), true);
        return false;
      });
      add(
        fitting.map((file) => {
          const mime = file.type || 'application/octet-stream';
          const name = mime.startsWith('image/') ? pastedName(file) : file.name || 'file';
          if (isVideo({ mime, name: file.name })) {
            const url = URL.createObjectURL(file);
            objectUrls.current.push(url);
            return videoDraft(
              { id: draftId(), name: file.name || 'video', mime, size: file.size, file },
              url
            );
          }
          let previewUrl: string | undefined;
          if (isImageMime(mime)) {
            previewUrl = URL.createObjectURL(file);
            objectUrls.current.push(previewUrl);
          }
          return { id: draftId(), name, mime, size: file.size, file, previewUrl };
        })
      );
    },
    [add, onError]
  );

  const addPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      if (itemsRef.current.length + paths.length > MAX_ATTACHMENTS) {
        onError(tooMany, true);
        paths = paths.slice(0, Math.max(MAX_ATTACHMENTS - itemsRef.current.length, 0));
      }
      try {
        const infos = await inspectFiles(paths);
        add(
          infos.map((info) =>
            info.kind === 'video' || isVideo(info)
              ? videoDraft({ id: draftId(), ...info }, localFileUrl(info.path))
              : {
                  id: draftId(),
                  ...info,
                  previewUrl: isImageMime(info.mime) ? localFileUrl(info.path) : undefined,
                }
          )
        );
      } catch (error) {
        onError(formatCommandError(asCommandError(error)), isExpectedCommandError(error));
      }
    },
    [add, onError]
  );

  /** True when something was picked (a cancelled dialog is false). */
  const pick = useCallback(
    async ({ title = 'Attach files' }: { title?: string } = {}) => {
      const picked = await open({ multiple: true, title });
      if (!picked || (Array.isArray(picked) && picked.length === 0)) return false;
      await addPaths(Array.isArray(picked) ? picked : [picked]);
      return true;
    },
    [addPaths]
  );

  const remove = useCallback((id: string) => {
    reading.current.get(id)?.abort();
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  /** Clipboard images and files become attachments; plain text pastes as usual. */
  const onPaste = useCallback(
    (event: React.ClipboardEvent) => {
      const files = Array.from(event.clipboardData.files);
      if (files.length === 0) return;
      event.preventDefault();
      addFiles(files);
    },
    [addFiles]
  );

  /** Try again after the Mac had no room: the video can go once more. */
  const retryVideo = useCallback(
    (id: string) => updateVideo(id, { stage: { kind: 'ready' } }),
    [updateVideo]
  );

  return { items, setItems, addFiles, addPaths, pick, remove, onPaste, retryVideo };
}

/** What `agents_send` takes for the staged files. */
export async function toOutgoing(items: DraftAttachment[]): Promise<OutgoingAttachment[]> {
  const sent = await Promise.all(
    items.map(async (item): Promise<OutgoingAttachment[]> => {
      const file: OutgoingAttachment = item.path
        ? { name: item.name, path: item.path }
        : { name: item.name, data: await toBase64(item.file as File) };
      if (!item.video) return [file];
      // A video, its length in ms as read here (the Mac's own reading wins
      // where it has one), then its frames in time order (#101).
      const { duration, frames = [] } = item.video;
      const video: OutgoingAttachment = {
        ...file,
        role: 'video',
        ...(duration !== undefined ? { durationMs: Math.round(duration * 1000) } : {}),
      };
      const stills = await Promise.all(
        frames.slice(0, MAX_VIDEO_FRAMES).map(
          async (frame, i): Promise<OutgoingAttachment> => ({
            name: `frame-${String(i + 1).padStart(2, '0')}.jpg`,
            data: await toBase64(frame),
            role: 'frame',
          })
        )
      );
      return [video, ...stills];
    })
  );
  return sent.flat();
}

/** A staged video the Mac had no room for, after a send it refused. */
export function markMacFull(items: DraftAttachment[]): DraftAttachment[] {
  return items.map((item) =>
    item.video
      ? { ...item, video: { ...item.video, stage: { kind: 'failed', why: 'macFull' } } }
      : item
  );
}

const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

/**
 * Whether files are being dragged over `target`, and the drop.
 *
 * In the app, Tauri owns file drags: the webview never sees them, and the
 * window-global `tauri://drag-*` events carry paths and a position, so the
 * drop is routed by hit-testing (see lib/dropTarget). In a plain browser (the
 * UI harness) the DOM's own drag events carry the files instead; the returned
 * handlers cover that case and are inert in the app.
 */
export function useFileDrop(
  target: RefObject<HTMLElement | null>,
  enabled: boolean,
  onPaths: (paths: string[]) => void,
  onFiles: (files: File[]) => void
) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const handlers = useRef({ onPaths, enabled });
  useLayoutEffect(() => {
    handlers.current = { onPaths, enabled };
  }, [onPaths, enabled]);

  useEffect(() => {
    const inside = (position: DropPoint) => {
      const el = target.current;
      if (!el || !handlers.current.enabled) return false;
      const point = dropPointToLogical(position, isWindows(), window.devicePixelRatio);
      return isPointInRect(point, el.getBoundingClientRect());
    };
    type Payload = { paths?: string[]; position: DropPoint };
    const subscriptions = [
      listen<Payload>('tauri://drag-enter', (e) => setOver(inside(e.payload.position))),
      listen<Payload>('tauri://drag-over', (e) => setOver(inside(e.payload.position))),
      listen('tauri://drag-leave', () => setOver(false)),
      listen<Payload>('tauri://drag-drop', (e) => {
        setOver(false);
        if (inside(e.payload.position) && e.payload.paths?.length) {
          handlers.current.onPaths(e.payload.paths);
        }
      }),
    ];
    return () => {
      subscriptions.forEach((p) => void p.then((unlisten) => unlisten()).catch(() => {}));
    };
  }, [target]);

  const dom = {
    onDragEnter: (e: DragEvent) => {
      if (!enabled || !hasFiles(e)) return;
      e.preventDefault();
      depth.current += 1;
      setOver(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!enabled || !hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (e: DragEvent) => {
      if (!enabled || !hasFiles(e)) return;
      depth.current = Math.max(depth.current - 1, 0);
      if (depth.current === 0) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (!enabled || !hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setOver(false);
      onFiles(Array.from(e.dataTransfer.files));
    },
  };

  return { over, dom };
}
