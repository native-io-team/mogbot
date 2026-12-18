/**
 * The rule for the desk's quiet corner notice: an agent finished a turn, or
 * needs your OK. Pure: given what changed and what is on screen, say whether
 * to show it. The component (`components/agents/AgentCornerNotice.tsx`) reads
 * the store and asks this.
 *
 * @module lib/agentNotice
 */

import { failedTurn, needsYou, type Agent } from './agents';

/** What happened to an agent: it waits on you, its turn finished, or it stopped without finishing. */
export type NoticeKind = 'waiting' | 'finished' | 'failed';

/**
 * The transition from `prev` to `next` that is worth a notice, or null. Only a
 * turn that was working and has now ended counts, and only a change into
 * "needs your OK". A usage limit is quiet (it resets by itself), and hidden
 * agents never ask.
 */
export function noticeTransition(prev: Agent | undefined, next: Agent): NoticeKind | null {
  if (!prev || next.hidden) return null;
  if (needsYou(next) && !needsYou(prev)) return 'waiting';
  if (prev.status.state === 'working' && next.status.state === 'idle') {
    const failure = failedTurn(next);
    if (!failure) return 'finished';
    return failure.kind === 'usage_limit' ? null : 'failed';
  }
  return null;
}

export interface NoticeContext {
  /** The agent's own conversation (or the room its turn answers in) is on screen. */
  onScreen: boolean;
  /** The user is typing in a composer right now. */
  typing: boolean;
}

/**
 * Show the notice? Never while the user is looking at that conversation (they
 * watched it happen, or can see it now), and never while they are typing.
 */
export function shouldShowNotice(kind: NoticeKind | null, ctx: NoticeContext): boolean {
  return kind !== null && !ctx.onScreen && !ctx.typing;
}

/** The words for the notice: plain, no accent, the agent's own name. */
export function noticeText(kind: NoticeKind, name: string): string {
  if (kind === 'waiting') return `${name} needs your OK`;
  if (kind === 'failed') return `${name} didn't finish`;
  return `${name} finished`;
}
