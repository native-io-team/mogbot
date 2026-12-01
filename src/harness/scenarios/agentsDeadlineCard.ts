/**
 * The deadline cards (`agents/deadline.rs`): the user gives a time, the app
 * notes it, and at a quarter of the time left and at the deadline posts where
 * it stands with no turn: done or not done, the agent's own honest time (or
 * that there is none yet), and Keep going / Done / Stop. Three states in the
 * Chief's chat, then the chat narrow. Fictional throughout.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, TEAM, msg, now, overview, status } from './agents';

const clock = (minutesFromNow: number) =>
  new Date(now + minutesFromNow * 60_000).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });

const TITLE = 'Maverick: match the prototype';

const card = (text: string, honestReply: string, minutesAgo: number, id: string) =>
  msg('agent', text, minutesAgo, {
    id,
    blocks: {
      v: 1,
      intro: text,
      items: [
        {
          kind: 'choices',
          summary: '',
          question: 'What now?',
          options: [
            { label: 'Keep going', reply: honestReply, recommended: true },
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
    `Deadline noted: ${clock(0)} for “${TITLE}”. The app will post where it stands at a quarter of the time left and at the deadline.`,
    119
  ),
];

const UNIT = 'screens matching the prototype';

const WARN = card(
  `Screens matching the prototype: 1 of 27. “${TITLE}” is due ${clock(0)} (30 min left). Not done yet. 26 ${UNIT} open; no rate measured yet, so no time. Count again by ${clock(40)}.`,
  `Keep going on “${TITLE}”.`,
  30,
  'm-warn'
);

const BASIS = `24 ${UNIT} open, 1.5 per hour closed over the last 2h 00m, so about 16 h.`;

const MISS = card(
  `Screens matching the prototype: 3 of 27. “${TITLE}” won’t make ${clock(0)}. Honest time: ${clock(16 * 60)}. Basis: ${BASIS}`,
  `Keep going on “${TITLE}”, by ${clock(16 * 60)}.`,
  20,
  'm-miss'
);

const MOVED = msg(
  'agent',
  `Time moved on “${TITLE}”: was ${clock(0)}, now ${clock(16 * 60)}. Why: the 122 rows were only counted at 11:49 PM, after the first time was given.`,
  15,
  { id: 'm-moved' }
);

const DUE = card(
  `Screens matching the prototype: 4 of 27. “${TITLE}” was due ${clock(0)}. Not done. Honest time: ${clock(14 * 60)}. Basis: 23 ${UNIT} open, 1.6 per hour closed over the last 3h 00m, so about 14 h.`,
  `Keep going on “${TITLE}”, by ${clock(14 * 60)}.`,
  1,
  'm-due'
);

const chat = (extra: unknown[]) => [...ASK, ...extra];

const commands = (extra: unknown[]) => ({
  agents_overview: overview(TEAM.map((a) => ({ ...a, status: status('idle') }))),
  agents_messages: () => chat(extra),
  agents_send: () => null,
});

const LOOKS =
  'The Chief’s chat: the user’s ask, a quiet “Deadline noted” line, then the app’s card as one calm block: the sentence leading with the number asked for (1 of 27), then due time, Not done, and a time only with its basis (count, rate, sum) or that it isn’t sized yet and three buttons, Keep going, Done, Stop. Nothing is accent-coloured except the recommended Keep going; a miss reads as plain words, not an alarm.';

const NARROW = { width: 760, height: 1100 };
const WIDE = { width: 1280, height: 1100 };

const one = (id: string, title: string, extra: unknown[], viewport = WIDE): Scenario => ({
  id,
  title,
  looksRightWhen: LOOKS,
  requires: '.agent-blocks',
  openSelector: AGENTS_TAB,
  steps: [{ click: '[data-agent-id="chief"]' }],
  viewport,
  commands: commands(extra),
});

export const agentsDeadlineCardScenarios: Scenario[] = [
  one('agents-deadline-warn', 'Agents — deadline card at 25% left, no new time yet', [WARN]),
  one('agents-deadline-miss', 'Agents — deadline card: won’t make it, honest time', [WARN, MISS]),
  one('agents-deadline-moved', 'Agents — a moved time says old, new and why', [WARN, MISS, MOVED]),
  one('agents-deadline-due', 'Agents — deadline card at the deadline', [WARN, MISS, MOVED, DUE]),
  one(
    'agents-deadline-due-narrow',
    'Agents — deadline card at the deadline, narrow window',
    [WARN, MISS, MOVED, DUE],
    NARROW
  ),
];
