/**
 * HTTP over the relay (docs/relay.md, "HTTP over the channel"): what the
 * Tailscale route does in plain HTTP (identity, pairing, blobs, attachments)
 * as `http` / `httpRes` / `httpBody` frames inside the end to end channel.
 *
 * One short-lived `RelaySocket` per request: nothing to multiplex, nothing
 * held open, and a request can never wait on another's bytes. The channel's
 * handshake proves the Mac before the request goes, so even the unauthenticated
 * routes (`/v1/identity`, `/v1/pair`) only ever reach the pinned Mac.
 */

import {
  RELAY_HTTP_CHUNK,
  toBase64Url,
  type RelayHttpAck,
  type RelayHttpBody,
  type RelayHttpRequest,
  type RelayHttpResponse,
} from '@shipstudio/companion-protocol';
import { fromBase64Url } from './identity';
import { pumpFrames } from './relayPump';
import { RelaySocket, type RelaySocketOptions } from './relaySocket';
import { pairedComputer } from './computer';

/** The relay socket closed before the answer was whole; `code` says why (`RELAY_CLOSE_MAC_OFFLINE`…). */
export class RelayClosed extends Error {
  constructor(readonly code: number) {
    super(`relay closed ${code}`);
  }
}

export type RelayHttpDeps = RelaySocketOptions;

/**
 * A body read a piece at a time as its frames are made (a file on disk),
 * never whole: a 200 MB video read in first was 200 MB of bytes plus
 * ~270 MB of base64 in the JS heap (issue 101).
 */
export interface BodySource {
  readonly size: number;
  /** Bytes `from` up to `to`; `to` is never past `size`. */
  slice(from: number, to: number): Uint8Array;
}

export interface RelayHttpInit {
  method: string;
  /** `/v1/…`, with any query. */
  path: string;
  headers?: Record<string, string>;
  body?: Uint8Array | string | BodySource;
  signal?: AbortSignal;
  /** Give up when nothing arrives for this long (none by default: pairing waits on the desk). */
  idleMs?: number;
  /** The fraction of the body handed to the socket, 0 to 1. */
  onProgress?: (fraction: number) => void;
  /**
   * A 200's body, piece by piece as it arrives, instead of collected: a
   * download goes straight to disk and never sits whole in memory (a 20 MB
   * video froze the JS thread, 20 Nov). Pieces are handed over one at a
   * time, in order; the answer resolves once the last is taken, with an
   * empty `body`. A piece it rejects ends the request with that error.
   */
  onBody?: (piece: Uint8Array) => Promise<void>;
  /** Bytes of the answer's body so far, and its length when the Mac said. */
  onReceived?: (received: number, total: number | null) => void;
}

export interface RelayHttpAnswer {
  status: number;
  /** As the Mac sent them; read with `header`. */
  headers: Record<string, string>;
  body: Uint8Array;
}

/** A header by name, whatever its case. */
export const header = (headers: Record<string, string>, name: string) =>
  Object.entries(headers).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];

const enc = new TextEncoder();
const dec = new TextDecoder();

