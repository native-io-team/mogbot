/**
 * Pictures placed among the words (issue 111): a message sent with
 * `[Image N]` in its text shows image N at that place in the bubble, and the
 * row above the words keeps only the files not placed. The desk's rule
 * (src/lib/inlineImages.ts), drawn on the phone: image N is the message's Nth
 * image attachment, a video's frames never counted, the same test as the
 * Mac's `attachments::image_labels`, so nothing new is stored or sent.
 */

const MARKER = /\[Image (\d+)\]/g;

/** The Mac's `is_shown_image`: what it numbers as an image. */
export const isNumberedImage = (mime: string) => /^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(mime);

type Placeable = { mime: string; role?: 'video' | 'frame' | null };

const placeable = (f: Placeable) => !f.role && isNumberedImage(f.mime);

/** The images among `files`, in order: image N is `imagesIn(files)[N - 1]`. */
export function imagesIn<T extends Placeable>(files: readonly T[]): T[] {
  return files.filter(placeable);
}

export type Segment = { kind: 'text'; text: string } | { kind: 'image'; n: number };

/**
 * Words and images in the order they were written, for a message with
 * `count` images. Each image sits on a line of its own, so the spaces and
 * line breaks either side of it are dropped. A marker past `count` (or one
 * repeated) is left as words.
 */
export function splitAtImages(text: string, count: number): Segment[] {
  const segments: Segment[] = [];
  const placed = new Set<number>();
  const words = (part: string) =>
    segments[segments.length - 1]?.kind === 'image' ? part.trimStart() : part;
  let at = 0;
  for (const match of text.matchAll(MARKER)) {
    const n = Number(match[1]);
    const start = match.index ?? 0;
    if (n < 1 || n > count || placed.has(n)) continue;
    const before = words(text.slice(at, start)).trimEnd();
    if (before) segments.push({ kind: 'text', text: before });
    segments.push({ kind: 'image', n });
    placed.add(n);
    at = start + match[0].length;
  }
  const rest = words(text.slice(at));
  if (rest.trim()) segments.push({ kind: 'text', text: rest });
  return segments;
}

/** The numbers of the images `text` places among its words. */
export function placedImages(text: string, count: number): Set<number> {
  const placed = new Set<number>();
  for (const s of splitAtImages(text, count)) if (s.kind === 'image') placed.add(s.n);
  return placed;
}

/** `files` less the images `placed` among the words: what the row above still shows. */
export function notPlaced<T extends Placeable>(files: readonly T[], placed: Set<number>): T[] {
  if (placed.size === 0) return [...files];
  let n = 0;
  return files.filter((f) => !(placeable(f) && placed.has(++n)));
}

/**
 * A sent message's pictures where its words put them: the segments to draw
 * in the bubble (null when nothing is placed, so the bubble stays as it was),
 * each placed image's file, and the files left for the row above.
 */
export function inlineImages<T extends Placeable>(text: string, files: readonly T[]) {
  const images = imagesIn(files);
  const placed = placedImages(text, images.length);
  return {
    segments: placed.size ? splitAtImages(text, images.length) : null,
    image: (n: number) => images[n - 1],
    rest: notPlaced(files, placed),
  };
}
