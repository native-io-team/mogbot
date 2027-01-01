/**
 * What an agent said on the way through a turn ("Let me check the footer…",
 * "Now I'll run the tests"), told apart from the turn's answer, so the chat
 * shows the answer and the working line (then "What it did") holds the rest.
 * A display grouping only: the log keeps every line as it was written.
 *
 * The rule, per turn (desk and phone alike):
 * - **The answer** is what the agent wrote after its last step. A turn with
 *   no steps is all answer, as before.
 * - **On the way** is a plain line of its words written at or before a later
 *   step: it is followed by more work.
 * - **Always in the chat**: a question, a wait on the user ("needs your OK"),
 *   anything with a card, a result, blocks, files, links to this Mac, a fix,
 *   a line cut off by Stop, room and peer lines. Only plain words move.
 * - **Content stays**: a draft, a list, a table or anything longer than a
 *   sentence or two is something the agent made for the user, not a remark on
 *   the way. A later line may point at it ("the shorter version is above"),
 *   so it never moves, whatever follows it.
 * - **Never silent**: a finished turn that wrote nothing after its last step
 *   keeps its newest line on the way as its answer.
 * - **Unknown is unchanged**: a turn whose last step time isn't known (an
 *   older Mac's page) moves nothing.
 *
 * @module chatter
 */

import type { TurnWork } from './model';

/** The fields of a chat line this rule reads. */
export interface ChatterLine {
  id: string;
  kind: string;
  ts: number;
  text: string;
  work?: TurnWork;
  stopped?: boolean;
  approval?: unknown;
  result?: unknown;
  decide?: unknown[];
  attachments?: unknown[];
  localLinks?: unknown[];
  blocks?: unknown;
  fix?: unknown;
  remembered?: unknown;
  room?: string;
  peer?: unknown;
  via?: unknown;
}

/** Words that put a line to the user even mid-turn (`agents/narration.rs`). */
const MUST_READ = [
  'waiting on you',
  'allow it',
  'on the card',
  'needs you',
  'need you',
  'your ok',
  'your word',
  'your pin',
];

/** The longest a remark on the way runs; past it the line is content. */
const REMARK_MAX = 240;

/**
 * A remark on the way ("Let me check the footer…"): short, one paragraph, no
 * list, heading, quote, table or code. Anything else is content the agent
 * wrote for the user (a draft, a summary) and stays in the chat.
 */
export function remark(text: string): boolean {
  const t = text.trim();
  if (t.length > REMARK_MAX) return false;
  if (/\n\s*\n/.test(t) || t.includes('```')) return false;
  return !t.split('\n').some((l) => /^\s*([-*+>#|]|\d+[.)])\s/.test(l) || /^\s*\|/.test(l));
}

/** A plain line of the agent's own words, nothing the user has to act on. */
export function movable(line: ChatterLine): boolean {
  if (line.kind !== 'agent') return false;
  if (
    line.stopped ||
    line.approval ||
    line.result ||
    line.decide?.length ||
    line.attachments?.length ||
    line.localLinks?.length ||
    line.blocks ||
    line.fix ||
    line.remembered ||
    line.room ||
    line.peer ||
    line.via
  ) {
    return false;
  }
  const text = line.text.trim();
  if (!text || text.includes('?') || !remark(text)) return false;
  const lower = text.toLowerCase().replace(/’/g, "'");
  return !MUST_READ.some((w) => lower.includes(w));
}

/** When the turn's newest step was seen, when that is known. */
export function lastStepAt(work: TurnWork): number | null {
  let at: number | null = work.lastStepAt ?? null;
  for (const step of work.steps) at = Math.max(at ?? 0, step.at);
  if (work.current) at = Math.max(at ?? 0, work.current.startedAt);
  return at;
}

export interface TurnChatter<L extends ChatterLine> {
  /** Lines to leave out of the chat. */
  hidden: Set<string>;
  /** A finished turn's lines on the way, by the id of the line its "What it did" is under. */
  byAnchor: Map<string, L[]>;
  /** The running turn's lines on the way, oldest first. */
  live: L[];
}

/**
 * Sorts a chat's lines (oldest first) into answer and on-the-way. `running`
 * is the turn in flight (`status.work`), whose lines after its last step stay
 * in the chat until another step follows them. `keep` is never moved (a line
 * the chat was asked to jump to).
 */
export function turnChatter<L extends ChatterLine>(
  lines: L[],
  running?: TurnWork | null,
  keep?: string | null
): TurnChatter<L> {
  const hidden = new Set<string>();
  const byAnchor = new Map<string, L[]>();
  const live: L[] = [];
  // Back from `from` to the turn's start: its plain lines written by its last step.
  const take = (from: number, start: number, last: number): L[] => {
    const out: L[] = [];
    for (let i = from; i >= 0; i--) {
      const line = lines[i];
      if (line.ts < start) break;
      if (line.ts > last || line.id === keep || !movable(line)) continue;
      out.unshift(line);
    }
    return out;
  };
  lines.forEach((line, i) => {
    const work = line.work;
    if (!work || work.endedAt === undefined) return;
    const last = lastStepAt(work);
    if (last === null) return;
    // The line the timeline is under is never moved: it carries "What it did".
    const moved = take(i - 1, work.startedAt, last);
    if (moved.length === 0) return;
    // Nothing written after the last step: its newest line is the answer.
    const answered =
      line.kind === 'agent' ||
      lines.slice(0, i + 1).some((l) => l.ts >= work.startedAt && l.ts > last && movable(l));
    const said = answered ? moved : moved.slice(0, -1);
    if (said.length === 0) return;
    for (const l of said) hidden.add(l.id);
    byAnchor.set(line.id, said);
  });
  if (running && running.endedAt === undefined) {
    const last = lastStepAt(running);
    if (last !== null) {
      for (const line of take(lines.length - 1, running.startedAt, last)) {
        // A finished turn's line is never the running one's.
        if (line.work) continue;
        hidden.add(line.id);
        live.push(line);
      }
    }
  }
  return { hidden, byAnchor, live };
}
