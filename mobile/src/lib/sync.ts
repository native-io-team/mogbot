/**
 * The phone's copy of the Mac's state, and the rules that keep it exact
 * (docs/mobile.md, "Events, cursors and resync"). Pure functions over plain
 * data, so the rules are tested without React or a socket:
 *
 * - messages are upserts by id, so a replayed or re-emitted one never doubles;
 * - a fetched page overwrites a row only if no newer event already wrote it
 *   (the row's seq ≤ the page's `asOf.seq`);
 * - drafts are appends at an offset, dropped when the offset disagrees;
 * - the cursor advances only after the event is applied.
 */

import { shareStructure } from './structure';
import type {
  AgentMessage,
  AgentsOverview,
  CompanionEvent,
  Cursor,
  MacStatus,
  ProjectSummary,
  Result,
  ReplyRef,
  ResultRef,
  RoomView,
} from '@shipstudio/companion-protocol';
import { chatKeysOf, pendingKeyOf } from './rooms';
import {
  asMessage,
  asMessages,
  asOverview,
  asProject,
  asProjects,
  asRooms,
  asStatus,
} from './wellFormed';

export interface Chat {
  /** Oldest first. */
  messages: AgentMessage[];
  /** Older messages exist on the Mac. */
  more: boolean;
  /** A page has been fetched since the last snapshot. */
  loaded: boolean;
}

/** A message the user sent that the Mac hasn't confirmed yet. */
export interface PendingSend {
  clientId: string;
  /** The chat it shows in: an agent's id, or `room:<id>` for a room (with `roomId`). */
  agentId: string;
  /** Said in this room: sent with `rooms.send`. */
  roomId?: string;
  /** @everyone, in a room. */
  everyone?: boolean;
  text: string;
  ts: number;
  /** The Mac said no, or it waited too long: shown as "Not sent · Send". */
  failed: boolean;
  /**
   * The Mac refused it (a `!command`, an unknown `/command`, a removed
   * agent): final, so it's never offered to Send again, only to edit or
   * discard. `reason` is the Mac's own sentence.
   */
  refused?: boolean;
  reason?: string;
  /** Written while the Mac couldn't be reached: sent when it answers (outbox.ts). */
  waiting?: boolean;
  /**
   * Sent while the computer was still tidying the dictated words: shown in
   * the chat at once, dimmed with "Tidying…", its words swapped for the
   * better ones as they land, then sent (Composer's held send).
   */
  tidying?: boolean;
  /** Typed while one before it still tidied: it waits its turn, dimmed, with no "Tidying…" (issue 77). */
  behind?: boolean;
  /** Already uploaded; shown from the phone's own copies until the Mac's arrive. */
  attachments?: PendingAttachment[];
  /** Agent ids @mentioned, sent with the text. */
  mentions?: string[];
  /** "Ask for changes": the result it revises (its id goes with the send). */
  revises?: ResultRef;
  /** Reply: the message it answers (its id goes with the send; the pill shows from this). */
  replyTo?: ReplyRef;
  /** A tap on a card (a choice): that card's message id, sent as `answers`. */
  answers?: string;
  /**
   * Send now: interrupt the turn in progress once the Mac has it. Kept while
   * it waits in the outbox, so a Send now tapped offline (or unheard) still
   * interrupts when it goes (`INTERRUPT_KEPT_MS`).
   */
  interrupt?: boolean;
}

export interface PendingAttachment {
  blobId: string;
  uri: string;
  name: string;
  mime: string;
  size: number;
  /** A video (issue 101) or one of its frames; absent for a file. */
  role?: 'video' | 'frame';
  /** A video's length as the phone read it. */
  durationMs?: number;
  /** A video's first frame on this phone: its poster until the Mac's copy is there. */
  poster?: string;
}

export interface Draft {
  id: string;
  text: string;
}

export interface SyncState {
  overview: AgentsOverview | null;
  mac: MacStatus | null;
  /** The last journaled event applied. Sent as `hello.resume`. */
  cursor: Cursor | null;
  chats: Record<string, Chat>;
  /** Message id → the seq it was last written at (from an event, or a page's `asOf`). */
  seqs: Record<string, number>;
  drafts: Record<string, Draft>;
  pending: Record<string, PendingSend[]>;
  /** When the phone last caught up with the Mac. */
  syncedAt: number | null;
  /** Open projects and their sessions; null until the Mac has said. */
  projects: ProjectSummary[] | null;
  /** Every room, on a Mac that does rooms; null until it has said. */
  rooms: RoomView[] | null;
}

