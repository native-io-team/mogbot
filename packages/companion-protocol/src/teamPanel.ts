/**
 * The Activity panel's Now and Done, as plain lists, for the desk
 * (`src/lib/teamPanel.ts`, `AgentActivity.tsx`) and the phone
 * (`mobile/src/components/ActivityPane.tsx`): one order, one cap and one set
 * of words on both. Nothing here is worked out that the Mac didn't say:
 * "now" is a running turn the registry reports, "done" is a finished turn
 * kept under a line of the chat.
 *
 * Structural types, so the desk's own `Agent` and `AgentMessage` and the
 * phone's fit without either importing the other's.
 */

/** Done shows this many lines, then "Earlier today". */
export const DONE_ROWS = 3;

/** A panel with a live turn that hasn't taken a step. */
export const NO_STEPS_YET = 'No steps yet. They appear here as it works.';
/** An agent's panel with nothing in it. */
export const NOTHING_TO_SHOW_YET = 'Nothing to show yet. Its steps appear here as it works.';
/** The team's panel with nothing in it. */
export const TEAM_QUIET = 'Nothing needs you, and nobody is working.';
/** A finished turn whose steps the Mac has let go of. */
export const STEPS_NOT_KEPT = 'Its steps are no longer kept.';
/** What a capped Done holds back. */
export const EARLIER_TODAY = 'Earlier today';