function join(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export { UPLOAD_PACE, UPLOAD_WINDOW, pumpFrames } from './relayPump';

/** How many frames a request makes: the head with the first piece, then one per piece. */
export function frameCount(init: Pick<RelayHttpInit, 'body'>): number {
  return Math.max(1, Math.ceil((sourceOf(init.body)?.size ?? 0) / RELAY_HTTP_CHUNK));
}

/** Any body as pieces to read. */
function sourceOf(body: RelayHttpInit['body']): BodySource | undefined {
  if (body == null) return undefined;
  if (typeof body === 'string' || body instanceof Uint8Array) {
    const bytes = typeof body === 'string' ? enc.encode(body) : body;
    return { size: bytes.length, slice: (from, to) => bytes.subarray(from, to) };
  }
  return body;
}

/**
 * The request's frames, made one at a time as they are taken: the head with
 * the first piece of body, then the rest. Never all at once: a 200 MB file
 * made up front was ~280 MB of base64 strings in memory.
 */
export function* requestFrameIter(
  id: number,
  init: RelayHttpInit
): Generator<RelayHttpRequest | RelayHttpBody> {
  const body = sourceOf(init.body);
  const head: RelayHttpRequest = {
    t: 'http',
    id,
    method: init.method,
    path: init.path,
    headers: init.headers ?? {},
  };
  if (!body || !body.size) {
    yield head;
    return;
  }
  const count = Math.ceil(body.size / RELAY_HTTP_CHUNK);
  head.body = toBase64Url(body.slice(0, Math.min(RELAY_HTTP_CHUNK, body.size)));
  if (count > 1) head.more = true;
  yield head;
  for (let i = 1; i < count; i++) {
    const at = i * RELAY_HTTP_CHUNK;
    yield {
      t: 'httpBody',
      id,
      body: toBase64Url(body.slice(at, Math.min(at + RELAY_HTTP_CHUNK, body.size))),
      more: i < count - 1,
    };
  }
}

/** All of a request's frames at once: for small requests and tests. */
export function requestFrames(
  id: number,
  init: RelayHttpInit
): (RelayHttpRequest | RelayHttpBody)[] {
  return [...requestFrameIter(id, init)];
}

/** One request to the pinned Mac at the relay `url`, on a socket of its own. */
export function relayRequest(
  url: string,
  deps: RelayHttpDeps,
  init: RelayHttpInit
): Promise<RelayHttpAnswer> {
  const comp = pairedComputer();
  return new Promise((resolve, reject) => {
    const id = 1;
    const socket = new RelaySocket(url, deps);
    let status = 0;
    let headers: Record<string, string> = {};
    const parts: Uint8Array[] = [];
    // Streamed pieces are written one after another; this is the last write.
    let writing: Promise<void> = Promise.resolve();
    let streaming = false;
    let received = 0;
    let total: number | null = null;
    let settled = false;
    let idle: ReturnType<typeof setTimeout> | null = null;
    let pump: ReturnType<typeof pumpFrames> | null = null;

    const end = (error?: unknown, answer?: RelayHttpAnswer) => {
      if (settled) return;
      settled = true;
      pump?.stop();
      if (idle) clearTimeout(idle);
      init.signal?.removeEventListener('abort', onAbort);
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      socket.close();
      if (answer) resolve(answer);
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- passes on whatever the socket reported, unchanged
      else reject(error);
    };
    const touch = () => {
      if (!init.idleMs) return;
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => end(new Error(`${comp.theCap} stopped answering.`)), init.idleMs);
    };
    const onAbort = () => end(new DOMExceptionLike('Aborted', 'AbortError'));
    if (init.signal?.aborted) return onAbort();
    init.signal?.addEventListener('abort', onAbort);
    touch();

    socket.onopen = () => {
      touch();
      pump = pumpFrames(requestFrameIter(id, init), frameCount(init), {
        send: (text) => socket.send(text),
        setTimer: deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
        clearTimer: deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)),
        now: () => Date.now(),
        onProgress: init.onProgress,
      });
      pump.start();
    };
    socket.onmessage = (ev) => {
      touch();
      let frame: RelayHttpResponse | RelayHttpBody | RelayHttpAck;
      try {
        frame = JSON.parse(String(ev.data)) as RelayHttpResponse | RelayHttpBody | RelayHttpAck;
      } catch {
        return;
      }
      if (!frame || frame.id !== id) return;
      // The Mac has taken more of the body: room for more of it.
      if (frame.t === 'httpAck') return void pump?.acked(frame.n);
      if (frame.t === 'httpRes') {
        status = typeof frame.status === 'number' ? frame.status : 0;
        headers = frame.headers && typeof frame.headers === 'object' ? frame.headers : {};
        streaming = status === 200 && !!init.onBody;
        const length = Number(header(headers, 'content-length'));
        total = Number.isFinite(length) && length >= 0 ? length : null;
      } else if (frame.t !== 'httpBody' || !status) {
        return;
      }
      if (typeof frame.body === 'string' && frame.body) {
        const bytes = fromBase64Url(frame.body);
        if (!bytes) return end(new Error(`${comp.theCap}’s answer couldn’t be read.`));
        received += bytes.length;
        init.onReceived?.(received, total);
        if (streaming) {
          const sink = init.onBody!;
          writing = writing.then(() => sink(bytes));
          writing.catch((e: unknown) => end(e));
        } else parts.push(bytes);
      }
      if (!frame.more) {
        if (streaming) {
          writing.then(
            () => end(undefined, { status, headers, body: new Uint8Array(0) }),
            (e: unknown) => end(e)
          );
          return;
        }
        end(undefined, { status, headers, body: join(parts.length ? parts : [new Uint8Array(0)]) });
      }
    };
    socket.onclose = (ev) => end(new RelayClosed((ev as { code?: number })?.code ?? 1006));
  });
}

