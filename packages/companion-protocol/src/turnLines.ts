/**
 * What belongs to a turn's steps rather than to the chat (desk and phone
 * alike), so the conversation is what was asked and what came back:
 *
 * - **Remarks on the way** ("Let me check the footer…"): `turnChatter`.
 * - **What it sent a teammate mid-turn** ("Messaged Voice"): `turnPeerLines`.
 *   Bookkeeping for that turn. Only what it *sent*: a message from a
 *   teammate is what a turn answers and stays in the chat, as does anything
 *   with a card or a result on it, a room's lines and an import
 *   conversation's lines. Nothing here is the only sign of work waiting on
 *   the user.
 *
 * `turnSideLines` is both, ready for a step list: what to leave out of the
 * chat, and the lines to place among a turn's steps by time (`withSaid`).
 * A display grouping only: the log keeps every line as it was written.
 *
 * @module turnLines
 */

import { turnChatter, type ChatterLine } from './chatter';
import type { TurnWork } from './model';

/** A peer id an outside assistant's import conversation is logged under. */
const CONNECTOR_PEER = 'connector:';

/** The fields of a chat line these rules read. */
export interface TurnLine extends ChatterLine {
  peer?: { id: string; name?: string } | null;
}

/** A line this agent sent a teammate, with nothing on it the user must act on. */
export function sentInTurn(line: TurnLine): boolean {
  return (
    line.kind === 'sent_to_agent' &&
    !line.peer?.id.startsWith(CONNECTOR_PEER) &&
    !line.approval &&
    !line.result &&
    !line.room
  );
}

export interface TurnLines<L> {
  /** Lines to leave out of the chat. */
  hidden: Set<string>;
  /** A finished turn's lines, oldest first, by the id of the line its "Worked …" is under. */
  byAnchor: Map<string, L[]>;
  /** The running turn's, oldest first. */
  live: L[];
}

/**
 * The lines an agent sent teammates during a turn that has steps (`lines`
 * oldest first; `runningFrom` is when the turn in flight began, null when
 * none is). `keep` is never moved (a line the chat was asked to jump to).
 */
export function turnPeerLines<L extends TurnLine>(
  lines: L[],
  runningFrom: number | null,
  keep?: string | null
): TurnLines<L> {
  const out: TurnLines<L> = { hidden: new Set(), byAnchor: new Map(), live: [] };
  const take = (line: L, into: L[]) => {
    if (line.id === keep || out.hidden.has(line.id) || !sentInTurn(line)) return;
    out.hidden.add(line.id);
    into.push(line);
  };
  // Walk back only through this turn in chronological logs. If the clock
  // went backwards, retain the full search and original message order.
  const ordered = lines.every((line, i) => i === 0 || lines[i - 1].ts <= line.ts);
  lines.forEach((anchor, i) => {
    const work = anchor.work;
    if (!work || work.endedAt == null || work.stepCount === 0) return;
    const moved: L[] = [];
    let first = 0;
    if (ordered) {
      first = i;
      while (first > 0 && lines[first - 1].ts >= work.startedAt) first--;
    }
    for (let j = first; j < i; j++) {
      const line = lines[j];
      if (line.ts >= work.startedAt && line.ts <= work.endedAt) take(line, moved);
    }
    if (moved.length > 0) out.byAnchor.set(anchor.id, moved);
  });
  if (runningFrom !== null) {
    for (const line of lines) if (line.ts >= runningFrom) take(line, out.live);
  }
  return out;
}

const byTime = <L extends TurnLine>(a: L, b: L) => a.ts - b.ts;

/**
 * Remarks on the way and lines sent to teammates, together. `running` is the
 * turn in flight (`status.work` while the agent isn't idle).
 */
export function turnSideLines<L extends TurnLine>(
  lines: L[],
  running?: TurnWork | null,
  keep?: string | null
): TurnLines<L> {
  const live = running && running.endedAt === undefined ? running : null;
  const said = turnChatter(lines, live, keep);
  const sent = turnPeerLines(lines, live ? live.startedAt : null, keep);
  const byAnchor = new Map(said.byAnchor);
  for (const [anchor, moved] of sent.byAnchor) {
    byAnchor.set(anchor, [...(byAnchor.get(anchor) ?? []), ...moved].sort(byTime));
  }
  return {
    hidden: new Set([...said.hidden, ...sent.hidden]),
    byAnchor,
    live: [...said.live, ...sent.live].sort(byTime),
  };
}

/**
 * Steps and the lines said among them, oldest first: a line said at a
 * step's moment comes before it.
 */
export function withSaid<S extends { at: number }, L extends { ts: number }>(
  steps: S[],
  said: L[]
): ({ step: S; index: number } | { line: L })[] {
  const rows: ({ step: S; index: number } | { line: L })[] = [];
  let j = 0;
  steps.forEach((step, index) => {
    while (j < said.length && said[j].ts <= step.at) rows.push({ line: said[j++] });
    rows.push({ step, index });
  });
  while (j < said.length) rows.push({ line: said[j++] });
  return rows;
}

/** A step as [`foldRuns`] reads it. */
interface RunStep {
  kind: string;
  label: string;
  outcome?: unknown;
  agentId?: string;
}

/**
 * Neighbouring steps that read the same, as one row with a count: "Took a
 * screenshot ×4". Display only, and the one way a run of steps is folded
 * (desk and phone): the steps are all still there and a run opens to each
 * with its own time. Only steps that simply went through fold: one that
 * failed or was declined, one that asked a teammate, and any `apart` says
 * (a teammate's steps hang under it) stay rows of their own. Something said
 * between two steps keeps them apart.
 */
export function foldRuns<S extends RunStep, L>(
  rows: ({ step: S; index: number } | { line: L })[],
  apart: (index: number) => boolean = () => false
): ({ step: S; index: number } | { line: L } | { run: { step: S; index: number }[] })[] {
  const out: ({ step: S; index: number } | { line: L } | { run: { step: S; index: number }[] })[] =
    [];
  const plain = (r: { step: S; index: number }) =>
    !r.step.outcome && !r.step.agentId && !apart(r.index);
  for (const row of rows) {
    const last = out[out.length - 1];
    if ('line' in row || !plain(row) || !last || 'line' in last) {
      out.push(row);
      continue;
    }
    const before = 'run' in last ? last.run[0] : last;
    const same =
      plain(before) && before.step.label === row.step.label && before.step.kind === row.step.kind;
    if (!same) out.push(row);
    else if ('run' in last) last.run.push(row);
    else out[out.length - 1] = { run: [last, row] };
  }
  return out;
}
