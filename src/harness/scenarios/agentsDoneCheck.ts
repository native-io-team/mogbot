/**
 * "Done means" under the reply (`agents/done_status.rs`): the line the Mac
 * writes for an ask, Running while the turn runs and Claimed once it
 * finished, never Verified. A "thanks" gets no line. Capture each with
 * `--theme light` and `--theme dark`, at 1440 and 800.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, agent, msg, overview } from './agents';

const ID = 'chief';
const TEAM = [
  agent(ID, 'Chief of Staff', { color: 'green', minutesAgo: 1, preview: 'Here they are.' }),
];

const BEFORE = [
  msg('user', 'Did the new Catch up pictures come through?', 30, { agentId: ID, id: 'b1' }),
  msg('agent', 'Designer sent three on Tuesday: the card, the list and the empty state.', 29, {
    agentId: ID,
    id: 'b2',
  }),
];

const ASK_TEXT = 'Send me the design pictures again, please.';
const CHECK = 'The three Catch up pictures from Tuesday, sent here in chat';

const ask = (state: 'running' | 'claimed') =>
  msg('user', ASK_TEXT, 12, { agentId: ID, id: 'ask', doneCheck: { text: CHECK, state } });

const ON_IT = msg('agent', 'On it. Pulling the three pictures from Tuesday’s folder.', 11, {
  agentId: ID,
  id: 'r1',
});
const DONE = msg(
  'agent',
  'Here they are again: the card, the list and the empty state, attached in the next message.',
  10,
  { agentId: ID, id: 'r2' }
);
const THANKS = msg('user', 'thanks!', 6, { agentId: ID, id: 'thanks' });
const WELCOME = msg('agent', 'Anytime.', 5, { agentId: ID, id: 'r3' });

const scenario = (
  id: string,
  title: string,
  looksRightWhen: string,
  lines: ReturnType<typeof msg>[],
  width = 1440
): Scenario => ({
  id: `agents-done-check-${id}`,
  title: `Agents — done means: ${title}`,
  looksRightWhen,
  requires: '.agent-done-check',
  openSelector: AGENTS_TAB,
  viewport: { width, height: 760 },
  commands: {
    agents_overview: overview(TEAM),
    agents_messages: () => lines,
  },
  steps: [{ click: `[data-agent-id="${ID}"]` }],
});

const CLAIMED =
  'Under the second reply, on its text edge, one quiet muted line: “Done means: The three Catch up pictures from Tuesday, sent here in chat” and a small outlined “Claimed” tag inline at its end. Not under the first reply. No accent colour. “thanks!” and its reply have no line.';

export const agentsDoneCheckScenarios: Scenario[] = [
  scenario('claimed', 'answered, Claimed', CLAIMED, [
    ...BEFORE,
    ask('claimed'),
    ON_IT,
    DONE,
    THANKS,
    WELCOME,
  ]),
  scenario(
    'claimed-800',
    'answered, Claimed, at 800',
    `${CLAIMED} At 800 the line may wrap; the tag stays at the end of the words, never alone on a line.`,
    [...BEFORE, ask('claimed'), ON_IT, DONE, THANKS, WELCOME],
    800
  ),
  scenario(
    'running',
    'still running',
    'Under “On it…”, the same muted line with no tag: the turn is still running.',
    [...BEFORE, ask('running'), ON_IT]
  ),
];
