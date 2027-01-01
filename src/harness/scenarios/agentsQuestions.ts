/**
 * Questions: an engine's own question tool (`AskUserQuestion`, Codex's
 * `request_user_input`) drawn as the ordinary choices block while the turn
 * waits on it (`agents/question.rs`), and the quick replies under a last
 * reply that ends on an obvious question (`proseChoices`). Fictional.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, TEAM, messagesFor, msg, overview, status } from './agents';

const fin = (o: Record<string, unknown>) => ({ agentId: 'finance', ...o });

const ASKED = [
  msg(
    'user',
    'List the lamp on the shop. It goes for $25 to $100 depending on the shade.',
    6,
    fin({})
  ),
  msg(
    'agent',
    'Which of the site’s price ranges should I use?',
    1,
    fin({
      id: 'm-question',
      blocks: {
        v: 1,
        intro:
          '- **$26-50**: The lower range, where most lamps sit.\n- **$51-100**: The higher range, with the designer pieces.',
        items: [
          {
            kind: 'choices',
            summary: '$26-50 / $51-100',
            question: 'It charges $25-100, which overlaps two ranges. Which should I use?',
            options: [
              { label: '$26-50', reply: '$26-50' },
              { label: '$51-100', reply: '$51-100' },
            ],
          },
        ],
      },
    })
  ),
];

const PROSE = [
  msg(
    'user',
    'List the lamp on the shop. It goes for $25 to $100 depending on the shade.',
    6,
    fin({})
  ),
  msg(
    'agent',
    'The listing is drafted with photos and the shade options, not published.\n\nIt charges “$25 - 100”, which overlaps two of the site’s price ranges. Which should I file it under: $26-50 or $51-100?',
    1,
    fin({})
  ),
];

const commands = (chat: unknown[], state: 'idle' | 'waiting') => ({
  agents_overview: overview(
    TEAM.map((a) =>
      a.id === 'finance'
        ? { ...a, status: status(state, state === 'waiting' ? 'Waiting for your OK' : null) }
        : a
    )
  ),
  agents_messages: (args: Record<string, unknown>) =>
    args.agentId === 'finance' ? chat : messagesFor(args),
  agents_send: () => null,
});

const open = { click: '[data-agent-id="finance"]' };

export const agentsQuestionsScenarios: Scenario[] = [
  {
    id: 'agents-question-card',
    title: 'Agents — the engine’s own question, waiting in the turn',
    looksRightWhen:
      'Finance’s row says it is waiting. Its last message lists the two ranges with a bold label and a line each, then the question and two outlined buttons “$26-50” and “$51-100”. Clicking one sends it as your message; nothing else on the screen is new.',
    requires: '.agent-block-choices',
    openSelector: AGENTS_TAB,
    steps: [open],
    commands: commands(ASKED, 'waiting'),
  },
  {
    id: 'agents-question-chips',
    title: 'Agents — quick replies under a last reply that ends on an obvious question',
    looksRightWhen:
      'Finance’s reply reads as written (two paragraphs ending “Which should I file it under: $26-50 or $51-100?”), with two outlined buttons “$26-50” and “$51-100” under it. Nothing else is added; the composer is as it was.',
    requires: '.agent-block-choices',
    openSelector: AGENTS_TAB,
    steps: [open],
    commands: commands(PROSE, 'idle'),
  },
];