export const emptySync = (): SyncState => ({
  overview: null,
  mac: null,
  cursor: null,
  chats: {},
  seqs: {},
  drafts: {},
  pending: {},
  syncedAt: null,
  projects: null,
  rooms: null,
});

const emptyChat = (): Chat => ({ messages: [], more: true, loaded: false });

const before = (a: AgentMessage, b: AgentMessage) => a.ts < b.ts || (a.ts === b.ts && a.id < b.id);

/** Insert or replace by id, keeping time order. */
export function upsert(list: AgentMessage[], message: AgentMessage): AgentMessage[] {
  const at = list.findIndex((m) => m.id === message.id);
  if (at !== -1 && list[at].ts === message.ts) {
    const next = list.slice();
    next[at] = message;
    return next;
  }
  const rest = at === -1 ? list : list.filter((m) => m.id !== message.id);
  let i = rest.length;
  while (i > 0 && before(message, rest[i - 1])) i--;
  return [...rest.slice(0, i), message, ...rest.slice(i)];
}

/**
 * [`upsert`] for a whole page, in one pass: what's already held, less the
 * lines the page moves, merged in time order with the page's. Upserting a
 * page line by line copied and searched the whole chat once per line, so
 * paging back through a 5,000-line chat cost the square of its length.
 */
export function upsertAll(list: AgentMessage[], page: AgentMessage[]): AgentMessage[] {
  if (page.length === 0) return list;
  if (page.length === 1) return upsert(list, page[0]);
  const incoming = new Map<string, AgentMessage>();
  for (const m of page) incoming.set(m.id, m);
  // Same id, same time: replaced where it is. Same id at another time: moved.
  const kept: AgentMessage[] = [];
  for (const m of list) {
    const next = incoming.get(m.id);
    if (!next) kept.push(m);
    else if (next.ts === m.ts) {
      kept.push(next);
      incoming.delete(m.id);
    }
  }
  const added = [...incoming.values()].sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
  if (added.length === 0) return kept;
  // A line goes after everything not later than it, as `upsert` puts it.
  const out: AgentMessage[] = [];
  let i = 0;
  for (const m of added) {
    while (i < kept.length && !before(m, kept[i])) out.push(kept[i++]);
    out.push(m);
  }
  while (i < kept.length) out.push(kept[i++]);
  return out;
}

export function applyEvent(s: SyncState, event: CompanionEvent, cursor?: Cursor): SyncState {
  const next = reduce(s, event, cursor);
  return cursor ? { ...next, cursor } : next;
}

/** An event as the socket hands it over. */
export interface Arrived {
  event: CompanionEvent;
  cursor?: Cursor;
}

/**
 * [`applyEvent`] for many at once, with the same result as one after another:
 * what the phone missed, or what arrived within a beat (`eventBatch.ts`).
 * Messages go in together, each chat merged once and the sequence table copied
 * once: line by line that copied every chat and the whole table per line.
 * They move no other part of the state, so the events between them are
 * applied as they come; a draft, a snapshot or a catch-up is what a message
 * must not be carried past, and settles them first.
 */
export function applyEvents(s: SyncState, arrived: readonly Arrived[]): SyncState {
  if (arrived.length === 1) return applyEvent(s, arrived[0].event, arrived[0].cursor);
  let out = s;
  let lines: Arrived[] = [];
  let cursor: Cursor | undefined;
  const settle = () => {
    if (lines.length) out = applyLines(out, lines);
    lines = [];
    if (cursor) out = { ...out, cursor };
    cursor = undefined;
  };
  for (const one of arrived) {
    switch (one.event.type) {
      case 'agents.message':
        lines.push(one);
        cursor = one.cursor ?? cursor;
        break;
      case 'agents.status':
      case 'agents.registry':
      case 'rooms.changed':
      case 'system.status':
      case 'projects.changed':
      case 'projects.removed':
        out = reduce(out, one.event, one.cursor);
        cursor = one.cursor ?? cursor;
        break;
      default:
        settle();
        out = applyEvent(out, one.event, one.cursor);
    }
  }
  settle();
  return out;
}

/** The cursor kept while an event after it couldn't be applied (null: none was held yet). */
export interface HeldCursor {
  cursor: Cursor | null;
}

/** An event couldn't be applied. True: the cursor may pass it (it failed before). */
export type OnBadEvent = (error: unknown, one: Arrived) => boolean;