/** A relayed download asks for this much at a time: all the phone ever holds of it. */
export const RELAY_DOWNLOAD_RANGE = 1024 * 1024;

export interface RelayDownloadInit {
  path: string;
  headers?: Record<string, string>;
  /** Give up when nothing arrives for this long. */
  idleMs?: number;
  signal?: AbortSignal;
  /** Each piece of the file, in order; the next range waits until it's taken. */
  onBody: (piece: Uint8Array) => Promise<void>;
  onReceived?: (received: number, total: number | null) => void;
}

/** "bytes 0-1048575/20971520" → 20971520. */
const totalOf = (contentRange: string | undefined) => {
  const m = /\/(\d+)\s*$/.exec(contentRange ?? '');
  return m ? Number(m[1]) : null;
};

/**
 * A file from the pinned Mac, on one socket, as a run of `Range` requests of
 * {@link RELAY_DOWNLOAD_RANGE}: each range's pieces are handed to `onBody`
 * and the next is asked for only once they are taken, so the phone never
 * holds more than one range, however big the file (a socket can't be
 * paused; asked whole, a 20 MB video sat in memory while it was written).
 * Each answer stays well under what a Mac keeps unacked, so it works with
 * Macs from before 1.1.1 too. Resolves the first answer's status: 200 or
 * 206 when it all came, else the Mac's (nothing was handed over).
 */
export function relayDownload(
  url: string,
  deps: RelayHttpDeps,
  init: RelayDownloadInit
): Promise<{ status: number }> {
  const comp = pairedComputer();
  return new Promise((resolve, reject) => {
    const socket = new RelaySocket(url, deps);
    let id = 0;
    let from = 0;
    let total: number | null = null;
    let status = 0;
    let writing: Promise<void> = Promise.resolve();
    let settled = false;
    let idle: ReturnType<typeof setTimeout> | null = null;

    const end = (error?: unknown, answer?: { status: number }) => {
      if (settled) return;
      settled = true;
      if (idle) clearTimeout(idle);
      init.signal?.removeEventListener('abort', onAbort);
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      socket.close();
      if (answer) resolve(answer);
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- passes on whatever the socket reported, unchanged
      else reject(error);
    };
    const touch = () => {
      if (!init.idleMs) return;
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => end(new Error(`${comp.theCap} stopped answering.`)), init.idleMs);
    };
    const onAbort = () => end(new DOMExceptionLike('Aborted', 'AbortError'));
    if (init.signal?.aborted) return onAbort();
    init.signal?.addEventListener('abort', onAbort);

    const ask = () => {
      id += 1;
      status = 0;
      touch();
      const last = from + RELAY_DOWNLOAD_RANGE - 1;
      socket.send(
        JSON.stringify({
          t: 'http',
          id,
          method: 'GET',
          path: init.path,
          headers: { ...init.headers, range: `bytes=${from}-${last}` },
        } satisfies RelayHttpRequest)
      );
    };
    socket.onopen = ask;
    socket.onmessage = (ev) => {
      touch();
      let frame: RelayHttpResponse | RelayHttpBody;
      try {
        frame = JSON.parse(String(ev.data)) as RelayHttpResponse | RelayHttpBody;
      } catch {
        return;
      }
      if (!frame || frame.id !== id) return;
      if (frame.t === 'httpRes') {
        status = typeof frame.status === 'number' ? frame.status : 0;
        const h = frame.headers && typeof frame.headers === 'object' ? frame.headers : {};
        if (status === 206) total = totalOf(header(h, 'content-range'));
        else if (status === 200) {
          // The whole file (a Mac that ignores ranges, or one this small).
          const n = Number(header(h, 'content-length'));
          total = Number.isFinite(n) && n >= 0 ? n : null;
        } else return end(undefined, { status });
      } else if (frame.t !== 'httpBody' || !status) {
        return;
      }
      if (typeof frame.body === 'string' && frame.body) {
        const bytes = fromBase64Url(frame.body);
        if (!bytes) return end(new Error(`${comp.theCap}’s answer couldn’t be read.`));
        from += bytes.length;
        init.onReceived?.(from, total);
        writing = writing.then(() => init.onBody(bytes));
        writing.catch((e: unknown) => end(e));
      }
      if (frame.more) return;
      const done = status === 200 || total === null || from >= total;
      writing.then(
        () => (done ? end(undefined, { status }) : ask()),
        (e: unknown) => end(e)
      );
    };
    socket.onclose = (ev) => end(new RelayClosed((ev as { code?: number })?.code ?? 1006));
  });
}

