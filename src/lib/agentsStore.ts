/**
 * Agents — the frontend store.
 *
 * A `useSyncExternalStore` source over the agents commands. The backend is the
 * authority and pushes four events: `registry` (the list changed: reload it),
 * `status` (an agent started, is doing something, or went idle), `message`
 * (a new or updated chat line), and `draft` (a reply still being written).
 * Messages are kept only for chats that have been opened in this session,
 * newest page first and older pages as you scroll up; a draft is kept for any
 * agent until the message that completes it (same id) arrives or the turn ends.
 *
 * Components subscribe to a slice (`useAgentsSelector`), never the whole
 * state: a reply streaming in another chat updates the store every 40 ms, and
 * that must not re-render the app, the sidebar or the chat on screen.
 *
 * @module lib/agentsStore
 */

import { setClockHour24 } from '../../packages/companion-protocol/src/clock';
import { useRef, useSyncExternalStore } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import {
  AGENT_EVENTS,
  getAgentMessages,
  getAgentsOverview,
  needsYou,
  type Agent,
  type AgentMessage,
  type AgentStatus,
  type AgentEngine,
  type EngineInfo,
  type NewAgentDefaults,
  type AgentIndependence,
  type ImportChoice,
} from './agents';
import { asCommandError, formatCommandError } from './errors';
import { initDefaultAgent, terminalIdOf } from './agent';
import { logger } from './logger';
import { countEvent, noteOverview, watchShown } from './shownTiming';
import { syncFolders } from './agentGroups';
import { readableSuggestion, setComposerSuggestion } from './composerSuggestion';
import { getRoomMessages, getRooms, roomIdOf, roomKey, ROOMS_EVENT, type Room } from './agentRooms';
import {
  FIRST_CONVERSATION,
  conversationKey,
  conversationOfKey,
  getConversations,
  lineConversation,
  moveRoutine as moveRoutineOnMac,
  newConversation as createConversation,
  renameConversation as renameOnMac,
  rewindConversation as rewindOnMac,
  forkConversation as forkOnMac,
  selectConversation,
  type Conversations,
} from './agentConversations';

export interface AgentsState {
  agents: Agent[];
  engineReady: boolean;
  engines: EngineInfo[];
  /** What new agents start on (Settings → Agents); null until the overview says. */
  defaults: NewAgentDefaults | null;
  /** How much agents do on their own; null until the overview says. */
  independence: AgentIndependence | null;
  /** "Bring your agents, or start fresh?" answered; null until the overview says. */
  importChoice: ImportChoice | null;
  loaded: boolean;
  error: string | null;
  /** When the overview was last read from the Mac (ms), for "From 20:14 · couldn't reach…". */
  readAt: number | null;
  /** Chat lines per agent, oldest first; absent until that chat is opened. */
  messages: Record<string, AgentMessage[]>;
  /** Chats with lines older than the ones loaded. */
  older: Record<string, boolean>;
  /** The reply each agent is writing right now, if any. */
  drafts: Record<string, AgentMessage>;
  /** Group conversations (`lib/agentRooms`); a room's thread is `messages[roomKey(id)]`. */
  rooms: Room[];
  /** The rooms have been read once (an open room that isn't there is gone). */
  roomsLoaded: boolean;
  /**
   * Each agent's conversations, once read (`agentConversations`). A
   * conversation's own chat is `messages[conversationKey(agent, id)]`.
   */
  conversations: Record<string, Conversations>;
  /** The conversation on screen in each agent's chat on this desk. */
  viewing: Record<string, string>;
}

let state: AgentsState = {
  agents: [],
  engineReady: true,
  engines: [],
  defaults: null,
  independence: null,
  importChoice: null,
  loaded: false,
  error: null,
  readAt: null,
  messages: {},
  older: {},
  drafts: {},
  rooms: [],
  roomsLoaded: false,
  conversations: {},
  viewing: {},
};
const listeners = new Set<() => void>();
let unlistens: UnlistenFn[] = [];
let generation = 0;
let refreshTimer: number | null = null;

function emit(next: AgentsState) {
  state = next;
  for (const listener of listeners) listener();
}

export function getAgentsSnapshot(): AgentsState {
  return state;
}

// Reads overlap (every event, every change, focus) and can answer out of
// order: a read lands only if none started after it has landed already, so
// an older list (a rename, a new agent, a level) never comes back. Newest
// started wins rather than newest only, so a stream of reads still shows.
let refreshStarted = 0;
let refreshLanded = 0;

// The agents' engine, as last read. When it changes (Settings, the phone, the
// Chief) Projects' terminals open on it too; the Mac saved that already
// (`defaults::set`), this is the desk's cached copy. The first read only
// notes it: launch read the terminals' own default.
let seenEngine: string | null | undefined;
function followEngine(engine: AgentEngine | null) {
  if (seenEngine !== undefined && engine && engine !== seenEngine) {
    initDefaultAgent(terminalIdOf(engine));
  }
  seenEngine = engine;
}

