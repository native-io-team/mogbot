/**
 * A conversation as the list draws it, newest first (the list is inverted):
 * the reply being written or the working line, your unconfirmed sends, then
 * the messages. Time is told the way iMessage and Grok tell it: a centred
 * line where the day changes or the conversation picks up after a pause, not
 * a clock under every bubble. Messages from the same side in a run sit closer
 * together (`grouped`). Pure, so it's tested.
 */

import {
  needsOkLine,
  sentOnAnswers,
  type Agent,
  type AgentMessage,
} from '@shipstudio/companion-protocol';
import { formatClock, formatDate, workingLine } from './agents';
import { isImportInterview } from './bars';
import { replyIds, withoutEmptyTurns } from './agentTraffic';
import { foldReports, isReportsFold, type ReportsFold } from './reports';
import type { TurnPlace } from './conversations';
import { foldRoomLines, type RoomFold } from './rooms';
import type { PendingSend } from './sync';

export type Item = (
  | {
      kind: 'message';
      key: string;
      message: AgentMessage;
      grouped: boolean;
      /** An answer to another agent: folded as "Replied to …" (`lib/agentTraffic`). */
      reply?: true;
    }
  | { kind: 'day'; key: string; label: string }
  | { kind: 'pending'; key: string; pending: PendingSend; grouped: boolean }
  | { kind: 'draft'; key: string; text: string }
  | { kind: 'working'; key: string; label: string; needsOk?: true }
  /** What the agent said in a room, folded into one line that opens the room. */
  | { kind: 'room'; key: string; fold: RoomFold }
  /** The Chief's chat: every line between agents since your last message, one row (`lib/reports`). */
  | { kind: 'reports'; key: string; fold: ReportsFold }
  /** "Setting up your team", where it was posted in the Chief's chat. */
  | { kind: 'setup'; key: typeof SETUP_KEY }
  /** What a rewind passed over, as one row that opens to show it (`lib/goBack`). */
  | { kind: 'rewound'; key: string; rewindId: string; count: number; open: boolean }
  /** "End of what was rewound": closes an opened fold, on its newest side. */
  | { kind: 'rewound-end'; key: string; rewindId: string }
) & {
  /** Inside an opened "Rewound" fold: drawn muted behind a rule, as past (`lib/goBack`). */
  past?: boolean;
};

/**
 * A send's row key, the same while it's on its way and once the Mac has it
 * (the confirmed copy echoes the `clientId`). A new key there remounted the
 * row the moment the Mac answered: the bubble flashed, and the list glided
 * everything above it to make room for a row that was already there.
 */
export const sendKey = (clientId: string) => `send:${clientId}`;

/** A message's row key: a send from this phone keeps the key its pending row had. */
export const messageKey = (m: Pick<AgentMessage, 'id' | 'kind' | 'clientId'>) =>
  m.kind === 'user' && m.clientId ? sendKey(m.clientId) : m.id;

/** Whether a row is the one for this message id (a search hit, a card), whatever its key. */
export const isRowFor = (item: { key: string; kind: string; message?: AgentMessage }, id: string) =>
  item.key === id || (item.kind === 'message' && item.message?.id === id);

/**
 * Your unconfirmed sends, newest first, as the rows they'll become: the time
 * line and the run spacing worked out the same way as for the confirmed
 * copy, so nothing appears above the bubble or shifts when the Mac answers.
 * `prev` is the newest message before them.
 */
export function pendingItems(
  pending: PendingSend[],
  prev: { ts: number; you: boolean } | undefined,
  now: number
): (
  | { kind: 'pending'; key: string; pending: PendingSend; grouped: boolean }
  | {
      kind: 'day';
      key: string;
      label: string;
    }
)[] {
  const out: ReturnType<typeof pendingItems> = [];
  for (let i = pending.length - 1; i >= 0; i--) {
    const p = pending[i];
    const before = i > 0 ? { ts: pending[i - 1].ts, you: true } : prev;
    const label = timeLabel(p.ts, before?.ts, now);
    const grouped = !label && !!before?.you && p.ts - before.ts <= RUN_MS;
    const key = sendKey(p.clientId);
    out.push({ kind: 'pending', key, pending: p, grouped });
    if (label) out.push({ kind: 'day', key: `day:${key}`, label });
  }
  return out;
}

