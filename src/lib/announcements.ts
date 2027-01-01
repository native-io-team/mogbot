/**
 * A one-time note from us in the Chief's chat, shown once after an update
 * (`components/agents/ChiefAnnouncement`). The words are data: the next one
 * is a new entry with a new id, never new JSX.
 *
 * Answered state is this window's storage, keyed by the announcement's id:
 * losing it costs one more showing, never a wrong state. ⌘K "What changed
 * with agents" shows it again.
 *
 * @module lib/announcements
 */

import { useSyncExternalStore } from 'react';

export type AnnouncementAction = 'ok' | 'feedback';

export interface Announcement {
  /** Stable, dated id; a new announcement gets a new one. */
  id: string;
  title: string;
  /** At most three short lines. */
  lines: readonly string[];
  /** Button labels: putting it away, and feedback. */
  buttons: Readonly<Record<AnnouncementAction, string>>;
  /**
   * Put in the Chief's message box (never sent) by "Send feedback" when this
   * build has no issue form but can send reports: it leads the Chief to its
   * `report_problem` tool, whose card shows the exact text before it goes.
   */
  feedbackStarter: string;
  /** The ⌘K command that shows it again. */
  commandTitle: string;
}

/** The current one. Every word the owner may edit is here. */
export const ANNOUNCEMENT: Announcement = {
  id: '2026-12-one-agent',
  title: 'What changed with your agents',
  lines: [
    'Open Needs you to see requests waiting for your decision.',
    'Each agent now keeps its own to-do list. Old to-dos won’t restart automatically.',
    'Review old to-dos in each chat and tell the agent which ones to resume.',
  ],
  buttons: {
    ok: 'Got it',
    feedback: 'Send feedback',
  },
  feedbackStarter: 'Report this problem to the people who make the app: ',
  commandTitle: 'What changed with agents',
};

/**
 * How "Send feedback" reaches us in this build: the bug report form when
 * brand.json names an issue repo, else the Chief's `report_problem` (to
 * `links.errorReports`), else not at all (no button, never a dead one).
 */
export type FeedbackRoute = 'form' | 'chief' | null;

export function feedbackRoute(links: {
  issueRepo: string | null;
  errorReports: string | null;
}): FeedbackRoute {
  if (links.issueRepo) return 'form';
  if (links.errorReports) return 'chief';
  return null;
}

/** Storage key prefix; the harness writes the full key out (`resetStorage.ts`). */
export const ANNOUNCEMENT_KEY_PREFIX = 'shipstudio.announcement.';
export const announcementKey = (id: string) => `${ANNOUNCEMENT_KEY_PREFIX}${id}`;

const listeners = new Set<() => void>();
/** Answered in this window's life: the phone offer waits for the next launch. */
let answeredThisLaunch = false;

/** Whether an announcement was answered since launch (one card after another reads as a pitch). */
export function announcementAnsweredThisLaunch(): boolean {
  return answeredThisLaunch;
}
const changed = () => listeners.forEach((l) => l());

function read(id: string): string | null {
  try {
    return window.localStorage.getItem(announcementKey(id));
  } catch {
    return null;
  }
}

export function announcementAnswered(id: string): boolean {
  return read(id) !== null;
}

/** Either answer puts it away for good. */
export function answerAnnouncement(id: string, how: AnnouncementAction): void {
  try {
    window.localStorage.setItem(announcementKey(id), how);
  } catch {
    // Storage blocked: it may show once more; ⌘K has it either way.
  }
  answeredThisLaunch = true;
  changed();
}

/** ⌘K: show it again in the Chief's chat. */
export function showAnnouncementAgain(id: string): void {
  try {
    window.localStorage.removeItem(announcementKey(id));
  } catch {
    // Storage blocked: nothing was stored, so it is already unanswered.
  }
  changed();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether `id` is still waiting for an answer, live across answers and ⌘K. */
export function useAnnouncementPending(id: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !announcementAnswered(id),
    () => false
  );
}
