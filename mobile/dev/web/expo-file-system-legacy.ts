/* eslint-disable @typescript-eslint/require-await -- stand-ins keep the native modules' async signatures */
/**
 * Web QA stand-in for expo-file-system/legacy (see metro.config.js): files
 * are `localStorage` entries keyed by path, so the offline cache and drafts
 * survive a reload. Directories are implied by their files.
 */
import { local } from './storage';

const P = 'fs:';
export const cacheDirectory = 'file:///cache/';
export const documentDirectory = 'file:///documents/';
export enum FileSystemUploadType {
  BINARY_CONTENT = 0,
  MULTIPART = 1,
}

const under = (dir: string) => {
  const d = dir.endsWith('/') ? dir : `${dir}/`;
  return local.keys().filter((k) => k.startsWith(P + d));
};

export async function getInfoAsync(path: string) {
  const file = local.get(P + path);
  if (file !== null) return { exists: true, isDirectory: false, uri: path, size: file.length };
  return under(path).length
    ? { exists: true, isDirectory: true, uri: path }
    : { exists: false, isDirectory: false, uri: path };
}

export async function readAsStringAsync(path: string) {
  const v = local.get(P + path);
  if (v === null) throw new Error(`No file at ${path}`);
  return v;
}

export async function writeAsStringAsync(path: string, value: string) {
  local.set(P + path, value);
}

export async function deleteAsync(path: string, _opts?: { idempotent?: boolean }) {
  local.remove(P + path);
  for (const k of under(path)) local.remove(k);
}

export async function makeDirectoryAsync(_path: string, _opts?: { intermediates?: boolean }) {}

export async function readDirectoryAsync(dir: string) {
  const d = dir.endsWith('/') ? dir : `${dir}/`;
  const names = new Set(under(dir).map((k) => k.slice(P.length + d.length).split('/')[0]));
  return [...names];
}

export async function copyAsync({ from, to }: { from: string; to: string }) {
  const v = local.get(P + from);
  if (v !== null) local.set(P + to, v);
}

export async function moveAsync({ from, to }: { from: string; to: string }) {
  await copyAsync({ from, to });
  local.remove(P + from);
}

export async function downloadAsync(
  url: string,
  dest: string,
  opts?: { headers?: Record<string, string> }
) {
  const res = await fetch(url, { headers: opts?.headers });
  // A picture must be drawable: the bytes as an object URL (only a marker is stored).
  if (res.status === 200 && (res.headers.get('content-type') ?? '').startsWith('image/')) {
    const shown = URL.createObjectURL(await res.blob());
    local.set(P + dest, 'downloaded');
    return { status: res.status, uri: shown, headers: {} };
  }
  return { status: res.status, uri: dest, headers: {} };
}

/** A download that says how far it has got (the file chip's "4.2 MB of 20 MB"). */
export function createDownloadResumable(
  url: string,
  dest: string,
  opts?: { headers?: Record<string, string> },
  onProgress?: (p: { totalBytesWritten: number; totalBytesExpectedToWrite: number }) => void
) {
  return {
    async downloadAsync() {
      const res = await fetch(url, { headers: opts?.headers });
      const total = Number(res.headers.get('content-length') ?? -1);
      const reader = res.body?.getReader();
      let written = 0;
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        written += value.length;
        onProgress?.({ totalBytesWritten: written, totalBytesExpectedToWrite: total });
      }
      // Only a marker is kept: localStorage can't hold a video.
      if (res.status === 200) local.set(P + dest, `downloaded ${written} bytes`);
      return { status: res.status, uri: dest, headers: {} };
    },
  };
}

/**
 * An upload: a picture drawn here (a data: address) goes up as its bytes,
 * anything else as nothing. `globalThis.__qaUpload = { size, ms, stopAt }`
 * plays it out for the shots: progress over `ms` up to `size` bytes, held
 * there when `stopAt` (0 to 1) is "hold", or broken off at that fraction.
 * Cancel ends it with no answer, as the native task does.
 */
export function createUploadTask(
  url: string,
  file: string,
  opts?: { httpMethod?: string; headers?: Record<string, string> },
  callback?: (p: { totalBytesSent: number; totalBytesExpectedToSend: number }) => void
) {
  let cancelled = false;
  let stopCancel = () => {};
  return {
    uploadAsync: async () => {
      const qa = (
        globalThis as unknown as {
          __qaUpload?: { size: number; ms: number; stopAt?: number | 'hold' };
        }
      ).__qaUpload;
      const name = decodeURIComponent(opts?.headers?.['X-Name'] ?? '');
      const played = qa && /\.(mov|mp4|m4v|webm)$/i.test(name);
      if (played) {
        const steps = 20;
        for (let i = 1; i <= steps; i++) {
          const at = i / steps;
          if (typeof qa.stopAt === 'number' && at > qa.stopAt)
            throw new Error('Network request failed');
          await new Promise<void>((r) => {
            const t = setTimeout(r, qa.ms / steps);
            stopCancel = () => {
              clearTimeout(t);
              r();
            };
          });
          if (cancelled) return null;
          callback?.({
            totalBytesSent: Math.round(qa.size * at),
            totalBytesExpectedToSend: qa.size,
          });
          if (qa.stopAt === 'hold' && at >= 0.6) {
            await new Promise<void>((r) => (stopCancel = r));
            return null;
          }
        }
      }
      const body = file.startsWith('data:') ? await (await fetch(file)).blob() : '';
      // The size it played, for the mock to keep (a browser won't set Content-Length).
      const headers = played ? { ...opts?.headers, 'X-QA-Size': String(qa.size) } : opts?.headers;
      const res = await fetch(url, { method: opts?.httpMethod ?? 'PUT', headers, body });
      return { status: res.status, body: await res.text(), headers: {} };
    },
    cancelAsync: async () => {
      cancelled = true;
      stopCancel();
    },
  };
}
