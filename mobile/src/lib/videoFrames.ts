/**
 * A video's frames, taken on the phone (issue 101): one JPEG per time, at most
 * 1024 px on its long side (the Mac takes a frame up to 2 MB). A frame that
 * can't be read is left out; none at all means the video can't be read.
 */

import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { getThumbnailAsync } from 'expo-video-thumbnails';

const LONG_SIDE = 1024;
const QUALITY = 0.8;

export async function takeFrames(
  uri: string,
  times: number[],
  onFrame: (done: number, first?: string) => void
): Promise<string[]> {
  const out: string[] = [];
  for (const [i, time] of times.entries()) {
    try {
      const shot = await getThumbnailAsync(uri, { time, quality: QUALITY });
      const long = Math.max(shot.width, shot.height);
      if (long <= LONG_SIDE) out.push(shot.uri);
      else {
        const resize = shot.width >= shot.height ? { width: LONG_SIDE } : { height: LONG_SIDE };
        const small = await manipulateAsync(shot.uri, [{ resize }], {
          compress: QUALITY,
          format: SaveFormat.JPEG,
        });
        out.push(small.uri);
      }
    } catch {
      // The first frame is the poster: without it the video can't be read here.
      if (i === 0) return [];
    }
    onFrame(i + 1, out[0]);
  }
  return out;
}
