/**
 * The Chief's "can't make it" card (`agents/deadline_ask.rs`), worded once
 * for the desk and the phone: a goal whose time the user gave can't be hit
 * even after the Chief re-planned, with the ways out as buttons. Each
 * button's label is what pressing it says; it goes to the Mac as the
 * option's index (`choice`), and the Mac acts on it at once.
 *
 * Pure, and only what the Mac serves.
 */

/** Mirrors `deadline_ask::Act`. */
export type DeadlineAct =
  | { kind: 'use_more'; amount: string }
  | { kind: 'cut'; scope: string; total: number }
  | { kind: 'move'; at: number }
  | { kind: 'hold' };

/** Mirrors `deadline_ask::Choice`. */
export interface DeadlineChoice {
  label: string;
  act: DeadlineAct;
}

/** Mirrors `deadline_ask::Ask`, on an approval card. */
export interface DeadlineAsk {
  owner: { id: string; name: string };
  taskId: string;
  title: string;
  /** Leads with the number, then the Chief's reason. */
  text: string;
  options: DeadlineChoice[];
}

/** The card's one line once answered: the pick, in its own words. */
export function deadlineOutcome(status: string, choice: string | undefined): string | null {
  if (status === 'allowed' && choice) return `You chose: ${choice}`;
  return null;
}