export async function refreshAgents(): Promise<void> {
  const mine = ++refreshStarted;
  try {
    const asked = performance.now();
    const overview = await getAgentsOverview();
    noteOverview(performance.now() - asked);
    if (mine < refreshLanded) return;
    refreshLanded = mine;
    setClockHour24(overview.hour24);
    followEngine(overview.defaults?.engine ?? null);
    emit({
      ...state,
      agents: keepUnchanged(state.agents, readableAgents(overview.agents)),
      engineReady: overview.engineReady,
      // Kept when unchanged, like the agents: a new array re-renders everything reading it.
      engines: sameJson(state.engines, overview.engines ?? [])
        ? state.engines
        : (overview.engines ?? []),
      defaults: overview.defaults ?? null,
      independence: overview.independence ?? null,
      importChoice: overview.importChoice ?? null,
      loaded: true,
      error: null,
      readAt: Date.now(),
    });
    syncFolders(overview.folders, state.agents);
  } catch (error) {
    logger.error('[Agents] overview failed', { error: formatCommandError(asCommandError(error)) });
    if (mine < refreshLanded) return;
    refreshLanded = mine;
    emit({ ...state, loaded: true, error: formatCommandError(asCommandError(error)) });
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The overview's agents a row can be drawn from: a list (anything else reads
 * as none) of objects with an id. One unreadable entry is dropped and logged
 * rather than failing the whole list.
 */
function readableAgents(raw: unknown): Agent[] {
  if (!Array.isArray(raw)) {
    logger.error('[Agents] overview had no list of agents', { got: typeof raw });
    return [];
  }
  const ok = (raw as unknown[]).filter((a): a is Agent => isRecord(a) && typeof a.id === 'string');
  if (ok.length !== raw.length) {
    logger.error('[Agents] overview had unreadable agents', { dropped: raw.length - ok.length });
  }
  return ok;
}

/**
 * A reload returns every agent anew, though usually one row changed. Keep the
 * objects (and the list) that didn't, so only what changed re-renders.
 */
function keepUnchanged(previous: Agent[], next: Agent[]): Agent[] {
  const before = new Map(previous.map((a) => [a.id, a]));
  let same = previous.length === next.length;
  const merged = next.map((agent, i) => {
    const old = before.get(agent.id);
    if (old && sameJson(old, agent)) {
      if (previous[i] !== old) same = false;
      return old;
    }
    same = false;
    return agent;
  });
  return same ? previous : merged;
}

export async function refreshRooms(): Promise<void> {
  try {
    const rooms = await getRooms();
    const same =
      rooms.length === state.rooms.length &&
      rooms.every((r, i) => JSON.stringify(r) === JSON.stringify(state.rooms[i]));
    if (!same || !state.roomsLoaded) emit({ ...state, rooms, roomsLoaded: true });
  } catch (error) {
    logger.error('[Agents] rooms failed', { error: formatCommandError(asCommandError(error)) });
  }
}

let roomsTimer: number | null = null;
function scheduleRoomsRefresh() {
  if (roomsTimer !== null) return;
  roomsTimer = window.setTimeout(() => {
    roomsTimer = null;
    void refreshRooms();
  }, 120);
}

/** (Re)load a room's newest page. */
export function loadRoomMessages(roomId: string): Promise<void> {
  return loadNewest(roomKey(roomId), () => getRoomMessages(roomId, MESSAGE_PAGE), {
    roomId,
  }).then(() => undefined);
}

/** The page before the oldest room line loaded. */
export async function loadOlderRoomMessages(roomId: string): Promise<void> {
  const key = roomKey(roomId);
  const loaded = state.messages[key];
  if (!loaded || !state.older[key]) return;
  try {
    const page = await getRoomMessages(roomId, MESSAGE_PAGE, loaded[0]?.id);
    const current = state.messages[key] ?? [];
    const have = new Set(current.map((m) => m.id));
    const fresh = page.filter((m) => !have.has(m.id));
    setMessages(key, [...fresh, ...current], fresh.length > 0 && page.length >= MESSAGE_PAGE);
  } catch (error) {
    logger.error('[Agents] older room messages failed', {
      roomId,
      error: formatCommandError(asCommandError(error)),
    });
  }
}

/**
 * Deep equality for JSON values: what comparing the two `JSON.stringify`s
 * said, without building both strings (a working agent's timeline makes them
 * long) and stopping at the first difference. Like `JSON.stringify`, key
 * order counts and a key whose value is `undefined` counts as absent.
 */
// NaN and the infinities stringify as null.
const asJson = (v: unknown) => (typeof v === 'number' && !isFinite(v) ? null : v);

export function sameJson(x0: unknown, y0: unknown): boolean {
  const a = asJson(x0);
  const b = asJson(y0);
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const mine = a as unknown[];
    const other = b as unknown[];
    if (mine.length !== other.length) return false;
    for (let i = 0; i < mine.length; i++) {
      // In an array, undefined (like a function) stringifies as null.
      const x = mine[i] === undefined ? null : mine[i];
      const y = other[i] === undefined ? null : other[i];
      if (!sameJson(x, y)) return false;
    }
    return true;
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  // In key order, as the strings would have been.
  const keys = Object.keys(x).filter((k) => x[k] !== undefined);
  const others = Object.keys(y).filter((k) => y[k] !== undefined);
  if (keys.length !== others.length) return false;
  return keys.every((k, i) => k === others[i] && sameJson(x[k], y[k]));
}

/** Coalesce bursts of registry events (every message bumps the row). */
function scheduleRefresh() {
  if (refreshTimer !== null) return;
  refreshTimer = window.setTimeout(() => {
    refreshTimer = null;
    void refreshAgents();
  }, 120);
}

/** Lines a chat opens with; older ones load a page at a time as you scroll up. */
export const MESSAGE_PAGE = 150;

function setMessages(agentId: string, messages: AgentMessage[], older: boolean) {
  emit({
    ...state,
    messages: { ...state.messages, [agentId]: messages },
    older: { ...state.older, [agentId]: older },
  });
}

/**
 * Put a line in a chat: replaced where it is when it's already there (an
 * approval answered, a reply edited), otherwise after the last line no newer
 * than it. Events usually arrive in order, so that's the end; one that was
 * overtaken (a slow emit, a page read while it was written) still lands in
 * its place instead of below lines written after it.
 */
export function placeLine(list: AgentMessage[], message: AgentMessage): AgentMessage[] {
  const index = list.findIndex((m) => m.id === message.id);
  if (index !== -1) {
    if (list[index] === message) return list;
    return list.map((m, i) => (i === index ? message : m));
  }
  let at = list.length;
  while (at > 0 && list[at - 1].ts > message.ts) at--;
  return at === list.length
    ? [...list, message]
    : [...list.slice(0, at), message, ...list.slice(at)];
}

/**
 * A newest page, read while the chat may already hold lines: older pages
 * scrolled in, and lines that arrived as events. Older lines above the page
 * stay (a reload never throws away what you scrolled to); lines that arrived
 * after the read stay too, and an event that came in during the read wins
 * over the page's older copy of its line.
 */
export function mergeNewest(
  current: AgentMessage[] | undefined,
  page: AgentMessage[],
  arrived: AgentMessage[]
): { messages: AgentMessage[]; keptOlder: boolean } {
  const inPage = new Set(page.map((m) => m.id));
  let merged = page;
  let keptOlder = false;
  if (current?.length && page.length) {
    const first = current.findIndex((m) => m.id === page[0].id);
    // No overlap means a gap between what was held and this page: start from the page.
    if (first > 0) {
      merged = [...current.slice(0, first), ...page];
      keptOlder = true;
    }
    if (first !== -1) {
      for (const m of current.slice(first)) if (!inPage.has(m.id)) merged = placeLine(merged, m);
    }
  } else if (current?.length) {
    merged = current;
    keptOlder = true;
  }
  for (const m of arrived) merged = placeLine(merged, m);
  return { messages: merged, keptOlder };
}

/** Lines that arrived as events while a chat's newest page was being read. */
const arriving = new Map<string, AgentMessage[]>();
/** One newest-page read per chat at a time; each resolves to whether the read worked. */
const loadingNewest = new Map<string, Promise<boolean>>();
/** Chats whose last newest-page read failed: what they hold is only what arrived. */
const newestFailed = new Set<string>();

function loadNewest(
  key: string,
  read: () => Promise<AgentMessage[]>,
  context: Record<string, string>,
  olderThan = (page: AgentMessage[]) => page.length >= MESSAGE_PAGE
): Promise<boolean> {
  const inFlight = loadingNewest.get(key);
  if (inFlight) return inFlight;
  arriving.set(key, []);
  const request = read()
    .then((page) => {
      const { messages, keptOlder } = mergeNewest(
        state.messages[key],
        page,
        arriving.get(key) ?? []
      );
      const older = keptOlder ? (state.older[key] ?? false) : olderThan(page);
      newestFailed.delete(key);
      setMessages(key, messages, older);
      return true;
    })
    .catch((error: unknown) => {
      logger.error('[Agents] messages failed', {
        ...context,
        error: formatCommandError(asCommandError(error)),
      });
      // Whatever arrived while it failed is still worth showing.
      const { messages } = mergeNewest(state.messages[key], [], arriving.get(key) ?? []);
      newestFailed.add(key);
      setMessages(key, messages, state.older[key] ?? false);
      return false;
    })
    .finally(() => {
      arriving.delete(key);
      loadingNewest.delete(key);
    });
  loadingNewest.set(key, request);
  return request;
}

/** (Re)load a chat's newest page: an agent's whole log, or one conversation's (its key). */
export function loadMessages(key: string): Promise<void> {
  return loadNewestOf(key).then(() => undefined);
}

function loadNewestOf(key: string): Promise<boolean> {
  const conv = conversationOfKey(key);
  if (conv) {
    const shared = fromLog(key, conv.agentId, conv.conversation);
    if (shared) return shared;
    return loadNewest(
      key,
      () => getAgentMessages(conv.agentId, MESSAGE_PAGE, { conversation: conv.conversation }),
      { ...conv }
    );
  }
  return loadNewest(key, () => getAgentMessages(key, MESSAGE_PAGE), { agentId: key });
}

/**
 * An agent with one conversation: its log (read, or being read) is that
 * conversation's page, so the chat takes it rather than reading the same
 * lines again (a chat opening asks for both). Lines that arrive later reach
 * both (`upsertMessage`). Null when the log isn't there to share, or the
 * chat is already held.
 */
function fromLog(key: string, agentId: string, conversation: string): Promise<boolean> | null {
  const pending = loadingNewest.get(key);
  if (pending) return pending;
  // Only a chat's first read: a re-read (after a missed event) asks the Mac.
  if (state.messages[key]) return null;
  const log =
    loadingNewest.get(agentId) ??
    (state.messages[agentId] ? Promise.resolve(!newestFailed.has(agentId)) : undefined);
  if (!log || !logIsConversation(agentId, conversation)) return null;
  let shared = false;
  return loadNewest(
    key,
    () =>
      log.then((ok) => {
        const lines = state.messages[agentId];
        if (!ok || !lines) return getAgentMessages(agentId, MESSAGE_PAGE, { conversation });
        shared = true;
        return lines;
      }),
    { agentId, conversation },
    // Older lines exactly when the log has them (it may hold lines that arrived since).
    (page) => (shared ? (state.older[agentId] ?? false) : page.length >= MESSAGE_PAGE)
  );
}

/**
 * Whether an agent's whole log and `conversation`'s page are the same lines:
 * it has only its first conversation, so every line is that one's (the Mac
 * tags an untagged line as the first, and a first conversation inherits none).
 */
function logIsConversation(agentId: string, conversation: string): boolean {
  const items = state.conversations[agentId]?.items;
  return (
    conversation === FIRST_CONVERSATION && items?.length === 1 && items[0].id === FIRST_CONVERSATION
  );
}

/** One request per chat at a time: a scroll and a search jump can both ask. */
const loadingOlder = new Map<string, Promise<void>>();

/**
 * Load the page before the oldest line loaded, or with `through`, every line
 * back to that one (a search hit). Resolves once the store has them.
 */
export function loadOlderMessages(agentId: string, through?: string): Promise<void> {
  const inFlight = loadingOlder.get(agentId);
  if (inFlight)
    return inFlight.then(() => (through ? loadOlderMessages(agentId, through) : undefined));
  const loaded = state.messages[agentId];
  if (!loaded || !state.older[agentId] || (through && loaded.some((m) => m.id === through))) {
    return Promise.resolve();
  }
  const conv = conversationOfKey(agentId);
  const request = getAgentMessages(conv?.agentId ?? agentId, MESSAGE_PAGE, {
    before: loaded[0]?.id,
    through,
    conversation: conv?.conversation,
  })
    .then((page) => {
      const current = state.messages[agentId] ?? [];
      const have = new Set(current.map((m) => m.id));
      const fresh = page.filter((m) => !have.has(m.id));
      // Nothing new (a backend that ignores the cursor) means nothing older either.
      setMessages(agentId, [...fresh, ...current], fresh.length > 0 && page.length >= MESSAGE_PAGE);
    })
    .catch((error: unknown) => {
      logger.error('[Agents] older messages failed', {
        agentId,
        error: formatCommandError(asCommandError(error)),
      });
    })
    .finally(() => loadingOlder.delete(agentId));
  loadingOlder.set(agentId, request);
  return request;
}

function withoutDraft(agentId: string, id?: string): AgentsState['drafts'] {
  const draft = state.drafts[agentId];
  if (!draft || (id !== undefined && draft.id !== id)) return state.drafts;
  const { [agentId]: _gone, ...rest } = state.drafts;
  return rest;
}

/**
 * Insert or replace a chat line (approvals are updated in place). The line
 * that completes a draft replaces it in the same render, so nothing flickers.
 */
export function upsertMessage(message: AgentMessage) {
  noteFinished(message.id);
  const drafts = message.agentId ? withoutDraft(message.agentId, message.id) : state.drafts;
  // A member's line said in a room is in both its own chat and the room's
  // thread; a line in the agent's own chat, in its conversation's too. A room
  // line the Mac stamped with a conversation is in that conversation's page
  // as well (`store::conversation_page`), folded, or a card while it waits:
  // left out here, a card raised in a room never reached the chat until it
  // was read again, while the row already said "Needs your OK".
  const keys = [
    message.agentId,
    message.room ? roomKey(message.room) : '',
    message.agentId && (!message.room || message.conversation)
      ? conversationKey(
          message.agentId,
          lineConversation(
            message,
            state.agents.find((a) => a.id === message.agentId)
          )
        )
      : '',
  ].filter(Boolean);
  let messages = state.messages;
  for (const key of keys) {
    // A page is being read: this line may be newer than what it returns.
    arriving.get(key)?.push(message);
    const existing = messages[key];
    if (!existing) continue;
    // An update to a line older than everything loaded (an old card expiring)
    // belongs on a page not read yet; it arrives with that page, not at the top.
    if (
      state.older[key] &&
      existing.length &&
      message.ts < existing[0].ts &&
      !existing.some((m) => m.id === message.id)
    )
      continue;
    const next = placeLine(existing, message);
    if (next !== existing) messages = { ...messages, [key]: next };
  }
  if (messages === state.messages && drafts === state.drafts) return;
  emit({ ...state, drafts, messages });
}

/**
 * Lines that exist as finished messages: a draft event for one that arrives
 * after it (events on two channels, or a duplicate) must not bring back a
 * second, streaming copy of a reply that is already there. Bounded; only the
 * last few matter.
 */
const finished = new Set<string>();
const FINISHED_KEPT = 500;
function noteFinished(id: string) {
  finished.delete(id);
  finished.add(id);
  if (finished.size > FINISHED_KEPT) finished.delete(finished.values().next().value as string);
}

/** A reply grew. Keeps the time it started, so it doesn't jump past a divider. */
export function updateDraft(agentId: string, id: string, text: string) {
  const previous = state.drafts[agentId];
  if (finished.has(id) || state.messages[agentId]?.some((m) => m.id === id)) return;
  // Empty text withdraws the draft: it was progress narration, which the Mac
  // keeps in the turn's timeline (a `note` step) instead of the chat.
  if (text === '') {
    if (previous?.id !== id) return;
    const drafts = { ...state.drafts };
    delete drafts[agentId];
    emit({ ...state, drafts });
    return;
  }
  // A repeated event changes nothing; don't re-render the chat for it.
  if (previous?.id === id && previous.text === text) return;
  const ts = previous?.id === id ? previous.ts : Date.now();
  emit({
    ...state,
    drafts: { ...state.drafts, [agentId]: { id, agentId, ts, kind: 'agent', text } },
  });
}

/**
 * You just sent `text`: the row shows it and moves up at once, as the
 * backend's own update will (its first line: `preview_for` in runner.rs).
 */
export function markSent(agentId: string, text: string) {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  emit({
    ...state,
    agents: state.agents.map((a) =>
      a.id === agentId
        ? { ...a, preview: line?.slice(0, 140) ?? a.preview, lastActivityAt: Date.now() }
        : a
    ),
  });
}

function patchStatus(agentId: string, status: AgentStatus) {
  emit({
    ...state,
    agents: state.agents.map((a) => (a.id === agentId ? { ...a, status } : a)),
    // A turn that ended without completing its draft took it with it.
    drafts: status.state === 'idle' ? withoutDraft(agentId) : state.drafts,
  });
}

/**
 * Status and draft events, held until the next frame. A reply streams as the
 * whole text so far every 40 ms and six working agents send a status several
 * times a second each; applied one by one, each was its own render of the
 * chat and the sidebar, several between two frames the screen could show.
 * Only the newest of each per agent matters, so a frame applies at most one
 * of each, in the order they last arrived (a turn that ended and then began
 * again ends, then begins). A message, a registry change or a room change
 * applies what is held first, so nothing lands out of order. A hidden window
 * gets no frames: the timer is the backstop.
 */
type Held =
  | { kind: 'status'; agentId: string; status: AgentStatus }
  | { kind: 'draft'; agentId: string; id: string; text: string };
const held = new Map<string, Held>();
let heldFrame: number | null = null;
let heldTimer: ReturnType<typeof setTimeout> | null = null;
const HELD_BACKSTOP_MS = 50;
/** A window nobody can see applies once a second, and at once when it's shown. */
const HELD_HIDDEN_MS = 1000;
const windowHidden = () => typeof document !== 'undefined' && document.hidden;
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && held.size > 0) applyHeld();
  });
  watchShown(document);
}