/** Relayed requests a phone keeps open at once, beside its chat socket. */
export const RELAY_HTTP_AT_ONCE = 3;
/** Tries for a request the relay turned away as one socket too many (4429). */
const RELAY_BUSY_TRIES = 4;
const RELAY_BUSY_WAIT_MS = 700;

let running = 0;
const queue: (() => void)[] = [];
const slot = () =>
  new Promise<void>((go) => {
    if (running < RELAY_HTTP_AT_ONCE) {
      running++;
      go();
    } else queue.push(go);
  });
const free = () => {
  const next = queue.shift();
  if (next) next();
  else running--;
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * `relayRequest`, at most {@link RELAY_HTTP_AT_ONCE} at a time: each is a
 * socket of its own and the relay caps how many one phone holds, so a chat
 * full of pictures used to have most of them turned away (4429) and drawn as
 * empty boxes. One turned away anyway waits and goes again.
 */
export async function queuedRelayRequest(
  url: string,
  deps: RelayHttpDeps,
  init: RelayHttpInit
): Promise<RelayHttpAnswer> {
  await slot();
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        return await relayRequest(url, deps, init);
      } catch (e) {
        const busy = e instanceof RelayClosed && e.code === 4429;
        if (!busy || attempt >= RELAY_BUSY_TRIES || init.signal?.aborted) throw e;
        await pause(RELAY_BUSY_WAIT_MS * attempt);
      }
    }
  } finally {
    free();
  }
}

/** `relayDownload`, taking one of the same {@link RELAY_HTTP_AT_ONCE} slots. */
export async function queuedRelayDownload(
  url: string,
  deps: RelayHttpDeps,
  init: RelayDownloadInit
): Promise<{ status: number }> {
  await slot();
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        return await relayDownload(url, deps, init);
      } catch (e) {
        const busy = e instanceof RelayClosed && e.code === 4429;
        if (!busy || attempt >= RELAY_BUSY_TRIES || init.signal?.aborted) throw e;
        await pause(RELAY_BUSY_WAIT_MS * attempt);
      }
    }
  } finally {
    free();
  }
}

/** Hermes has no DOMException; an abort still reads as one by its name. */
class DOMExceptionLike extends Error {
  constructor(
    message: string,
    override readonly name: string
  ) {
    super(message);
  }
}

/**
 * Just enough of `fetch` for the pairing flow (`pairFlow.ts`): a path on the
 * pinned Mac, answered over the relay.
 */
export function relayFetch(url: string, deps: RelayHttpDeps) {
  return async (
    path: string,
    init: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }
  ) => {
    const res = await relayRequest(url, deps, { ...init, path });
    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      json: () => new Promise<unknown>((ok) => ok(JSON.parse(dec.decode(res.body)))), // a bad body rejects, as it did when this was async
      text: () => Promise.resolve(dec.decode(res.body)),
    };
  };
}
