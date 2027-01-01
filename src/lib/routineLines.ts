/**
 * How a routine's runs read in a chat. Display only: nothing here changes
 * what is stored, and every line it folds is one click away.
 *
 * - `routineLabel`: the routine's name for its line ("Routine · Services
 *   health check"). A routine has no stored name, only the instruction the
 *   user gave it, which can be a paragraph with a shell path in it; at rest
 *   the chat shows the name, and the instruction sits behind Show.
 * - `quietRunGroups`: runs of the same routine that each ended on the same
 *   short answer ("All healthy. Nothing needs you."), which read as one line
 *   instead of the same bubble over and over.
 *
 * @module lib/routineLines
 */

import type { AgentMessage, ChatItem } from './agents';

/** A name is cut at 48 characters, as the Mac cuts a routine's name on a page's history. */
const LABEL_MAX = 48;

/** Where a name ends: the earliest of these in the instruction's first line. */
const NAME_ENDS: readonly RegExp[] = [
  // The end of a sentence.
  /[.!?](?=\s|$)/,
  // An aside: "(read-only, message no one)".
  /\s[([{]/,
  // What to do, after the name: "Run: …", "Health check — run the script".
  /:(?=\s|$)/,
  /\s[—–-]\s/,
  // Anything quoted, a variable, a link.
  /["“”`]|\$\w|\$\{|https?:/,
  // A path: from the root, the home folder or here, or two folders deep.
  /(?:^|\s)(?:[~.]{0,2}\/\S|\S+\/\S+\/)/,
];

/**
 * A routine's name, from its instruction: the first line up to where it stops
 * being a name (a sentence end, an aside, a colon, anything quoted, a path),
 * at most 48 characters, cut at a word with "…". Never a path, a variable or
 * a quoted command. Empty when the instruction opens with one of those: the
 * line then says only "Routine".
 */
export function routineLabel(note: string): string {
  let name = (note.split('\n')[0] ?? '').trim();
  let cut = name.length;
  for (const end of NAME_ENDS) {
    const at = name.search(end);
    if (at >= 0 && at < cut) cut = at;
  }
  name = name
    .slice(0, cut)
    .trim()
    .replace(/[\s,;:]+$/, '');
  const chars = Array.from(name);
  if (chars.length <= LABEL_MAX) return name;
  const head = chars.slice(0, LABEL_MAX).join('');
  const space = head.lastIndexOf(' ');
  return `${(space > LABEL_MAX / 2 ? head.slice(0, space) : head).replace(/[\s,;:]+$/, '')}…`;
}

/** The label says the whole instruction: nothing is behind Show. */
export function labelIsWholeNote(note: string, label = routineLabel(note)): boolean {
  return note.trim().replace(/[.!?]+$/, '') === label;
}

/** A short answer is one a line can carry; anything longer is a report, and stays a bubble. */
export const QUIET_REPLY_MAX = 280;

/** At least this many runs in a row before they fold. */
export const QUIET_RUNS_MIN = 2;

const sameWords = (text: string) => text.trim().replace(/\s+/g, ' ');

/**
 * A routine's own scheduled run: it repeats, nobody pressed Run now, it was
 * on time, and it is not a "When…" routine reporting what it found.
 */
function isQuietRun(m: AgentMessage): boolean {
  const mark = m.checkIn;
  return (
    m.kind === 'check_in' && !!mark?.repeats && !mark.manual && !mark.late && !mark.found && !m.room
  );
}

/**
 * A plain short answer: words only. Anything that carries more than words (a
 * result card, blocks, a question for you, files, links to open, a request,
 * a reply cut off by Stop) is never folded.
 */
function isQuietReply(m: AgentMessage): boolean {
  const text = sameWords(m.text);
  return (
    m.kind === 'agent' &&
    text.length > 0 &&
    Array.from(text).length <= QUIET_REPLY_MAX &&
    !text.endsWith('?') &&
    !m.result &&
    !m.blocks &&
    !m.decide?.length &&
    !m.approval &&
    !m.attachments?.length &&
    !m.localLinks?.length &&
    !m.stopped &&
    !m.room
  );
}

export interface QuietRunGroup {
  /** Stable across renders: the first run's line id. */
  key: string;
  /** The first and last item it covers (inclusive), day dividers between runs included. */
  from: number;
  to: number;
  /** How many runs. */
  count: number;
  /** The routine's instruction, and the answer every run gave. */
  note: string;
  reply: string;
}

const messageAt = (items: readonly ChatItem[], i: number): AgentMessage | null => {
  const item = items[i];
  return item?.type === 'message' ? item.message : null;
};

/**
 * The runs that fold. A run is a routine's line directly followed by one
 * plain short answer; a group is two or more runs in a row of the same
 * routine (the same instruction, in the same conversation) whose answers are
 * word for word the same. Only a time divider may sit between two runs. One
 * different answer, a card, a message from you or anything else ends the
 * group, and what follows starts over.
 */
export function quietRunGroups(items: readonly ChatItem[]): QuietRunGroup[] {
  const groups: QuietRunGroup[] = [];
  let i = 0;
  while (i < items.length) {
    const run = messageAt(items, i);
    const reply = messageAt(items, i + 1);
    if (!run || !reply || !isQuietRun(run) || !isQuietReply(reply)) {
      i++;
      continue;
    }
    const words = sameWords(reply.text);
    let count = 1;
    let to = i + 1;
    for (;;) {
      let next = to + 1;
      while (items[next]?.type === 'day') next++;
      const nextRun = messageAt(items, next);
      const nextReply = messageAt(items, next + 1);
      if (
        !nextRun ||
        !nextReply ||
        !isQuietRun(nextRun) ||
        nextRun.text !== run.text ||
        nextRun.conversation !== run.conversation ||
        !isQuietReply(nextReply) ||
        sameWords(nextReply.text) !== words
      ) {
        break;
      }
      count++;
      to = next + 1;
    }
    if (count >= QUIET_RUNS_MIN) {
      groups.push({ key: run.id, from: i, to, count, note: run.text, reply: words });
    }
    i = to + 1;
  }
  return groups;
}

/** "ran 3 times, same answer": after the routine's name on its line. */
export function quietRunsLine(count: number): string {
  return `ran ${count} times, same answer`;
}