function hold(event: Held) {
  const key = `${event.kind}:${event.agentId}`;
  held.delete(key);
  held.set(key, event);
  if (heldTimer !== null) return;
  heldTimer = setTimeout(applyHeld, windowHidden() ? HELD_HIDDEN_MS : HELD_BACKSTOP_MS);
  if (typeof requestAnimationFrame === 'function') heldFrame = requestAnimationFrame(applyHeld);
}

function applyHeld() {
  if (heldFrame !== null) cancelAnimationFrame(heldFrame);
  if (heldTimer !== null) clearTimeout(heldTimer);
  heldFrame = null;
  heldTimer = null;
  const events = [...held.values()];
  held.clear();
  for (const e of events) {
    // One bad event mustn't keep the ones after it from applying.
    safely(e.kind, () =>
      e.kind === 'status' ? patchStatus(e.agentId, e.status) : updateDraft(e.agentId, e.id, e.text)
    );
  }
}

/* ------------------------------------------------- events that don't read */

/** A chat line the store can place: an object with an id, a time and a chat. */
function readableMessage(v: unknown): v is AgentMessage {
  return (
    isRecord(v) &&
    typeof v.id === 'string' &&
    typeof v.ts === 'number' &&
    (typeof v.agentId === 'string' || typeof v.room === 'string')
  );
}

