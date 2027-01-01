/**
 * When iOS said memory was low: the time, the chat open and how many pictures
 * were drawn or on their way. Never a word of any message. Kept on this phone
 * (`low-memory.json`), since what often follows is iOS ending the app, and sent
 * to the Mac's log in the link's trail with the next hello.
 */

import { useEffect } from 'react';
import { readJson, writeJson } from './persist';
import { relayImagesComing } from './relayImages';

export const LOW_MEMORY_LOG = 'low-memory.json';
export const LOW_MEMORY_MAX = 10;
/** The trail holds little: the newest few of the last day. */
export const LOW_MEMORY_SENT = 5;
const DAY_MS = 86_400_000;

export interface LowMemoryNote {
  at: number;
  what: string;
}

let drawn = 0;
/** Beside each picture that is drawn: counts the ones on screen or kept mounted. */
export function PictureCount() {
  useEffect(() => {
    drawn++;
    return () => void drawn--;
  }, []);
  return null;
}
export const picturesDrawn = () => drawn;

let saving: Promise<unknown> = Promise.resolve();

/** Note a warning, and save it. The chat is its agent's id, cut short. */
export function noteLowMemory(openChat: string | null, now = Date.now()): LowMemoryNote {
  const note = {
    at: now,
    what: `low memory: chat ${openChat ? openChat.slice(0, 8) : 'none'}, ${drawn} pictures drawn, ${relayImagesComing()} coming`,
  };
  saving = saving
    .then(async () => {
      const kept = (await readJson<LowMemoryNote[]>(LOW_MEMORY_LOG)) ?? [];
      await writeJson(LOW_MEMORY_LOG, [...kept, note].slice(-LOW_MEMORY_MAX));
    })
    .catch(() => {});
  return note;
}

/** The last day's warnings from before this run, for the trail. */
export async function recentLowMemory(startedAt: number): Promise<LowMemoryNote[]> {
  const kept = (await readJson<LowMemoryNote[]>(LOW_MEMORY_LOG).catch(() => null)) ?? [];
  return kept.filter((n) => n.at < startedAt && n.at > startedAt - DAY_MS).slice(-LOW_MEMORY_SENT);
}
