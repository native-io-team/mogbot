/**
 * The panel beside a chat (`components/agents/AgentActivity.tsx`), as plain
 * lists: what needs you, what is going on now, what was done. Pure, so the
 * order, the caps and what counts are tested here and drawn there.
 *
 * Scope is the chat it sits beside: the Chief of Staff's is the whole team,
 * any other agent's is that agent. Nothing here is worked out that the Mac
 * didn't say: a card is a pending card in a chat, a result is a result card
 * nobody has answered, "now" is a running turn the registry reports, "done"
 * is a finished turn kept under a line of the chat.
 *
 * @module lib/teamPanel
 */

import type { Agent, AgentMessage, ResultCard, TurnWork } from './agents';
import { cardTitle, cut, type QueueJob } from './needsYouQueue';
import { formatWorked, workSummary } from './agentWork';
import {
  needsYouCount,
  teamLine,
  workingCount,
} from '../../packages/companion-protocol/src/attention';

/** One open card, then this many rows, then "Show N more". */
export const NEEDS_ROWS = 2;
/** Done shows this many lines, then "Earlier today". */
export const DONE_ROWS = 3;
/** A result nobody answered stops waiting after a day: it is still in its chat. */
export const RESULT_WAITS_MS = 24 * 60 * 60 * 1000;

export type PanelItem =
  | { kind: 'card'; key: string; agent: Agent; message: AgentMessage; ts: number; text: string }
  | {
      kind: 'result';
      key: string;
      agent: Agent;
      message: AgentMessage;
      card: ResultCard;
      ts: number;
      text: string;
    }
  /** Answered in its chat, not on a card: a question it stopped on, or a turn that failed. */
  | { kind: 'asks' | 'failed'; key: string; agent: Agent; ts: number; text: string };

type Lines = Record<string, readonly AgentMessage[] | undefined>;

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

const firstLine = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean) ?? '';

/**
 * The results still waiting on the user in one chat: the newest version of
 * each, shared in the last day, not marked "Looks good" and not asked to
 * change (its next version waits instead).
 */
export function waitingResults(lines: readonly AgentMessage[], now: number): AgentMessage[] {
  const newest = new Map<string, AgentMessage>();
  for (const m of lines) {
    if (!m.result) continue;
    const was = newest.get(m.result.id);
    if (!was || (was.result?.version ?? 0) <= m.result.version) newest.set(m.result.id, m);
  }
  return [...newest.values()].filter((m) => {
    const card = m.result!;
    if (card.reviewed || card.checkpoint || now - m.ts > RESULT_WAITS_MS) return false;
    // Asked to change: it is being redone, and its next version will wait instead.
    return !lines.some((l) => l.revises?.id === card.id && l.revises.version >= card.version);
  });
}

/** The last thing a failed turn said, when its chat is loaded. */
function failedText(lines: readonly AgentMessage[] | undefined): string {
  const last = lines?.[lines.length - 1];
  const said = last?.kind === 'error' ? firstLine(last.text) : '';
  return said ? cut(said, 72) : 'Its last turn didn’t finish';
}

/**
 * What holds work up comes first: cards, then questions, then failures, then
 * results waiting to be looked at. Oldest first within each, except results:
 * nothing waits on those, so the newest piece of work leads.
 */
const NEEDS_ORDER: Record<PanelItem['kind'], number> = { card: 0, asks: 1, failed: 2, result: 3 };

/** What it stopped to ask, when its chat is loaded: the question on its last reply. */
function askedText(lines: readonly AgentMessage[] | undefined): string {
  const last = [...(lines ?? [])].reverse().find((m) => m.kind === 'agent');
  const question = last?.blocks?.items.find((b) => b.kind === 'choices');
  const said = (question?.kind === 'choices' && question.question) || firstLine(last?.text ?? '');
  return said ? cut(said, 72) : 'Waiting for your answer';
}

/**
 * Everything waiting on the user in scope, oldest first: cards (as Needs you
 * lists them), results nobody has answered, and an agent whose last turn
 * failed in a way only the user can fix, or that stopped on a question. `gone` is what was just answered
 * here, before the Mac's own lines catch up.
 */
