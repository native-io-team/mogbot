/**
 * The welcome-back card (Active / Away, spec line 39): when the user comes
 * back to the desk the Chief posts its "Welcome back" line
 * (`src-tauri/src/agents/welcome_back.rs`), and under it, while it is still
 * the newest thing in the chat, a card offers what waits on them as a review
 * queue, one item at a time: "3 things to review, in order." · "1 of 3 ·
 * Lead Gen: Send 12 intros?" · Later · Review. Review opens Catch up, which
 * serves the queue in the same order (`catchUpDesk`); Later puts the card
 * away for this return. Pure so the rules are tested.
 *
 * @module lib/welcomeBack
 */

import type { AgentMessage } from './agents';
import type { CatchItem } from './catchUpDesk';

/** The Mac's opening words (`welcome_back::HEAD`). */
export const WELCOME_BACK_HEAD = 'Welcome back';

/** A welcome-back line from the Chief: "Welcome back (away since 14:02)…". */
export function isWelcomeBack(m: AgentMessage | undefined): boolean {
  if (!m || m.kind !== 'agent') return false;
  const t = m.text.trimStart();
  return t.startsWith(`${WELCOME_BACK_HEAD} (`) || t.startsWith(`${WELCOME_BACK_HEAD}.`);
}

/**
 * The welcome-back line the card sits under: only while it is the newest
 * line in the chat. Once the user says something, or the Chief says
 * something else, the moment has passed and Catch up is the way in.
 */
export function welcomeBackLine(messages: readonly AgentMessage[]): AgentMessage | null {
  const last = messages[messages.length - 1];
  return isWelcomeBack(last) ? last : null;
}

/** "3 things to review, in order." / "1 thing to review." */
export function reviewLine(n: number): string {
  return n === 1 ? '1 thing to review.' : `${n} things to review, in order.`;
}

/** What an item is, in a line: the card's title, or what a stopped turn said. */
export function itemHeadline(i: CatchItem): string {
  const title = i.message?.approval?.title?.trim();
  if (title) return title;
  const said = i.failure?.text.trim().split('\n')[0];
  return said || 'Didn’t finish';
}

export interface WelcomeCard {
  /** "3 things to review, in order." */
  sub: string;
  /** "1 of 3 · Lead Gen: Send 12 intros?" */
  meta: string;
}

/**
 * The card for what waits now. `total` is how many waited when the card was
 * first drawn (never fewer than what is left plus what was done), so
 * answering one in Catch up and coming back reads "2 of 3", not "1 of 2".
 * Null when nothing waits: the Chief's line says the rest.
 */
export function welcomeCard(items: readonly CatchItem[], total: number): WelcomeCard | null {
  if (items.length === 0) return null;
  const all = Math.max(total, items.length);
  const at = all - items.length + 1;
  const first = items[0];
  return {
    sub: reviewLine(all),
    meta: `${at} of ${all} · ${first.agent.name}: ${itemHeadline(first)}`,
  };
}

export const WELCOME_LATER_KEY = 'shipstudio.chief.welcomeLater';

/** The welcome-back line whose card was put away with Later, if any. */
export function welcomeLaterId(): string | null {
  try {
    return window.localStorage.getItem(WELCOME_LATER_KEY);
  } catch {
    return null;
  }
}

export function rememberWelcomeLater(lineId: string): void {
  try {
    window.localStorage.setItem(WELCOME_LATER_KEY, lineId);
  } catch {
    // Storage blocked: the card may come back once on a restart, nothing more.
  }
}
