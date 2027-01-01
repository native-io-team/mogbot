/**
 * Which of a chat's lines are in the DOM, and what its message area shows
 * while they load. Pure, so the rules are tested: a big chat opens on its
 * newest page (never every line it holds), and the welcome is only for a
 * chat known to be empty, never one still loading or one that couldn't be
 * read (17 Dec 2026: a 27 MB chat showed the welcome, then a blank pane).
 *
 * @module lib/chatMount
 */

import type { AgentMessage, ChatItem } from './agents';

/** What a chat's message area shows. */
export type ChatBody = 'loading' | 'unreadable' | 'empty' | 'rows';

/**
 * `messages`: the chat's lines in the store (undefined until its first read
 * is in); `items`: how many rows they make; `unreadable`: its read failed.
 */
export function chatBody(
  messages: readonly AgentMessage[] | undefined,
  items: number,
  unreadable: boolean
): ChatBody {
  if (items > 0) return 'rows';
  if (messages === undefined) return 'loading';
  return unreadable ? 'unreadable' : 'empty';
}

/** The first message an item stands for (a day divider stands for none). */
export function itemMessageId(item: ChatItem | undefined): string | null {
  if (!item || item.type === 'day') return null;
  return item.type === 'message' ? item.message.id : item.messages[0].id;
}

/** The index of the item holding message `id`; -1 when none does. */
export function itemIndexOf(items: ChatItem[], id: string): number {
  return items.findIndex((item) =>
    item.type === 'day'
      ? false
      : item.type === 'message'
        ? item.message.id === id
        : item.messages.some((m) => m.id === id)
  );
}

/**
 * Where the mounted lines start: at the item holding `from`, with the day
 * divider that opens it. Everything when `from` is null (the reader asked
 * for older lines); the newest `page` items when `from` is gone.
 */
export function mountStart(items: ChatItem[], from: string | null, page: number): number {
  if (from === null) return 0;
  let at = itemIndexOf(items, from);
  // A line no longer here (another conversation's, a reload that dropped
  // it): the newest page, never every line.
  if (at < 0) {
    const newest = newestFrom(items, page);
    if (newest === null) return 0;
    at = itemIndexOf(items, newest);
  }
  while (at > 0 && items[at - 1].type === 'day') at--;
  return at;
}

/** The first message id of the newest `count` items: where a chat opens. */
export function newestFrom(items: ChatItem[], count: number): string | null {
  for (let i = Math.max(0, items.length - count); i > 0 && i < items.length; i++) {
    const id = itemMessageId(items[i]);
    if (id) return id;
  }
  return null;
}

/**
 * Whether a chat opening now may fade its lines in (`data-fade` on
 * `.agent-chat__messages`, agents-motion.css). The fade starts at opacity 0,
 * and WebKit suspends CSS animations in a page it thinks is hidden: a window
 * behind others, or an app launched (or relaunched) while another app is in
 * front. The fade then held every line at 0 (the header, composer and
 * sidebar drawn, the messages blank, though in the DOM and the accessibility
 * tree). So it fades only when it is surely seen: the page visible and this
 * window focused, which a launch behind other windows never is. Otherwise
 * the lines are simply there.
 */
export function fadeOnOpen(doc: Pick<Document, 'visibilityState' | 'hasFocus'>): boolean {
  try {
    return doc.visibilityState === 'visible' && doc.hasFocus();
  } catch {
    return false;
  }
}

/**
 * How long the fade may hold `data-fade` before it is taken off, so a window
 * hidden in the moment after opening never keeps its lines at opacity 0
 * (a timer still fires in a hidden page, if throttled). Longer than the fade.
 */
export const FADE_BACKSTOP_MS = 400;