function readableStatus(v: unknown): v is { agentId: string; status: AgentStatus } {
  return (
    isRecord(v) &&
    typeof v.agentId === 'string' &&
    isRecord(v.status) &&
    typeof v.status.state === 'string'
  );
}

function readableDraft(v: unknown): v is { agentId: string; id: string; text: string } {
  return (
    isRecord(v) &&
    typeof v.agentId === 'string' &&
    typeof v.id === 'string' &&
    typeof v.text === 'string'
  );
}

let resyncTimer: ReturnType<typeof setTimeout> | null = null;
const RESYNC_MS = 300;

/**
 * An event the store couldn't apply (a payload from an older or newer build,
 * or a bug): logged, and the store reads everything again from the Mac
 * instead of carrying on with a chat or a row that has silently gone stale.
 * Bursts become one re-read.
 */
function resync(kind: string, error?: Error | string) {
  logger.error('[Agents] an event couldn’t be applied; reading again', {
    kind,
    error: error === undefined ? 'unreadable payload' : String(error),
  });
  if (resyncTimer !== null) return;
  resyncTimer = setTimeout(readEverythingAgain, RESYNC_MS);
}

function readEverythingAgain() {
  resyncTimer = null;
  void refreshAgents();
  void refreshRooms();
  // The chats held: their newest page again, keeping what's already there.
  for (const key of Object.keys(state.messages)) {
    const room = roomIdOf(key);
    void (room !== null ? loadRoomMessages(room) : loadMessages(key));
  }
}