export function needsItems(
  agents: readonly Agent[],
  jobs: readonly QueueJob[],
  lines: Lines,
  now: number,
  gone: ReadonlySet<string> = new Set()
): PanelItem[] {
  const items: PanelItem[] = [];
  for (const job of jobs) {
    for (const i of job.items) {
      items.push({
        kind: 'card',
        key: i.key,
        agent: i.agent,
        message: i.message,
        ts: i.ts,
        text: cardTitle(i.message) || i.message.approval?.title || 'Needs your OK',
      });
    }
  }
  for (const agent of agents) {
    if (agent.hidden) continue;
    for (const m of waitingResults(lines[agent.id] ?? [], now)) {
      items.push({
        kind: 'result',
        key: m.id,
        agent,
        message: m,
        card: m.result!,
        ts: m.ts,
        text: `${m.result!.title}, ready to review`,
      });
    }
    // Stopped for an answer no card holds (a question in its chat).
    const asking =
      agent.status.state === 'waiting' &&
      (agent.pendingApprovals ?? 0) === 0 &&
      !items.some((i) => i.kind === 'card' && i.agent.id === agent.id);
    if (asking) {
      items.push({
        kind: 'asks',
        key: `asks:${agent.id}:${agent.status.since ?? 0}`,
        agent,
        ts: agent.status.since ?? agent.lastActivityAt,
        text: askedText(lines[agent.id]),
      });
    }
    const failed =
      agent.status.state === 'idle' && agent.failure && agent.failure.kind !== 'usage_limit';
    if (failed) {
      items.push({
        kind: 'failed',
        key: `failed:${agent.id}:${agent.lastActivityAt}`,
        agent,
        ts: agent.lastActivityAt,
        text: failedText(lines[agent.id]),
      });
    }
  }
  return items
    .filter((i) => !gone.has(i.key))
    .sort(
      (a, b) =>
        NEEDS_ORDER[a.kind] - NEEDS_ORDER[b.kind] ||
        (a.kind === 'result' ? b.ts - a.ts : a.ts - b.ts)
    );
}

/** The open card, the rows under it, and how many are behind "N more". */
export function needsLayout(items: readonly PanelItem[], openKey: string | null, all: boolean) {
  const open = items.find((i) => i.key === openKey) ?? items[0] ?? null;
  const rest = items.filter((i) => i !== open);
  const rows = all ? rest : rest.slice(0, NEEDS_ROWS);
  return {
    open,
    position: open ? items.indexOf(open) + 1 : 0,
    rows,
    more: rest.length - rows.length,
  };
}

export interface NowRow {
  agent: Agent;
  work: TurnWork | undefined;
  /** When its turn began, when the Mac said. */
  since: number | undefined;
}

/** One row per agent mid-turn, the longest-running first. The Chief counts like anyone. */
export function nowRows(agents: readonly Agent[]): NowRow[] {
  return agents
    .filter((a) => !a.hidden && a.status.state === 'working' && !a.takeover)
    .map((agent) => ({
      agent,
      work: agent.status.work,
      since: agent.status.work?.startedAt ?? agent.status.since ?? undefined,
    }))
    .sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity));
}

export interface DoneRow {
  agent: Agent;
  message: AgentMessage;
  text: string;
  ts: number;
  /** It failed or was stopped: marked with the icon. */
  bad: boolean;
}

/** A finished turn, in one line: its result's title, else what it said first. */
function doneText(m: AgentMessage): string {
  if (m.result) return m.result.title;
  if (m.stopped) return firstLine(m.text) ? cut(firstLine(m.text), 72) : 'Stopped';
  return cut(firstLine(m.text), 72) || workSummary(m.work!);
}

const turnBad = (m: AgentMessage) => m.kind === 'error' || Boolean(m.failure) || Boolean(m.stopped);

/** The lines that end a turn finished today, newest first. */
export function turnsToday(lines: readonly AgentMessage[], now: number): AgentMessage[] {
  return lines
    .filter((m) => m.work?.endedAt != null && sameDay(m.work.endedAt, now))
    .sort((a, b) => b.work!.endedAt! - a.work!.endedAt!);
}

/**
 * The team's Done: each agent's latest finished turn today, newest first.
 * One whose result still waits under Needs you is there, not here.
 */
export function teamDone(
  agents: readonly Agent[],
  lines: Lines,
  now: number,
  /** Lines already listed under Needs you (a result waiting to be looked at). */
  waiting: ReadonlySet<string> = new Set()
): DoneRow[] {
  const rows: DoneRow[] = [];
  for (const agent of agents) {
    // The Chief's own replies are the chat this panel sits beside.
    if (agent.hidden || agent.isMain) continue;
    const last = turnsToday(lines[agent.id] ?? [], now)[0];
    if (!last || waiting.has(last.id)) continue;
    rows.push({
      agent,
      message: last,
      text: doneText(last),
      ts: last.work!.endedAt!,
      bad: turnBad(last),
    });
  }
  return rows.sort((a, b) => b.ts - a.ts);
}

export interface TurnRow {
  message: AgentMessage;
  work: TurnWork;
  /** "Worked 4 min · 37 steps". */
  label: string;
  /** What the turn was about, when the chat says: its result, else what was asked. */
  title: string | null;
  /** The result the turn made, wherever in the turn its line is. */
  result: AgentMessage['result'];
  /** "4 min", beside a title. */
  took: string;
  bad: boolean;
}