/**
 * [`applyEvents`], whatever the events hold. One that can't be applied is
 * skipped and the others apply (the batch is halved until it's alone). Unless
 * `failed` lets it be passed, the cursor stays at the last event before it,
 * so the next reconnect replays from there (replayed events never double);
 * a snapshot brings the whole. Pass `held` back in with the next batch.
 */
export function applySafely(
  s: SyncState,
  arrived: readonly Arrived[],
  held: HeldCursor | null,
  failed: OnBadEvent
): { state: SyncState; held: HeldCursor | null } {
  try {
    const state = applyEvents(s, arrived);
    if (!held) return { state, held };
    if (arrived.some((one) => one.event.type === 'sync.snapshot')) return { state, held: null };
    return { state: { ...state, cursor: held.cursor }, held };
  } catch (e) {
    if (arrived.length > 1) {
      const half = arrived.length >> 1;
      const first = applySafely(s, arrived.slice(0, half), held, failed);
      return applySafely(first.state, arrived.slice(half), first.held, failed);
    }
    const [one] = arrived;
    const pass = failed(e, one);
    if (pass && one.cursor && one.event.type !== 'sync.snapshot') {
      return { state: { ...s, cursor: held ? held.cursor : one.cursor }, held };
    }
    // A draft or an alert moves no cursor; the Mac never replays it.
    const counts = !!one.cursor || one.event.type === 'sync.snapshot';
    return { state: s, held: held ?? (counts ? { cursor: s.cursor } : null) };
  }
}

/** The chats a message shows in, to be read again: their page has the line an event couldn't bring. */
export function unloadChats(s: SyncState, m: AgentMessage): SyncState {
  const keys = chatKeysOf(m).filter((key) => s.chats[key]?.loaded);
  if (!keys.length) return s;
  const chats = { ...s.chats };
  for (const key of keys) chats[key] = { ...chats[key], loaded: false };
  return { ...s, chats };
}

/** The `agents.message` events of a batch (`reduce`'s rules, over all of them). */
function applyLines(s: SyncState, lines: readonly Arrived[]): SyncState {
  const seqs = { ...s.seqs };
  const drafts = { ...s.drafts };
  let pending = s.pending;
  /** The newest copy of each line, per chat it shows in. */
  const perChat = new Map<string, Map<string, AgentMessage>>();
  for (const { event, cursor } of lines) {
    if (event.type !== 'agents.message') continue;
    const m = asMessage(event.message);
    if (!m) continue;
    const written = seqs[m.id];
    if (
      cursor &&
      s.cursor?.epoch === cursor.epoch &&
      written != null &&
      written !== Number.MAX_SAFE_INTEGER &&
      written > cursor.seq
    ) {
      continue;
    }
    seqs[m.id] = cursor?.seq ?? Number.MAX_SAFE_INTEGER;
    for (const key of chatKeysOf(m)) {
      let chat = perChat.get(key);
      if (!chat) perChat.set(key, (chat = new Map<string, AgentMessage>()));
      // A later copy of a line replaces the earlier one where it now belongs.
      chat.delete(m.id);
      chat.set(m.id, m);
    }
    if (m.agentId && drafts[m.agentId]?.id === m.id) delete drafts[m.agentId];
    pending = settlePending(pending, m);
  }
  if (perChat.size === 0) return s;
  const chats = { ...s.chats };
  for (const [key, held] of perChat) {
    const chat = chats[key] ?? emptyChat();
    chats[key] = { ...chat, messages: upsertAll(chat.messages, [...held.values()]) };
  }
  return { ...s, chats, seqs, drafts, pending };
}