/** Apply an event; a throw is caught, logged and resynced from. */
function safely(kind: string, apply: () => void) {
  try {
    apply();
  } catch (error) {
    resync(kind, error instanceof Error ? error : 'a non-error was thrown');
  }
}

/** For tests: run a pending resync now; false when none was due. */
export function __flushResync(): boolean {
  if (resyncTimer === null) return false;
  clearTimeout(resyncTimer);
  readEverythingAgain();
  return true;
}

function start() {
  const mine = ++generation;
  void refreshAgents();
  void refreshRooms();
  void Promise.all([
    listen<unknown>(AGENT_EVENTS.message, (e) =>
      safely('message', () => {
        countEvent();
        applyHeld();
        if (!readableMessage(e.payload)) return resync('message');
        upsertMessage(e.payload);
      })
    ),
    listen<unknown>(AGENT_EVENTS.status, (e) => {
      countEvent();
      if (readableStatus(e.payload)) {
        hold({ kind: 'status', agentId: e.payload.agentId, status: e.payload.status });
      } else {
        resync('status');
      }
    }),
    listen(AGENT_EVENTS.registry, () =>
      safely('registry', () => {
        countEvent();
        applyHeld();
        scheduleRefresh();
        // A deleted agent leaves its rooms; a room's row follows its members.
        scheduleRoomsRefresh();
      })
    ),
    listen<unknown>(AGENT_EVENTS.draft, (e) => {
      countEvent();
      if (readableDraft(e.payload)) {
        hold({
          kind: 'draft',
          agentId: e.payload.agentId,
          id: e.payload.id,
          text: e.payload.text,
        });
      } else {
        resync('draft');
      }
    }),
    listen<unknown>(AGENT_EVENTS.suggestion, (e) =>
      safely('suggestion', () => {
        countEvent();
        if (readableSuggestion(e.payload)) {
          setComposerSuggestion(e.payload.agentId, e.payload.text);
        }
      })
    ),
    listen(ROOMS_EVENT, () => scheduleRoomsRefresh()),
    listen<unknown>(AGENT_EVENTS.conversations, (e) =>
      safely('conversations', () => {
        if (typeof e.payload === 'string' && state.conversations[e.payload]) {
          void refreshConversations(e.payload);
        }
      })
    ),
  ]).then((handles) => {
    if (mine !== generation) {
      handles.forEach((h) => h());
      return;
    }
    unlistens = handles;
  });
}

