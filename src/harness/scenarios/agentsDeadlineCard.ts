/**
 * The deadline cards (`agents/deadline.rs`): the user gives a time, the app
 * notes it, and at a quarter of the time left and at the deadline posts where
 * it stands with no turn: done or not done, the agent's own honest time (or
 * that there is none yet), and Keep going / Done / Stop. Three states in the
 * Chief's chat, then the chat narrow. Fictional throughout.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, TEAM, msg, now, overview, status } from './agents';

// The scenario's clock, from the harness's real now: the user's time D is the
// latest 5:00 PM, and every line is posted at the moment its numbers say. A
// time is labelled from the moment its line was posted, and one on another
// day names it, as the app does (`deadline::when_label`).
const MIN = 60_000;
const fivePm = new Date(now).setHours(17, 0, 0, 0);
const D = fivePm <= now ? fivePm : fivePm - 24 * 60 * MIN;
const dayOf = (t: number) => new Date(t).setHours(0, 0, 0, 0);
const days = (t: number, from: number) => Math.round((dayOf(t) - dayOf(from)) / (24 * 60 * MIN));
const clockOnly = (t: number) =>
  new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const weekday = (t: number, form: 'short' | 'long') =>
  new Date(t).toLocaleDateString('en-US', { weekday: form });
const when = (t: number, from: number) =>
  days(t, from) === 0
    ? clockOnly(t)
    : days(t, from) === 1
      ? `tomorrow ${clockOnly(t)}`
      : `${weekday(t, 'short')} ${clockOnly(t)}`;
// What the Keep going button says and sends (`deadline::keep_at`).
const keepAt = (t: number, from: number) =>
  days(t, from) === 0
    ? `by ${clockOnly(t)}`
    : days(t, from) === 1
      ? `tomorrow by ${clockOnly(t)}`
      : `${weekday(t, 'long')} by ${clockOnly(t)}`;
const ago = (t: number) => Math.max(0, Math.round((now - t) / MIN));

const TITLE = 'Maverick: match the prototype';

// Keep going carries the projected time on its label, and sends exactly that:
// a reply the user never saw would not be their word, so it couldn't move it.
const keepGoing = (at: number | null, from: number) =>
  at
    ? {
        label: `Keep going, ${keepAt(at, from)}`,
        reply: `Keep going, ${keepAt(at, from)}`,
        recommended: true,
      }
    : { label: 'Keep going', reply: `Keep going on “${TITLE}”.`, recommended: true };

const card = (text: string, keep: number | null, at: number, id: string) =>
  msg('agent', text, ago(at), {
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
            keepGoing(keep, at),
            { label: 'Done', reply: `“${TITLE}” is done; close it.` },
            { label: 'Stop', reply: `Stop “${TITLE}”; drop it.` },
          ],
        },
      ],
    },
  });

// Four hours given: the ask is at D - 4h.
const SET = D - 240 * MIN;
const ASK = [
  msg('user', `Get Maverick matching the prototype by ${clockOnly(D)}.`, ago(SET)),
  msg(
    'note',
    `Deadline noted: ${when(D, SET)} for “${TITLE}”. The app checks the pace at 10%, 25% and halfway, and posts where it stands with a quarter of the time left and at the deadline.`,
    ago(SET + MIN)
  ),
];

const UNIT = 'screens matching the prototype';

// A quarter of the time left: 1 hour before D.
const WARN = card(
  `Screens matching the prototype: 1 of 27. “${TITLE}” is due ${when(D, D - 60 * MIN)} (1h 00m left). Not done yet. 26 left of 27 ${UNIT}; no rate measured yet, so no time. Count again by ${when(D - 20 * MIN, D - 60 * MIN)}.`,
  null,
  D - 60 * MIN,
  'm-warn'
);

// 40 min before D: 24 left at 1.5 an hour is 16 h from then.
const MISS_AT = D - 40 * MIN;
const HONEST = MISS_AT + 16 * 60 * MIN;
const MISS = card(
  `Screens matching the prototype: 3 of 27. “${TITLE}” won’t make ${when(D, MISS_AT)}. Honest time: ${when(HONEST, MISS_AT)}. Basis: 24 left of 27 ${UNIT}, 1.5 per hour closed over the last 2h 00m, so about 16 h.`,
  HONEST,
  MISS_AT,
  'm-miss'
);

// The user pressed “Keep going, …” on the won't-make card: their word moves it.
const KEPT = msg('user', `Keep going, ${keepAt(HONEST, MISS_AT)}`, ago(MISS_AT + 4 * MIN), {
  id: 'm-kept',
});

const MOVED = msg(
  'note',
  `Time moved on “${TITLE}”: was ${when(D, MISS_AT)}, now ${when(HONEST, MISS_AT)}. Why: you gave a new time.`,
  ago(MISS_AT + 5 * MIN),
  { id: 'm-moved' }
);

// At the deadline itself, with no new time given: 23 left at 1.6 an hour.
const DUE_HONEST = D + 14 * 60 * MIN + 22 * MIN;
const DUE = card(
  `Screens matching the prototype: 4 of 27. “${TITLE}” was due ${when(D, D)}. Not done. Honest time: ${when(DUE_HONEST, D)}. Basis: 23 left of 27 ${UNIT}, 1.6 per hour closed over the last 3h 00m, so about 14 h.`,
  DUE_HONEST,
  D,
  'm-due'
);

// 10% into the time (24 min): 25 left at 5 an hour is 5 h, so it misses. The
// user's time stays the target; the card says so against it, and the Chief
// acts as a manager.
const EARLY_AT = SET + 24 * MIN;
const PROJECTED = EARLY_AT + 300 * MIN;
const EARLY = card(
  `Screens matching the prototype: 2 of 27. Off pace for ${when(D, EARLY_AT)}: projected ${when(PROJECTED, EARLY_AT)} (25 left of 27, 5 per hour over the last 24 min). “${TITLE}”, 10% into its time; the Chief is on it.`,
  PROJECTED,
  EARLY_AT,
  'm-early'
);

// Two minutes later: twice the rate leaves 25 at 10 an hour, 2h 30m.
const MANAGER = msg(
  'agent',
  `Screens matching the prototype: 2 of 27, 5 an hour, projected ${when(PROJECTED, EARLY_AT)} against ${when(D, EARLY_AT)}. The slow part is the settings screens. I put a second agent on the account screens (different files) and cut the print styles; the goal doesn’t need them. That makes it about 10 an hour, projected ${when(EARLY_AT + 152 * MIN, EARLY_AT)}. The 25% check will show it.`,
  ago(EARLY_AT + 2 * MIN),
  { id: 'm-manager' }
);

// 25% into the time (1 h) and on pace: one quiet line, no card, no turn.
const ON_PACE_AT = SET + 60 * MIN;
const ON_PACE = msg(
  'note',
  `Screens matching the prototype: 15 of 27. “${TITLE}” is 25% into its time. On pace for ${when(ON_PACE_AT + 48 * MIN, ON_PACE_AT)}, inside the deadline. Basis: 12 left of 27 ${UNIT}, 15 per hour closed over the last 30 min, so about 48 min.`,
  ago(ON_PACE_AT),
  { id: 'm-on-pace' }
);

const chat = (extra: unknown[]) => [...ASK, ...extra];

const commands = (extra: unknown[]) => ({
  agents_overview: overview(TEAM.map((a) => ({ ...a, status: status('idle') }))),
  agents_messages: () => chat(extra),
  agents_send: () => null,
});

const LOOKS =
  'The Chief’s chat: the user’s ask, a quiet “Deadline noted” line, then the app’s card as one calm block: the sentence leading with the number asked for (1 of 27), then due time (a time on another day names it: “tomorrow 9:20 PM”), Not done, and a time only with its basis (count, rate, sum) or that it isn’t sized yet and three plain buttons (no heading, no Other row), Keep going (with the projected time on it when there is one, “Keep going, tomorrow by 9:20 AM”), Done, Stop. Every time adds up from the line’s own numbers. Nothing is accent-coloured except the recommended Keep going; a miss reads as plain words, not an alarm.';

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
  one('agents-deadline-due', 'Agents — deadline card at the deadline', [WARN, DUE]),
  one(
    'agents-deadline-due-narrow',
    'Agents — deadline card at the deadline, narrow window',
    [WARN, DUE],
    NARROW
  ),
];
