/**
 * At my desk / Away (`agents::presence` on the Mac). At the desk agents never
 * open a window or take focus; away they may use the screen, and desk
 * banners wait for the user's return (phone pushes still go). A locked
 * screen is always away. Read with `agents.deskStatus`, set with
 * `agents.setDeskStatus`, and from chat with `set_presence`.
 *
 * Not to be confused with the phone's own `presence` frame (whether the
 * phone app is in front).
 */

/** What the user picked: auto follows the lock and idle time. */
export type DeskMode = 'auto' | 'desk' | 'away';

/** What holds now. */
export type DeskState = 'desk' | 'away';

/** The rules one status keeps. */
export interface DeskRules {
  /** Agents may open windows and take focus. */
  screen: boolean;
  /** Desk banners wait (approvals never do). */
  holdBanners: boolean;
  /** At the desk: the Chief's welcome back on return. */
  welcomeBack: boolean;
  /** Away: work queued for the screen runs. */
  runQueue: boolean;
  /** Away: what was held waits for the welcome back (off: one notification on return). */
  keepBatch: boolean;
}

export interface DeskStatus {
  mode: DeskMode;
  /** When a desk or away pick goes back to auto, ms since the epoch. */
  until?: number;
  /** No input for this long is away, in auto. */
  idleMinutes: number;
  desk: DeskRules;
  away: DeskRules;
  setAt: number;
  status: DeskState;
  since: number;
}

/** What `agents.setDeskStatus` takes: only what it names changes. */
export interface DeskStatusChange {
  mode?: DeskMode;
  /** null clears an end. */
  until?: number | null;
  idleMinutes?: number;
  desk?: DeskRules;
  away?: DeskRules;
}