const sameChat = (a: AgentMessage, b: AgentMessage) =>
  (a.conversation ?? '') === (b.conversation ?? '');

/** The result a turn made: on its last line, or shared while it ran. */
function turnResult(lines: readonly AgentMessage[], end: AgentMessage): AgentMessage['result'] {
  if (end.result) return end.result;
  const { startedAt, endedAt } = end.work!;
  const made = lines.filter(
    (l) => l.result && sameChat(l, end) && l.ts >= startedAt && l.ts <= endedAt!
  );
  return made[made.length - 1]?.result;
}

/**
 * The first words of what the user asked, only when the line right before
 * the turn began is theirs. A turn a routine or a teammate started, or one
 * that took a message queued earlier, has no such line and gets no title:
 * never the nearest thing the user happened to say.
 */
function turnAsk(lines: readonly AgentMessage[], end: AgentMessage): string | null {
  const before = lines.filter((l) => sameChat(l, end) && l.ts <= end.work!.startedAt);
  const last = before[before.length - 1];
  const said = last?.kind === 'user' ? firstLine(last.text) : '';
  return said ? cut(said, 48) : null;
}

/** One agent's Done: its turns finished today, newest first, less the one running. */
export function agentDone(lines: readonly AgentMessage[], now: number): TurnRow[] {
  return turnsToday(lines, now).map((message) => {
    const work = message.work!;
    const result = turnResult(lines, message);
    return {
      message,
      work,
      label: workSummary(work),
      title: result?.title ?? turnAsk(lines, message),
      result,
      took: formatWorked(work.endedAt! - work.startedAt),
      bad: turnBad(message),
    };
  });
}

/** The first `cap` rows, and how many are behind the fold. */
export function capped<T>(rows: readonly T[], cap: number, all: boolean) {
  const shown = all ? rows : rows.slice(0, cap);
  return { shown, more: rows.length - shown.length };
}

/**
 * The heading over what waits. "Needs you" means what the sidebar's row and
 * the bell mean by it: something holds work up (a card, a question, a turn
 * that didn't finish). Results alone hold nobody up and the bell doesn't
 * count them, so a list of only those is headed "To review": never "Needs
 * you 2" beside a sidebar saying nothing does.
 */
export function needsLabel(items: readonly PanelItem[]): string {
  return items.length > 0 && items.every((i) => i.kind === 'result') ? 'To review' : 'Needs you';
}

/**
 * What the number beside "Needs you" counts, when it could be read another
 * way. The bell and the sidebar count agents (`needsYouCount`); the panel
 * lists every item, so five items from three agents says "3 agents", from
 * that same count. Results listed among them are named ("2 to review"): the
 * bell doesn't count those. Empty when the heading already says it.
 */
export function needsNote(items: readonly PanelItem[], agentsWaiting: number): string {
  const results = items.filter((i) => i.kind === 'result').length;
  if (results === items.length) return '';
  const notes: string[] = [];
  if (agentsWaiting > 0 && agentsWaiting !== items.length) {
    notes.push(`${agentsWaiting} ${agentsWaiting === 1 ? 'agent' : 'agents'}`);
  }
  if (results > 0) notes.push(`${results} to review`);
  return notes.join(' · ');
}

/**
 * What the Chief's panel opens itself for, read from the registry alone (so
 * it costs nothing per chat): each agent mid-turn, each with requests open,
 * each whose last turn failed.
 */
export function teamSigns(agents: readonly Agent[]): Map<string, string> {
  const live = new Map<string, string>();
  for (const a of agents) {
    if (a.hidden) continue;
    const working = a.status.state === 'working' && !a.takeover;
    const failed = a.status.state === 'idle' && a.failure && a.failure.kind !== 'usage_limit';
    const asks = a.pendingApprovals ?? 0;
    if (working) live.set(`work:${a.id}`, String(a.status.work?.startedAt ?? a.status.since ?? 0));
    if (asks > 0) live.set(`asks:${a.id}`, String(asks));
    if (failed) live.set(`failed:${a.id}`, '1');
  }
  return live;
}

/**
 * How many of `live` are new since `seen`: a turn that started, an agent
 * with more requests than before, a fresh failure. One going away is not.
 */
export function teamArrivals(seen: ReadonlyMap<string, string>, live: ReadonlyMap<string, string>) {
  let fresh = 0;
  for (const [key, value] of live) {
    const was = seen.get(key);
    if (key.startsWith('asks:') ? Number(value) > Number(was ?? 0) : was !== value) fresh += 1;
  }
  return fresh;
}

export { needsYouCount, teamLine, workingCount };
