/**
 * Web QA stand-in for expo-video-thumbnails (see metro.config.js): a real
 * JPEG per time, drawn on a canvas (a sky, a sun that moves with the time,
 * a field), so frames upload as images and the sent poster draws.
 * `globalThis.__qaVideo = { frameMs }` slows each frame (the "Taking frames"
 * shot); a source whose address has `cant-read` in it can't be read.
 */

type Options = { time?: number; quality?: number };
const qa = () => (globalThis as unknown as { __qaVideo?: { frameMs?: number } }).__qaVideo ?? {};

export async function getThumbnailAsync(uri: string, opts: Options = {}) {
  await new Promise((r) => setTimeout(r, qa().frameMs ?? 40));
  if (uri.includes('cant-read')) throw new Error('Could not generate thumbnail');
  const w = 640;
  const h = 400;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d')!;
  const sky = g.createLinearGradient(0, 0, 0, h * 0.6);
  sky.addColorStop(0, '#7aa7c9'); // css-ok: QA picture
  sky.addColorStop(1, '#3d5f7a'); // css-ok: QA picture
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h * 0.6);
  g.fillStyle = '#1f2e24'; // css-ok: QA picture
  g.fillRect(0, h * 0.6, w, h * 0.4);
  const t = Math.min(1, (opts.time ?? 0) / 42_000);
  g.fillStyle = '#f1c56b'; // css-ok: QA picture
  g.beginPath();
  g.arc(w * (0.55 + 0.25 * t), h * (0.28 + 0.2 * t), 38, 0, Math.PI * 2);
  g.fill();
  return { uri: canvas.toDataURL('image/jpeg', opts.quality ?? 0.8), width: w, height: h };
}
