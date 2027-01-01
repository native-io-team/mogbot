/**
 * How the capacity inventory is said (`agents.usagePlan`,
 * `agents_usage_overview`), once, for the desk's Settings and the phone's
 * Settings. Pure.
 *
 * **Readings** are what an engine reported, with when. Worded as such ("as
 * reported"), and "No reading" when there is none.
 */

import type { LocalCompute, QuotaWindow, UsageAccountLine, UsageInventory } from './model';
import {
  QUOTA_STALE_MS,
  QUOTA_WARN_PERCENT,
  readDay,
  resetDay,
  resetPhrase,
  windowName,
} from './quota';

/** One window of an account, as reported: "5-hour 38% used · refills 3:00 PM". */
export function windowLine(w: QuotaWindow, now = Date.now()): string {
  const name = windowName(w);
  const label = name.charAt(0).toUpperCase() + name.slice(1);
  const full = w.limited || (w.usedPercent ?? 0) >= 100;
  const used = full
    ? 'used up'
    : w.usedPercent === undefined
      ? 'no figure'
      : `${Math.max(0, Math.floor(w.usedPercent))}% used`;
  const reset = w.resetsAt ? ` · refills ${resetDay(w.resetsAt, now)}` : '';
  const age =
    !full && now - w.observedAt > QUOTA_STALE_MS ? ` · read ${readDay(w.observedAt, now)}` : '';
  return `${label} ${used}${reset}${age}`;
}

export type UsageTone = 'calm' | 'warning' | 'limited';

/** An account's state in a few words, only what is known. */
export function accountUsage(
  a: UsageAccountLine,
  now = Date.now()
): { text: string; tone: UsageTone } {
  if (!a.signedIn) return { text: 'Not signed in', tone: 'calm' };
  if (a.out) {
    return {
      text: a.outUntil
        ? `Out until ${resetPhrase(a.outUntil, now)}`
        : 'Out of usage · refill time not reported',
      tone: 'limited',
    };
  }
  if (a.windows.length === 0) return { text: 'No reading yet', tone: 'calm' };
  const warn = a.windows.some((w) => (w.usedPercent ?? 0) >= QUOTA_WARN_PERCENT);
  return {
    text: a.windows.map((w) => windowLine(w, now)).join(' · '),
    tone: warn ? 'warning' : 'calm',
  };
}

/** "Plus plan" from the engine's own word for it ("plus", "Max"). */
export function planLabel(plan: string): string {
  return `${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan`;
}

/** "Plus plan" when the engine said; "Next turns run here" for the next. */
export function accountTags(a: UsageAccountLine): string[] {
  const tags: string[] = [];
  if (a.plan) tags.push(planLabel(a.plan));
  if (a.next) tags.push('Next turns run here');
  return tags;
}

/** "Ollama · running · llama3.2:3b", "OpenCode · installed · 2 agents run on it". */
export function localLine(l: LocalCompute): string {
  if (l.agents !== undefined && l.agents > 0) {
    return `${l.name} · installed · ${l.agents} agent${l.agents === 1 ? ' runs' : 's run'} on it`;
  }
  if (l.running === undefined) return `${l.name} · installed`;
  if (!l.running) return `${l.name} · installed, not running`;
  if (l.models.length === 0) return `${l.name} · running`;
  const shown = l.models.slice(0, 3).join(', ');
  const more = l.models.length > 3 ? ` +${l.models.length - 3}` : '';
  return `${l.name} · running · ${shown}${more}`;
}

/**
 * The names a Mac gives an account nobody named, which describe a place,
 * not an account ("This Mac" from older Macs, "Signed in on this Mac" when
 * the engine doesn't record who). Never shown as an account's name
 * (`accountLabel`).
 */
const PLACE_NAMES = new Set(['this mac', 'signed in on this mac']);

export const isPlaceName = (name: string) => PLACE_NAMES.has(name.trim().toLowerCase());

/** One row of the phone's read-only Usage section. */
export interface UsageRow {
  key: string;
  label: string;
  value?: string;
  detail?: string;
  warning?: boolean;
}

/**
 * The phone's Usage section: other compute on the Mac. (The mode, a reset
 * near with capacity left, estimates and the list of ideas for leftover usage
 * were removed on 17 Dec 2026.)
 */
export function usageRows(inv: UsageInventory | null | undefined): UsageRow[] {
  if (!inv) return [];
  const rows: UsageRow[] = [];
  for (const l of inv.local) rows.push({ key: `local:${l.name}`, label: localLine(l) });
  return rows;
}
