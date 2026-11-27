/**
 * Blocks on the phone (`components/blocks`): who answers a choice, a
 * comparison's "Pick this" or a form, and whether it already has been.
 *
 * An answer is the user's own message, sent as any other (`send`), so the
 * Mac's independence and approvals apply unchanged. A set the agent posted
 * while answering outside text (`fromOutside`) never sends on a tap: the
 * words go into the composer, for the user to read and send themselves.
 *
 * Only a chat that provides `BlockReplies` can answer (the agent's own chat);
 * a room or the one-at-a-time view draws the blocks without answers.
 */

import { createContext, useContext } from 'react';
import type { AgentMessage } from '@shipstudio/companion-protocol';
import { readBlocks } from '@shipstudio/companion-protocol';

export interface BlockReplies {
  /** What the user said next after this message: null while unanswered. */
  answerOf: (messageId: string) => string | null;
  /**
   * Send the words as the user (or stage them, from outside text). `card`:
   * the message the block is on, so the Mac knows which card it answers.
   */
  reply: (agentId: string, text: string, stageOnly: boolean, card?: string) => void;
}

export const BlockRepliesContext = createContext<BlockReplies | null>(null);

export const useBlockReplies = () => useContext(BlockRepliesContext);

/**
 * For each message carrying blocks, the user's next message after it, in one
 * pass from the newest end (`answerAfter`, for a whole chat). Sends still on
 * their way (`pending`, always the newest) count: the tap is the answer.
 */
export function blockAnswers(
  messages: readonly Pick<AgentMessage, 'id' | 'kind' | 'text' | 'blocks' | 'answers'>[],
  pending: readonly { text: string; answers?: string }[] = []
): Map<string, string> {
  const out = new Map<string, string>();
  // As the desk's `answersCard`: a tap names its card and answers that one
  // only; a typed line answers every card before it. Walking from the newest
  // end, `next` is the earliest typed line seen so far and `tapped` the
  // earliest tap per card, each with its place (pending sends come last).
  let next: { text: string; at: number } | null = null;
  const tapped = new Map<string, { text: string; at: number }>();
  for (let j = pending.length - 1; j >= 0; j--) {
    const p = pending[j];
    const at = messages.length + j;
    if (p.answers) tapped.set(p.answers, { text: p.text, at });
    else next = { text: p.text, at };
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind === 'user') {
      if (m.answers) tapped.set(m.answers, { text: m.text, at: i });
      else next = { text: m.text, at: i };
      continue;
    }
    if (!m.blocks || !readBlocks(m)) continue;
    const tap = tapped.get(m.id);
    const first = tap && (!next || tap.at < next.at) ? tap : next;
    if (first) out.set(m.id, first.text);
  }
  return out;
}
