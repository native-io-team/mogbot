/**
 * Words for a turn's timeline (`agents::work` in Rust): the folded line
 * under a reply ("Worked 6 min · 23 steps · edited 2 files") and the times
 * beside each step. Only what the backend observed: a part with nothing
 * behind it (no files edited, no steps) is left out, never shown as zero.
 *
 * @module lib/agentWork
 */

import type { TurnWork, WorkStep } from './agents';
import {
  formatWorked,
  workCountParts,
  workSummary,
} from '../../packages/companion-protocol/src/teamPanel';

/** "40s", "6 min", "1 h 20 min" and the folded line: the phone's words too. */
export { formatWorked, workSummary };

/** Beside the working line while it runs: "5 steps · edited 1 file". */
export function liveSummary(work: TurnWork): string {
  return workCountParts(work).join(' · ');
}

/** How far into the turn a step came: "0:12", "14:05", "1:02:03". */
export function stepOffset(step: WorkStep, startedAt: number): string {
  const total = Math.max(0, Math.floor((step.at - startedAt) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * The steps to list above the working line. The newest is left out only
 * when the working line is saying it — its call is still running and the
 * line shows that call's words — so it's never shown twice, and never
 * hidden when the line is blank or says something else (after an approval,
 * "Waiting for your OK", "Reconnecting").
 */
export function liveSteps(work: TurnWork, activity: string | null | undefined): WorkStep[] {
  const shownByLine = work.doing != null && activity != null && activity === work.doing;
  return shownByLine ? work.steps.slice(0, -1) : work.steps;
}

/** Steps seen but no longer kept (the backend keeps the newest). */
export function earlierSteps(work: TurnWork): number {
  return Math.max(0, work.stepCount - work.steps.length);
}
