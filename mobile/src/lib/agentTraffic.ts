/**
 * Agent traffic in your chat (1.1.3, Designer's spec-agent-traffic.md): only
 * what you're meant to read is a bubble. An agent's answer to another agent
 * folds as "Replied to <agent>" under that agent's message, and a turn that
 * ended in "[nothing new]" isn't shown at all (its result stays in the
 * routine's own history). Pure, so it's tested.
 */

import type { AgentMessage } from '@shipstudio/companion-protocol';

/** The Mac's marker for a turn with nothing to say (`agents::schedule::NOTHING_NEW`). */
export const NOTHING_NEW = '[nothing new]';

/**
 * Whether a reply is "[nothing new]": the marker alone (any case, a stray
 * period, quotes or backticks), or text that opens or ends with it, the words
 * around it only explaining the silence. Worded as the Mac's `is_nothing_new`.
 */
export function isNothingNew(text: string): boolean {
  const t = text
    .trim()
    .replace(/^[.`"\s]+|[.`"\s]+$/g, '')
    .toLowerCase();
  return (
    t === NOTHING_NEW || t === 'nothing new' || t.endsWith(NOTHING_NEW) || t.startsWith(NOTHING_NEW)
  );
}

/**
 * A line nobody needs to see: an agent's "[nothing new]" with nothing else
 * on it (the desk hides the same lines). A card, a result, files or a
 * timeline keep it.
 */
export function isEmptyTurn(m: AgentMessage): boolean {
  if (m.kind !== 'agent') return false;
  if (m.approval || m.result || m.blocks || m.attachments?.length || m.work) return false;
  return isNothingNew(m.text);
}

/** The chat's messages without its empty turns; the same array when there are none. */
export function withoutEmptyTurns(messages: AgentMessage[]): AgentMessage[] {
  return messages.some(isEmptyTurn) ? messages.filter((m) => !isEmptyTurn(m)) : messages;
}

/**
 * The lines that answer another agent. A Mac that marks them
 * (`MAC_FEATURES.answers`) says so on the line: a `sent_to_agent` with
 * `answer`, written only when the turn answered agents alone. Anything else
 * to an agent was sent with message_agent and stays a "Messaged …" row, so
 * desk and phone fold the same lines.
 *
 * An older Mac marks nothing; there a message to an agent whose last word
 * with this chat was a message from that same agent, with nothing from you
 * since, counts as the answer.
 */
export function replyIds(messages: AgentMessage[], marked = false): Set<string> {
  const ids = new Set<string>();
  if (marked) {
    for (const m of messages) if (m.kind === 'sent_to_agent' && m.peer && m.answer) ids.add(m.id);
    return ids;
  }
  /** Each peer whose message is waiting for an answer. */
  const asked = new Set<string>();
  for (const m of messages) {
    if (m.kind === 'user') asked.clear();
    else if (m.kind === 'from_agent' && m.peer) asked.add(m.peer.id);
    else if (m.kind === 'sent_to_agent' && m.peer) {
      if (asked.has(m.peer.id)) ids.add(m.id);
      asked.delete(m.peer.id);
    }
  }
  return ids;
}

/** The fold's words. */
export const repliedTo = (name: string) => `Replied to ${name}`;
/** A long reply opens to its first two lines, then this. */
export const SHOW_MORE = 'Show more';
export const SHOW_LESS = 'Show less';
/** Longer than this (or more lines) opens to two lines first. */
export const LONG_REPLY = 160;
export const isLongReply = (text: string) =>
  text.length > LONG_REPLY || text.split('\n').length > 2;
