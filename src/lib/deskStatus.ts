/**
 * At my desk / Away (`agents::presence`): the desk's wrappers, words and
 * the hook every part of it reads. The same status the phone sets
 * (`agents.setDeskStatus`) and agents set from chat (`set_presence`).
 *
 * @module lib/deskStatus
 */
import { invoke } from '@tauri-apps/api/core';
import type {
  DeskMode,
  DeskRules,
  DeskStatus,
  DeskStatusChange,
} from '../../packages/companion-protocol/src/deskStatus';

export type { DeskMode, DeskRules, DeskStatus, DeskStatusChange };

/** The Mac says the status or its settings changed. */
export const DESK_EVENT = 'agents-presence-changed';

export const getDeskStatus = () => invoke<DeskStatus>('agents_desk_status');

/** One agent's work waiting on the status (`agents_away_waiting`). */
export interface AwayWaiting {
  /** Screen work it queued for when the user steps away, oldest first. */
  queued: { agentId: string; what: string; at: number }[];
  /** Its messages held for the welcome back. */
  held: number;
}

export const getAwayWaiting = (agentId: string) =>
  invoke<AwayWaiting>('agents_away_waiting', { agentId });

/** "Held for you · 4 messages". */
export function heldTitle(n: number): string {
  return `Held for you · ${n} ${n === 1 ? 'message' : 'messages'}`;
}
export const setDeskStatus = (change: DeskStatusChange) =>
  invoke<DeskStatus>('agents_set_desk_status', { change });

/** What holds now, in words. */
export function stateWord(s: Pick<DeskStatus, 'status'>): string {
  return s.status === 'away' ? 'Away' : 'At my desk';
}

/** The row's words: "At my desk", or with Auto picked "Auto · Away". */
export function statusLabel(s: Pick<DeskStatus, 'status' | 'mode'>): string {
  return s.mode === 'auto' ? `Auto · ${stateWord(s)}` : stateWord(s);
}

/** Auto's line: "Away when locked or idle 10 min". */
export function autoDetail(idleMinutes: number): string {
  return `Away when locked or idle ${idleMinutes} min`;
}

/** Auto's line in the menu, with what holds now: "… 10 min · now Away". */
export function autoMenuDetail(s: Pick<DeskStatus, 'status' | 'idleMinutes'>): string {
  return `${autoDetail(s.idleMinutes)} · now ${stateWord(s)}`;
}

/** The status row's second line, only when it says something the first doesn't. */
export function statusDetail(s: DeskStatus): string | null {
  if (s.mode === 'auto') return null;
  if (s.until) {
    const t = new Date(s.until);
    const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    return `Until ${hm}`;
  }
  return null;
}

/** The idle waits Settings offers. */
export const IDLE_CHOICES = [5, 10, 15, 30, 60] as const;
