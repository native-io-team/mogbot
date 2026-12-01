/**
 * The deadline cards (`agents/deadline.rs`): the user gives a time, the app
 * notes it, and at a quarter of the time left and at the deadline posts where
 * it stands with no turn: done or not done, the agent's own honest time (or
 * that there is none yet), and Keep going / Done / Stop. Three states in the
 * Chief's chat, then the chat narrow. Fictional throughout.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, TEAM, msg, now, overview, status } from './agents';

// The scenario's clock: the user said "by 5pm", so 5:00 PM is minute 0 and
// every other time is read from it, whatever the fixture's own clock says.
const FIVE_PM = new Date(now).setHours(17, 0, 0, 0);
const clock = (minutesFromFive: number) =>
  new Date(FIVE_PM + minutesFromFive * 60_000).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });

const TITLE = 'Maverick: match the prototype';

// Keep going carries the projected time on its label, and sends exactly that:
// a reply the user never saw would not be their word, so it couldn't move it.
const keepGoing = (at: string | null) =>
  at
    ? { label: `Keep going, by ${at}`, reply: `Keep going, by ${at}`, recommended: true }
    : { label: 'Keep going', reply: `Keep going on “${TITLE}”.`, recommended: true };

const card = (text: string, keepAt: string | null, minutesAgo: number, id: string) =>
  msg('agent', text, minutesAgo, {
    id,
    blocks: {
      v: 1,
      intro: text,
      items: [
        {
          kind: 'choices',
          summary: '',
          bare: true,
          options: [
            keepGoing(keepAt),
            { label: 'Done', reply: `“${TITLE}” is done; close it.` },
            { label: 'Stop', reply: `Stop “${TITLE}”; drop it.` },
          ],
        },
      ],
    },
  });

const ASK = [
  msg('user', 'Get Maverick matching the prototype by 5pm.', 120),
  msg(
    'note',
    `Deadline noted: ${clock(0)} for “${TITLE}”. The app checks the pace at 10%, 25% and halfway, and posts where it stands with a quarter of the time left and at the deadline.`,
    119
  ),
];

const UNIT = 'screens matching the prototype';

const WARN = card(
  `Screens matching the prototype: 1 of 27. “${TITLE}” is due ${clock(0)} (30 min left). Not done yet. 26 left of 27 ${UNIT}; no rate measured yet, so no time. Count again by ${clock(40)}.`,
  null,
  30,
  'm-warn'
);

const BASIS = `24 left of 27 ${UNIT}, 1.5 per hour closed over the last 2h 00m, so about 16 h.`;

const MISS = card(
  `Screens matching the prototype: 3 of 27. “${TITLE}” won’t make ${clock(0)}. Honest time: ${clock(16 * 60)}. Basis: ${BASIS}`,
  clock(16 * 60),
  20,
  'm-miss'
);

// The user pressed “Keep going, by …” on the won't-make card: their word moves it.
const KEPT = msg('user', `Keep going, by ${clock(16 * 60)}`, 16, { id: 'm-kept' });

const MOVED = msg(
  'note',
  `Time moved on “${TITLE}”: was ${clock(0)}, now ${clock(16 * 60)}. Why: you gave a new time.`,
  15,
  { id: 'm-moved' }
);

const DUE = card(
  `Screens matching the prototype: 4 of 27. “${TITLE}” was due ${clock(0)}. Not done. Honest time: ${clock(14 * 60)}. Basis: 23 left of 27 ${UNIT}, 1.6 per hour closed over the last 3h 00m, so about 14 h.`,
  clock(14 * 60),
  1,
  'm-due'
);

// 10% into the time: the counted pace misses. The user's time stays the
// target; the card says so against it, and the Chief acts as a manager.
const EARLY = card(
  `Screens matching the prototype: 3 of 27. Off pace for ${clock(0)}: projected ${clock(4 * 60)} (24 left of 27, 6 per hour over the last 1h 00m). “${TITLE}”, 10% into its time; the Chief is on it.`,
  clock(4 * 60),
  14,
  'm-early'
);

const MANAGER = msg(
  'agent',
  `Screens matching the prototype: 3 of 27, 6 an hour, projected ${clock(4 * 60)} against ${clock(0)}. The slow part is the settings screens. I put a second agent on the account screens (different files) and cut the print styles; the goal doesn’t need them. That makes it about 12 an hour, projected ${clock(-10)}. The 25% check will show it.`,
  12,
  { id: 'm-manager' }
);

// 25% into the time and on pace: one quiet line, no card, no turn.
const ON_PACE = msg(
  'note',
  `Screens matching the prototype: 15 of 27. “${TITLE}” is 25% into its time. On pace for ${clock(-42)}, inside the deadline. Basis: 12 left of 27 ${UNIT}, 15 per hour closed over the last 30 min, so about 48 min.`,
  10,
  { id: 'm-on-pace' }
);

const chat = (extra: unknown[]) => [...ASK, ...extra];

const commands = (extra: unknown[]) => ({
  agents_overview: overview(TEAM.map((a) => ({ ...a, status: status('idle') }))),
  agents_messages: () => chat(extra),
  agents_send: () => null,
});

const LOOKS =
  'The Chief’s chat: the user’s ask, a quiet “Deadline noted” line, then the app’s card as one calm block: the sentence leading with the number asked for (1 of 27), then due time, Not done, and a time only with its basis (count, rate, sum) or that it isn’t sized yet and three plain buttons (no heading, no Other row), Keep going (with the projected time on it when there is one, “Keep going, by 9:00 PM”), Done, Stop. Nothing is accent-coloured except the recommended Keep going; a miss reads as plain words, not an alarm.';

const NARROW = { width: 760, height: 1100 };
const WIDE = { width: 1280, height: 1100 };

const one = (
  id: string,
  title: string,
  extra: unknown[],
  viewport = WIDE,
  requires = '.agent-blocks'
): Scenario => ({
  id,
  title,
  looksRightWhen: LOOKS,
  requires,
  openSelector: AGENTS_TAB,
  steps: [{ click: '[data-agent-id="chief"]' }],
  viewport,
  commands: commands(extra),
});

export const agentsDeadlineCardScenarios: Scenario[] = [
  one('agents-deadline-warn', 'Agents — deadline card at 25% left, no new time yet', [WARN]),
  one(
    'agents-deadline-early-miss',
    'Agents — 10% check: off pace against the user’s time, the Chief re-plans',
    [EARLY, MANAGER]
  ),
  one(
    'agents-deadline-on-pace',
    'Agents — 25% check on pace: one quiet line, no turn',
    [ON_PACE],
    WIDE,
    '.agent-chat'
  ),
  one('agents-deadline-miss', 'Agents — deadline card: won’t make it, honest time', [WARN, MISS]),
  one('agents-deadline-moved', 'Agents — the user’s Keep going moves the time: old, new and why', [
    MISS,
    KEPT,
    MOVED,
  ]),
  one('agents-deadline-due', 'Agents — deadline card at the deadline', [MISS, KEPT, MOVED, DUE]),
  one(
    'agents-deadline-due-narrow',
    'Agents — deadline card at the deadline, narrow window',
    [MISS, KEPT, MOVED, DUE],
    NARROW
  ),
];