function reduce(s: SyncState, event: CompanionEvent, cursor?: Cursor): SyncState {
  switch (event.type) {
    case 'agents.message': {
      // From a Mac of another version it may not be the shape this phone
      // knows: made safe to draw, or left out when it isn't a message.
      const m = asMessage(event.message);
      if (!m) return s;
      // A replayed or overtaken event for a row already written at a later
      // seq in this epoch (a newer event, or a page read after it): applying
      // it would put the older copy back (an answered card turning pending).
      const written = s.seqs[m.id];
      if (
        cursor &&
        s.cursor?.epoch === cursor.epoch &&
        written != null &&
        written !== Number.MAX_SAFE_INTEGER &&
        written > cursor.seq
      ) {
        return s;
      }
      // A line said in a room goes in the room's thread and its agent's own chat.
      const chats = { ...s.chats };
      for (const key of chatKeysOf(m)) {
        const chat = chats[key] ?? emptyChat();
        chats[key] = { ...chat, messages: upsert(chat.messages, m) };
      }
      const drafts = { ...s.drafts };
      if (m.agentId && drafts[m.agentId]?.id === m.id) delete drafts[m.agentId];
      return {
        ...s,
        chats,
        seqs: { ...s.seqs, [m.id]: cursor?.seq ?? Number.MAX_SAFE_INTEGER },
        drafts,
        pending: settlePending(s.pending, m),
      };
    }
    case 'agents.status': {
      // An overview from the offline copy or a Mac of another shape may
      // have no list of agents: nothing to mark; the next overview brings it.
      if (!s.overview || !Array.isArray(s.overview.agents)) return s;
      if (typeof event.agentId !== 'string') return s;
      const status = asStatus(event.status);
      const agents = s.overview.agents.map((a) => (a?.id === event.agentId ? { ...a, status } : a));
      return { ...s, overview: { ...s.overview, agents } };
    }
    case 'agents.registry': {
      // Unreadable: what's shown stays until a readable one comes.
      const overview = asOverview(event.overview);
      return overview ? { ...s, overview: shareStructure(s.overview, overview) } : s;
    }
    case 'rooms.changed': {
      const rooms = asRooms(event.rooms);
      return rooms ? { ...s, rooms: shareStructure(s.rooms, rooms) } : s;
    }
    case 'system.status':
      return { ...s, mac: event.status };
    case 'agents.draft':
      // The reply it streams is already here (the draft event was overtaken
      // by its finished message, or replayed): a second, growing copy would
      // sit under it until the turn ends.
      if (s.chats[event.agentId]?.messages.some((m) => m.id === event.id)) return s;
      return { ...s, drafts: applyDraft(s.drafts, event) };
    case 'sync.snapshot':
      // Seqs from another epoch can't be compared with anything new: forget
      // them so the re-fetch overwrites. Drafts restart from 0 anyway.
      return {
        ...s,
        overview: shareStructure(s.overview, asOverview(event.overview) ?? s.overview),
        mac: event.status,
        projects: shareStructure(s.projects, asProjects(event.projects) ?? s.projects),
        cursor: event.cursor,
        seqs: {},
        drafts: {},
        chats: Object.fromEntries(
          Object.entries(s.chats).map(([id, chat]) => [id, { ...chat, loaded: false }])
        ),
      };
    case 'sync.caughtUp':
      return { ...s, cursor: event.cursor, syncedAt: Date.now() };
    case 'projects.changed': {
      const project = asProject(event.project);
      return project ? { ...s, projects: upsertProject(s.projects ?? [], project) } : s;
    }
    case 'projects.removed':
      return { ...s, projects: (s.projects ?? []).filter((p) => p.path !== event.path) };
    default:
      // Alerts are handled by the session, not stored.
      return s;
  }
}

function upsertProject(list: ProjectSummary[], project: ProjectSummary): ProjectSummary[] {
  const at = list.findIndex((p) => p.path === project.path);
  if (at === -1) return [...list, project];
  const next = list.slice();
  next[at] = project;
  return next;
}

/**
 * The confirmed copy of a pending send arrived (as an event, which the Mac
 * sends before the response): matched by the `clientId` it echoes. A Mac
 * from before `clientId` echoes nothing, so there the text is all there is
 * to go on; the response settles it by id regardless.
 */
export function settlePending(
  pending: SyncState['pending'],
  m: AgentMessage
): SyncState['pending'] {
  const key = pendingKeyOf(m);
  const list = pending[key];
  if (m.kind !== 'user' || !list?.length) return pending;
  const at = m.clientId
    ? list.findIndex((p) => p.clientId === m.clientId)
    : list.findIndex((p) => p.text === m.text);
  if (at === -1) return pending;
  return { ...pending, [key]: list.filter((_, i) => i !== at) };
}

function applyDraft(
  drafts: Record<string, Draft>,
  e: Extract<CompanionEvent, { type: 'agents.draft' }>
): Record<string, Draft> {
  const held = drafts[e.agentId];
  // Withdrawn: the Mac found it was a progress line and put it in the
  // timeline instead. No bubble, no typing dots for it.
  if (e.from === 0 && e.text === '') {
    if (!held || held.id !== e.id) return drafts;
    const next = { ...drafts };
    delete next[e.agentId];
    return next;
  }
  if (e.from === 0) return { ...drafts, [e.agentId]: { id: e.id, text: e.text } };
  if (held?.id === e.id && held.text.length === e.from) {
    return { ...drafts, [e.agentId]: { id: e.id, text: held.text + e.text } };
  }
  // Out of step: drop it and wait for a restart from 0 or the finished message.
  if (!held) return drafts;
  const next = { ...drafts };
  delete next[e.agentId];
  return next;
}

