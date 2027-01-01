/**
 * Asking a teammate (`runner/switchboard.rs`, `runner/handoffs.rs`): the
 * sidebar line of an agent working on a teammate's job, and the one
 * collapsed card with an agent's to-dos from before the update.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, agent, msg, overview, status } from './agents';

const OLD = {
  count: 3,
  titles: ['Send the Globex invoice', 'Book the venue for the 14th', 'Chase the bounced leads'],
};

export const agentsHandoffsScenarios: Scenario[] = [
  {
    id: 'agents-handoff-subline',
    title: 'Agents — working on a teammate’s job',
    looksRightWhen:
      'Ben’s row reads “Working on Check the build for Ana”; Cleo’s “Working on Draft the post for Ana · +1 more”; Ana’s row is her last line. No “to do” counts.',
    openSelector: AGENTS_TAB,
    requires: '.agents-list',
    clipSelector: '.workspace-sidebar',
    viewport: { width: 1100, height: 720 },
    commands: {
      agents_overview: overview([
        agent('ana', 'Ana', { color: 'green', minutesAgo: 1 }),
        agent('ben', 'Ben', {
          color: 'blue',
          minutesAgo: 1,
          status: status('working', 'Running npm test'),
          tasks: { doing: 'Check the build', toDo: 0, waits: 0, forAgent: 'Ana' },
        }),
        agent('cleo', 'Cleo', {
          color: 'orange',
          minutesAgo: 4,
          tasks: { doing: 'Draft the post', toDo: 1, waits: 0, forAgent: 'Ana' },
        }),
      ]),
      agents_messages: () => [],
    },
  },
  {
    id: 'agents-old-todos',
    title: 'Agents — to-dos from before the update',
    looksRightWhen:
      'One bar above Lead Gen’s composer (not a card in the chat): “3 to-dos from before this update”, “None of them will start again on its own.” under it, then quiet Show them and Clear and a neutral Keep in memory. The list stays folded until Show them.',
    openSelector: AGENTS_TAB,
    requires: '[data-testid="old-todos"]',
    viewport: { width: 1280, height: 860 },
    commands: {
      agents_overview: overview([agent('leadgen', 'Lead Gen', { color: 'green', minutesAgo: 3 })]),
      agents_messages: () => [msg('user', 'Morning!', 9, { agentId: 'leadgen' })],
      agents_old_todos: OLD,
    },
    steps: [{ click: '[data-agent-id="leadgen"]' }, { wait: 400 }],
  },
  {
    id: 'agents-old-todos-open',
    title: 'Agents — to-dos from before the update, shown',
    looksRightWhen:
      'The same bar, opened: one sentence saying agents keep their own lists now, then its three titles, under the bar’s row.',
    openSelector: AGENTS_TAB,
    requires: '[data-testid="old-todos"]',
    viewport: { width: 1280, height: 860 },
    commands: {
      agents_overview: overview([agent('leadgen', 'Lead Gen', { color: 'green', minutesAgo: 3 })]),
      agents_messages: () => [msg('user', 'Morning!', 9, { agentId: 'leadgen' })],
      agents_old_todos: OLD,
    },
    steps: [
      { click: '[data-agent-id="leadgen"]' },
      { wait: 400 },
      { click: '[data-testid="old-todos"] .agent-bar__actions button', text: 'Show them' },
      { wait: 200 },
    ],
  },
];