/** The setup card's row: one per chat, so its key is fixed. */
export const SETUP_KEY = 'team-setup';

const itemTs = (item: Item): number | null =>
  item.kind === 'message' ? item.message.ts : item.kind === 'room' ? item.fold.last.ts : null;

/**
 * The list with "Setting up your team" at its place, newest first: under
 * (newer than) everything said up to `anchor`, when it was posted, and above
 * what came after, the time line that opens it included. Never pinned under
 * the newest message. Left out while its place is older than what's loaded
 * (`more`); with no time known, it goes under the newest message.
 */
export function withSetupCard(items: Item[], anchor: number | null, more: boolean): Item[] {
  const card: Item = { kind: 'setup', key: SETUP_KEY };
  const first = items.findIndex((i) => itemTs(i) !== null);
  if (first < 0) return more ? items : [...items, card];
  if (anchor === null) {
    // No time known (an older Mac, its import out of reach): under the newest message.
    return [...items.slice(0, first), card, ...items.slice(first)];
  }
  const at = items.findIndex((i) => {
    const ts = itemTs(i);
    return ts !== null && ts <= anchor;
  });
  if (at < 0) return more ? items : [...items, card];
  return [...items.slice(0, at), card, ...items.slice(at)];
}

/** Messages closer than this, from the same side, are one run: drawn close together. */
const RUN_MS = 5 * 60_000;
/** A pause this long (same day) gets its own time line. */
export const GAP_MS = 30 * 60_000;
const side = (m: AgentMessage) => (m.kind === 'user' ? 'you' : 'them');

/**
 * The list, newest first: the draft or working line, unconfirmed sends, then
 * messages, with a time line above the first message of each day ("Today
 * 2:40 PM") and above any that follows a pause ("4:12 PM").
 */
export function chatItems(
  agent: Agent,
  messages: AgentMessage[],
  pending: PendingSend[],
  // A reply lands whole: the streaming draft is never drawn, and the working
  // row stays until the message itself arrives.
  _draft: { id: string; text: string } | undefined,
  now = Date.now(),
  /** The Mac marks its answers to agents (`MAC_FEATURES.answers`). */
  marked = false,
  // A turn answering in a room or in another conversation is not this chat's.
  place: TurnPlace = 'here'
): Item[] {
  const out: Item[] = [];
  // A draft whose text block has ended while a tool runs still says it's
  // working (the newest row, under the draft), or the chat looks finished
  // (issue #26).
  if (agent.status.state === 'working')
    out.push({
      kind: 'working',
      key: 'working',
      // Mid-import the bar above the composer says it; the row keeps its dots.
      label:
        place === 'room'
          ? 'Answering in a room'
          : place === 'elsewhere'
            ? 'Working in another conversation'
            : isImportInterview(agent.status.activity)
              ? ''
              : workingLine(agent),
    });
  // Waiting on a card of this chat: the same row says "Needs your OK on 12 emails",
  // with a real Review (the bar's job; one place per surface).
  if (agent.status.state === 'waiting') {
    const asking = messages.filter((m) => m.approval?.status === 'pending');
    if (asking.length > 0) {
      out.push({
        kind: 'working',
        key: 'working',
        label: needsOkLine(asking.map((m) => m.approval!)),
        needsOk: true,
      });
    }
  }
  // An answer the Chief sent on shows as its "Sent to" line, once; a "[nothing new]" turn isn't
  // shown: its result stays in the routine's history.
  const sentOn = sentOnAnswers(messages);
  const visible = withoutEmptyTurns(messages);
  const shown = sentOn.size ? visible.filter((m) => !sentOn.has(m.id)) : visible;
  const rows = shown.some((m) => m.room) ? foldRoomLines(shown, agent.copy?.id) : shown;
  const last = rows[rows.length - 1];
  out.push(
    ...pendingItems(
      pending,
      last &&
        ('count' in last
          ? { ts: last.last.ts, you: false }
          : { ts: last.ts, you: side(last) === 'you' }),
      now
    )
  );
  return out.concat(keptItems(messages, rows, agent, now, marked));
}

/**
 * The messages' rows, kept while the messages, the copy and the day are the
 * same: a reply streaming in (a draft every ~100 ms) or a status event
 * rebuilt every row of the chat, worded each time line again, and handed
 * the list all-new rows, so every row on screen drew again.
 */