/** Merge a page from `agents.messages`. `older`: it was fetched with `before`. */
export function mergePage(
  s: SyncState,
  agentId: string,
  page: Result<'agents.messages'>,
  older: boolean
): SyncState {
  const chat = s.chats[agentId] ?? emptyChat();
  const comparable = !!page.asOf && s.cursor?.epoch === page.asOf.epoch;
  const seqs = { ...s.seqs };
  const taken: AgentMessage[] = [];
  for (const m of asMessages(page.messages)) {
    const written = seqs[m.id];
    // An event newer than this read already wrote the row: keep it.
    if (comparable && written != null && written > page.asOf.seq) continue;
    taken.push(m);
    seqs[m.id] = page.asOf?.seq ?? 0;
  }
  const messages = upsertAll(chat.messages, taken);
  const pageMore = page.more === true;
  const more = older || !chat.loaded ? pageMore : chat.more || pageMore;
  return { ...s, seqs, chats: { ...s.chats, [agentId]: { messages, more, loaded: true } } };
}

/**
 * The Mac said a card is already answered (closed while this phone was away,
 * so no event reached its cached copy): close every copy here, so Catch up
 * and the badges stop counting it. The next page read brings the real answer.
 */
export function closeCard(
  s: SyncState,
  requestId: string,
  /** What the Mac says it closed as, when known; else it shows closed. */
  status: 'allowed' | 'denied' | 'expired' = 'expired'
): SyncState {
  let changed = false;
  const chats: SyncState['chats'] = {};
  for (const [key, chat] of Object.entries(s.chats)) {
    if (!chat) {
      chats[key] = chat;
      continue;
    }
    let hit = false;
    const messages = chat.messages.map((m) => {
      if (m.approval?.requestId !== requestId || m.approval.status !== 'pending') return m;
      hit = true;
      return { ...m, approval: { ...m.approval, status } };
    });
    chats[key] = hit ? { ...chat, messages } : chat;
    changed ||= hit;
  }
  return changed ? { ...s, chats } : s;
}

export function addPending(s: SyncState, p: PendingSend): SyncState {
  return { ...s, pending: { ...s.pending, [p.agentId]: [...(s.pending[p.agentId] ?? []), p] } };
}

/** The Mac answered a send: drop the pending copy and keep the real one. */
export function confirmSend(s: SyncState, clientId: string, sent: AgentMessage): SyncState {
  const message = asMessage(sent);
  // No usable copy came back: the send is settled, the event or a page brings the row.
  if (!message) {
    return {
      ...s,
      pending: Object.fromEntries(
        Object.entries(s.pending).map(([k, l]) => [k, l.filter((p) => p.clientId !== clientId)])
      ),
    };
  }
  const key = pendingKeyOf(message);
  const list = (s.pending[key] ?? []).filter((p) => p.clientId !== clientId);
  const chat = s.chats[key] ?? emptyChat();
  // The event usually got here first and is at least as new; only fill a gap.
  const known = chat.messages.some((m) => m.id === message.id);
  return {
    ...s,
    pending: { ...s.pending, [key]: list },
    chats: known
      ? s.chats
      : { ...s.chats, [key]: { ...chat, messages: upsert(chat.messages, message) } },
  };
}

/** A held send's words changed (the tidy landed), or it's let go: `tidying` false. */
export function setPendingText(
  s: SyncState,
  agentId: string,
  clientId: string,
  text: string,
  tidying: boolean
): SyncState {
  const list = (s.pending[agentId] ?? []).map((p) => {
    if (p.clientId !== clientId) return p;
    const { tidying: _t, behind: _b, ...rest } = p;
    return tidying
      ? { ...rest, text, tidying, ...(p.behind ? { behind: true } : {}) }
      : { ...rest, text };
  });
  return { ...s, pending: { ...s.pending, [agentId]: list } };
}

export function setPendingFailed(
  s: SyncState,
  agentId: string,
  clientId: string,
  failed: boolean,
  waiting = false,
  /** The Mac's reason, when it refused the send (a refusal is final). */
  refusal?: string
): SyncState {
  const list = (s.pending[agentId] ?? []).map((p) => {
    if (p.clientId !== clientId) return p;
    const { refused: _r, reason: _why, ...rest } = p;
    return refusal !== undefined && failed
      ? { ...rest, failed, waiting: false, refused: true, reason: refusal }
      : { ...rest, failed, waiting };
  });
  return { ...s, pending: { ...s.pending, [agentId]: list } };
}