function stop() {
  applyHeld();
  generation++;
  unlistens.forEach((h) => h());
  unlistens = [];
}

export function subscribeAgents(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) start();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}

/**
 * A slice of the store; the component re-renders only when the slice changes
 * (by `isEqual`, identity by default). `select` may be an inline function.
 */
export function useAgentsSelector<T>(
  select: (state: AgentsState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is
): T {
  const last = useRef<{ state: AgentsState; select: typeof select; value: T } | null>(null);
  const getSlice = () => {
    const prev = last.current;
    if (prev && prev.state === state && prev.select === select) return prev.value;
    const value = select(state);
    last.current = {
      state,
      select,
      value: prev && isEqual(prev.value, value) ? prev.value : value,
    };
    return last.current.value;
  };
  return useSyncExternalStore(subscribeAgents, getSlice);
}

const selectAgents = (s: AgentsState) => s.agents;

const indexes = new WeakMap<Agent[], Map<string, Agent>>();
/** One agent by id, from a list indexed once per list (the store's list changes per event). */
export function agentIn(agents: Agent[], id: string): Agent | undefined {
  let index = indexes.get(agents);
  if (!index) {
    index = new Map(agents.map((a) => [a.id, a]));
    indexes.set(agents, index);
  }
  return index.get(id);
}
export const useAgentsList = () => useAgentsSelector(selectAgents);

/**
 * The same agent, apart from what a turn changes on every step: its activity
 * line, when it started and its timeline so far. Whether it's working, the
 * room it answers in and the project its turn is in still count.
 */
export function sameButProgress(a: Agent, b: Agent): boolean {
  if (a === b) return true;
  const keys = Object.keys(a).filter((k) => a[k as keyof Agent] !== undefined);
  const others = Object.keys(b).filter((k) => b[k as keyof Agent] !== undefined);
  if (keys.length !== others.length) return false;
  for (const k of keys) {
    const x = a[k as keyof Agent];
    const y = b[k as keyof Agent];
    if (k === 'status') {
      const s = x as AgentStatus;
      const t = y as AgentStatus | undefined;
      if (
        s !== t &&
        (!t ||
          s.state !== t.state ||
          s.room !== t.room ||
          s.work?.project !== t.work?.project ||
          // From no activity to some (and back) can change a row's words.
          !s.activity !== !t.activity)
      )
        return false;
    } else if (x !== y && !sameJson(x, y)) return false;
  }
  return true;
}

const sameAgentsShape = (a: Agent[], b: Agent[]) =>
  a === b || (a.length === b.length && a.every((x, i) => sameButProgress(x, b[i])));

/**
 * The agents list for views that lay the team out (the Agents view, its
 * sidebar, its dialogs) but don't show a turn's progress: it changes when an
 * agent starts or stops working, is renamed, asks, reads… but not on every
 * step of every working agent, which with a whole team at work was ten
 * re-renders of the whole window a second. What shows the progress reads it
 * live with `useLiveAgent`.
 */
export const useAgentsShape = () => useAgentsSelector(selectAgents, sameAgentsShape);

/** This agent as it is now (its turn's progress included); itself once it's gone. */
export function useLiveAgent(agent: Agent): Agent {
  // An indexed lookup (`agentIn`), so selecting afresh on every check is cheap.
  return useAgentsSelector((s) => agentIn(s.agents, agent.id)) ?? agent;
}
const selectRooms = (s: AgentsState) => s.rooms;
export const useRoomsList = () => useAgentsSelector(selectRooms);

/** What the Agents side wants from you: who is waiting on your OK, and how many have news. */
export interface AgentsAttention {
  /** Names of the visible agents waiting on an approval or an answer. */
  waiting: string[];
  /** Visible agents with unread replies, not counting the ones above. */
  unread: number;
}

/** Agents attention for the mode toggle's dot and tooltip. Hidden agents never ask. */
export function useAgentsAttention(): AgentsAttention {
  return useAgentsSelector(attentionOf, sameAttention);
}

function attentionOf({ agents }: AgentsState): AgentsAttention {
  const visible = agents.filter((a) => !a.hidden);
  const waiting = visible.filter(needsYou);
  return {
    waiting: waiting.map((a) => a.name),
    unread: visible.filter((a) => !needsYou(a) && a.unread > 0).length,
  };
}

const sameAttention = (a: AgentsAttention, b: AgentsAttention) =>
  a.unread === b.unread && a.waiting.join('\n') === b.waiting.join('\n');

/** Test hook. */
export function __resetAgentsStore() {
  stop();
  refreshStarted = 0;
  refreshLanded = 0;
  seenEngine = undefined;
  state = {
    agents: [],
    engineReady: true,
    engines: [],
    defaults: null,
    independence: null,
    importChoice: null,
    loaded: false,
    error: null,
    readAt: null,
    messages: {},
    older: {},
    drafts: {},
    rooms: [],
    roomsLoaded: false,
    conversations: {},
    viewing: {},
  };
  if (resyncTimer !== null) clearTimeout(resyncTimer);
  resyncTimer = null;
  loadingOlder.clear();
  loadingNewest.clear();
  newestFailed.clear();
  askingViewing.clear();
  arriving.clear();
  finished.clear();
}

/* ---------------------------------------------------- conversations */

function setConversations(list: Conversations) {
  if (sameJson(state.conversations[list.agentId], list)) return;
  emit({ ...state, conversations: { ...state.conversations, [list.agentId]: list } });
}

/** Read an agent's conversations again. */
export async function refreshConversations(agentId: string): Promise<Conversations | null> {
  try {
    const list = await getConversations(agentId);
    if (!list || !Array.isArray(list.items)) return null;
    setConversations(list);
    return list;
  } catch (error) {
    logger.error('[Agents] conversations failed', {
      agentId,
      error: formatCommandError(asCommandError(error)),
    });
    return null;
  }
}

/**
 * The conversation an agent's chat opens on: the one the user was last in
 * (the Mac's `current`), or the first when the Mac can't say.
 */
export function ensureViewing(agentId: string): Promise<string> {
  const known = state.viewing[agentId];
  if (known) return Promise.resolve(known);
  // One read per agent at a time: the chat and `readChat` both ask.
  const inFlight = askingViewing.get(agentId);
  if (inFlight) return inFlight;
  const ask = (async () => {
    const list = await refreshConversations(agentId);
    const id = state.viewing[agentId] ?? list?.current ?? FIRST_CONVERSATION;
    if (state.viewing[agentId] !== id) {
      emit({ ...state, viewing: { ...state.viewing, [agentId]: id } });
    }
    return id;
  })().finally(() => askingViewing.delete(agentId));
  askingViewing.set(agentId, ask);
  return ask;
}
const askingViewing = new Map<string, Promise<string>>();

/**
 * Everything an agent's chat opens on, asked for at once: its log (what the
 * view waits on before it shows the chat), which conversation it is in, and
 * that conversation's page (what the chat itself waits on). The chat asked
 * for the last two only once the first had come back, so a chat not opened
 * yet this session was three round trips to the Mac one after another.
 * Anything already loaded or on its way is not asked for again.
 */
export function readChat(agentId: string): void {
  if (!state.messages[agentId]) void loadMessages(agentId);
  void ensureViewing(agentId).then((conversation) => {
    const key = conversationKey(agentId, conversation);
    if (!state.messages[key]) void loadMessages(key);
  });
}

/** Show one of an agent's conversations, and tell the Mac the user is in it. */
export async function openConversation(agentId: string, conversation: string): Promise<void> {
  if (state.viewing[agentId] !== conversation) {
    emit({ ...state, viewing: { ...state.viewing, [agentId]: conversation } });
  }
  const key = conversationKey(agentId, conversation);
  if (!state.messages[key]) void loadMessages(key);
  try {
    setConversations(await selectConversation(agentId, conversation));
  } catch (error) {
    logger.error('[Agents] couldn’t open the conversation', {
      agentId,
      error: formatCommandError(asCommandError(error)),
    });
  }
}

/** "New conversation": opens it (or the empty one already open). */
export async function startConversation(agentId: string): Promise<string> {
  const list = await createConversation(agentId);
  setConversations(list);
  emit({ ...state, viewing: { ...state.viewing, [agentId]: list.current } });
  const key = conversationKey(agentId, list.current);
  if (!state.messages[key]) void loadMessages(key);
  return list.current;
}

/** Name a conversation; empty gives it back to its first message. */
export async function renameConversation(
  agentId: string,
  conversation: string,
  title: string
): Promise<void> {
  setConversations(await renameOnMac(agentId, conversation, title));
}

/**
 * "Rewind to here": the conversation carries on from just before the user's
 * message. Its lines stay (the chat folds them, from `rewinds`); the line
 * saying so arrives as any line does.
 */
export async function rewindConversation(
  agentId: string,
  conversation: string,
  messageId: string,
  /** Also undo the code changes in its copy since then (`rewind_code`). */
  undoCode = false
): Promise<void> {
  setConversations(await rewindOnMac(agentId, conversation, messageId, undoCode));
}

/** "Fork from here": the new conversation, opened. */
export async function forkConversation(
  agentId: string,
  conversation: string,
  messageId: string
): Promise<string> {
  const list = await forkOnMac(agentId, conversation, messageId);
  setConversations(list);
  emit({ ...state, viewing: { ...state.viewing, [agentId]: list.current } });
  const key = conversationKey(agentId, list.current);
  if (!state.messages[key]) void loadMessages(key);
  return list.current;
}

/** Run a routine in another of the agent's conversations from its next run. */
export async function moveRoutineTo(
  agentId: string,
  routineId: string,
  conversation: string
): Promise<void> {
  setConversations(await moveRoutineOnMac(agentId, routineId, conversation));
}