/** The first `max` characters on one line, cut at a word, with an ellipsis. */
export function cut(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  const head = one.slice(0, max - 1);
  const space = head.lastIndexOf(' ');
  return `${(space > max / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

/** "40s", "6 min", "1 h 20 min". Under a second rounds up: it did take time. */
export function formatWorked(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** What a turn's counts are read from. */
export interface PanelWork {
  startedAt: number;
  endedAt?: number | null;
  stepCount: number;
  fileCount: number;
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** The parts of the folded line after the time, in order: "5 steps", "edited 1 file". */
export function workCountParts(work: Pick<PanelWork, 'stepCount' | 'fileCount'>): string[] {
  const parts = [plural(work.stepCount, 'step')];
  if (work.fileCount > 0) parts.push(`edited ${plural(work.fileCount, 'file')}`);
  return parts;
}

/**
 * The folded line under a finished turn's last message: "Worked 6 min · 23
 * steps · edited 2 files". A turn whose end wasn't recorded says nothing
 * about its length rather than guessing one.
 */
export function workSummary(work: PanelWork): string {
  const parts = workCountParts(work);
  if (work.endedAt != null && work.endedAt >= work.startedAt) {
    parts.unshift(`Worked ${formatWorked(work.endedAt - work.startedAt)}`);
  } else {
    parts[0] = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  }
  return parts.join(' · ');
}

/** An agent, as far as Now and Done read it. */
export interface PanelAgent<W extends PanelWork = PanelWork> {
  id: string;
  hidden?: boolean;
  isMain?: boolean;
  takeover?: unknown;
  status: { state: string; since?: number | null; work?: W };
}

/** A line of a chat, as far as Done reads it. */
export interface PanelLine<W extends PanelWork = PanelWork> {
  id: string;
  kind: string;
  ts: number;
  text: string;
  conversation?: string;
  stopped?: unknown;
  failure?: unknown;
  result?: { title: string } | null;
  work?: W;
}

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

const firstLine = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean) ?? '';

export interface NowRow<A extends PanelAgent = PanelAgent> {
  agent: A;
  work: A['status']['work'];
  /** When its turn began, when the Mac said. */
  since: number | undefined;
}

/** One row per agent mid-turn, the longest-running first. The Chief counts like anyone. */
export function nowRows<A extends PanelAgent>(agents: readonly A[]): NowRow<A>[] {
  return agents
    .filter((a) => !a.hidden && a.status.state === 'working' && !a.takeover)
    .map((agent) => ({
      agent,
      work: agent.status.work,
      since: agent.status.work?.startedAt ?? agent.status.since ?? undefined,
    }))
    .sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity));
}

export interface DoneRow<A extends PanelAgent = PanelAgent, M extends PanelLine = PanelLine> {
  agent: A;
  message: M;
  text: string;
  ts: number;
  /** It failed or was stopped: marked with the icon. */
  bad: boolean;
}

/** A finished turn, in one line: its result's title, else what it said first. */
function doneText(m: PanelLine): string {
  if (m.result) return m.result.title;
  if (m.stopped) return firstLine(m.text) ? cut(firstLine(m.text), 72) : 'Stopped';
  return cut(firstLine(m.text), 72) || workSummary(m.work!);
}

const turnBad = (m: PanelLine) => m.kind === 'error' || Boolean(m.failure) || Boolean(m.stopped);

/** The lines that end a turn finished today, newest first. */
export function turnsToday<M extends PanelLine>(lines: readonly M[], now: number): M[] {
  return lines
    .filter((m) => m.work?.endedAt != null && sameDay(m.work.endedAt, now))
    .sort((a, b) => b.work!.endedAt! - a.work!.endedAt!);
}

/**
 * The team's Done: each agent's latest finished turn today, newest first.
 * One whose result still waits under Needs you is there, not here.
 */
export function teamDone<A extends PanelAgent, M extends PanelLine>(
  agents: readonly A[],
  lines: Record<string, readonly M[] | undefined>,
  now: number,
  /** Lines already listed under Needs you (a result waiting to be looked at). */
  waiting: ReadonlySet<string> = new Set()
): DoneRow<A, M>[] {
  const rows: DoneRow<A, M>[] = [];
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

export interface TurnRow<M extends PanelLine = PanelLine> {
  message: M;
  work: NonNullable<M['work']>;
  /** "Worked 4 min · 37 steps". */
  label: string;
  /** What the turn was about, when the chat says: its result, else what was asked. */
  title: string | null;
  /** The result the turn made, wherever in the turn its line is. */
  result: M['result'];
  /** "4 min", beside a title. */
  took: string;
  bad: boolean;
}

const sameChat = (a: PanelLine, b: PanelLine) => (a.conversation ?? '') === (b.conversation ?? '');

/** The result a turn made: on its last line, or shared while it ran. */
function turnResult<M extends PanelLine>(lines: readonly M[], end: M): M['result'] {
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
function turnAsk<M extends PanelLine>(lines: readonly M[], end: M): string | null {
  const before = lines.filter((l) => sameChat(l, end) && l.ts <= end.work!.startedAt);
  const last = before[before.length - 1];
  const said = last?.kind === 'user' ? firstLine(last.text) : '';
  return said ? cut(said, 48) : null;
}

/** One finished turn as its Done row, from the line it is kept under. */
export function turnRow<M extends PanelLine>(lines: readonly M[], message: M): TurnRow<M> {
  const work = message.work! as NonNullable<M['work']>;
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
}

/** One agent's Done: its turns finished today, newest first, less the one running. */
export function agentDone<M extends PanelLine>(lines: readonly M[], now: number): TurnRow<M>[] {
  return turnsToday(lines, now).map((message) => turnRow(lines, message));
}

/** The first `cap` rows, and how many are behind the fold. */
export function capped<T>(rows: readonly T[], cap: number, all: boolean) {
  const shown = all ? rows : rows.slice(0, cap);
  return { shown, more: rows.length - shown.length };
}

/** Needs you: one open card, then this many rows, then "Show N more". */
export const NEEDS_ROWS = 2;

/** The open card, the rows under it, and how many are behind "N more". */
export function needsLayout<I extends { key: string }>(
  items: readonly I[],
  openKey: string | null,
  all: boolean
): { open: I | null; position: number; rows: I[]; more: number } {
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

/** "Show 3 more": what the capped rows hold back. */
export const showMore = (n: number): string => `Show ${n} more`;