const kept = new WeakMap<
  AgentMessage[],
  { copy: string | undefined; day: number; marked: boolean; main: boolean; items: Item[] }
>();

function keptItems(
  messages: AgentMessage[],
  rows: (AgentMessage | RoomFold)[],
  agent: Agent,
  now: number,
  marked: boolean
): Item[] {
  const copy = agent.copy?.id;
  const day = dayStart(now);
  const held = kept.get(messages);
  const main = !!agent.isMain;
  if (
    held &&
    held.copy === copy &&
    held.day === day &&
    held.marked === marked &&
    held.main === main
  )
    return held.items;
  // The Chief's chat: the traffic between agents is one "N agents reported" row.
  const shownRows = main
    ? foldReports(
        rows,
        (r) => ('count' in r ? r.last.ts : r.ts),
        (ts, prevTs) => prevTs !== undefined && timeLabel(ts, prevTs, now) !== null
      )
    : rows;
  const items = messageItems(shownRows, undefined, now, replyIds(messages, marked));
  kept.set(messages, { copy, day, marked, main, items });
  return items;
}

function messageItems(
  rows: (AgentMessage | RoomFold | ReportsFold)[],
  skip: string | undefined,
  now: number,
  replies: Set<string> = new Set()
): Item[] {
  const out: Item[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    const before = rows[i - 1];
    const tsOf = (r: AgentMessage | RoomFold | ReportsFold) => ('count' in r ? r.last.ts : r.ts);
    if (isReportsFold(row)) {
      const label = timeLabel(row.ts, before ? tsOf(before) : undefined, now);
      const key = `reports:${row.reports[0].id}`;
      out.push({ kind: 'reports', key, fold: row });
      if (label) out.push({ kind: 'day', key: `day:${key}`, label });
      continue;
    }
    if ('count' in row) {
      const prevTs = before ? tsOf(before) : undefined;
      const label = timeLabel(row.last.ts, prevTs, now);
      out.push({ kind: 'room', key: `room:${row.last.id}`, fold: row });
      if (label) out.push({ kind: 'day', key: `day:${row.last.id}`, label });
      continue;
    }
    const m = row;
    const prev = before && 'count' in before ? before.last : before;
    const label = timeLabel(m.ts, prev?.ts, now);
    // After a reports row: never "grouped" with it (it's the agents' side).
    const prevSide = prev && !isReportsFold(prev) ? side(prev) : 'them';
    if (m.id !== skip) {
      const grouped = !label && !!prev && prevSide === side(m) && m.ts - prev.ts <= RUN_MS;
      out.push({
        kind: 'message',
        key: messageKey(m),
        message: m,
        grouped,
        ...(replies.has(m.id) ? { reply: true as const } : {}),
      });
    }
    if (label) out.push({ kind: 'day', key: `day:${messageKey(m)}`, label });
  }
  return out;
}

/**
 * The line above a message, or null for none: the day and time at the first
 * message of a day, the time alone after a pause of `GAP_MS` or more.
 */
export function timeLabel(ts: number, prevTs: number | undefined, now = Date.now()): string | null {
  // Days compared by their midnight; only a line that shows is worded. Wording
  // both sides of every message (a locale lookup each) was most of what a
  // 5,000-line chat cost to lay out, on every page and every status.
  if (prevTs === undefined || dayStart(prevTs) !== dayStart(ts))
    return `${dayLabel(ts, now)} ${formatClock(ts)}`;
  if (ts - prevTs >= GAP_MS) return formatClock(ts);
  return null;
}

/** Local midnight of the day `t` falls on. */
function dayStart(t: number): number {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "Today", "Yesterday", "Tuesday", "Nov 3" (`formatDate`): a day separator. */
export function dayLabel(ts: number, now = Date.now()): string {
  const days = Math.round((dayStart(now) - dayStart(ts)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const d = new Date(ts);
  if (days < 7) return d.toLocaleDateString([], { weekday: 'long' });
  return formatDate(ts, now);
}

/** When a message was sent, in full, for its long-press menu: "Today 2:40 PM". */
export const sentAt = (ts: number, now = Date.now()) => `${dayLabel(ts, now)} ${formatClock(ts)}`;
