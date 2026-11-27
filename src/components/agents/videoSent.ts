/**
 * The video a turn was given (#101): What it did names its length and shows
 * its frames when the agent looked at them. The chat provides the latest
 * video you sent before a given moment; elsewhere there is none.
 *
 * @module components/agents/videoSent
 */

import { createContext, useContext } from 'react';
import type { Attachment } from '../../lib/agents';

export const VideoSentContext = createContext<(at: number) => Attachment | undefined>(
  () => undefined
);

export const useVideoSentBefore = () => useContext(VideoSentContext);

/** The latest video among `messages` sent at or before `at`. */
export function videoSentBefore(
  messages: readonly { ts: number; kind: string; attachments?: Attachment[] }[] | undefined,
  at: number
): Attachment | undefined {
  if (!messages) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.ts > at || m.kind !== 'user') continue;
    const video = m.attachments?.find((a) => a.role === 'video');
    if (video) return video;
  }
  return undefined;
}
