/**
 * Back at the desk (Active / Away, spec line 39): the Chief's welcome-back
 * line, and under it the card with what waits as a review queue. Fictional.
 */
import type { Scenario } from '../types';
import { AGENTS_TAB, agent, msg, overview, TEAM } from './agents';

const ASKS = [
  ['leadgen', 'Lead Gen', 'green', 'Send 12 intro emails as you', 180],
  ['mail', 'Mail', 'orange', 'Reply to Globex as you', 62],
  ['scout', 'Scout', 'blue', 'Post the launch thread on X', 12],
] as const;

const askers = ASKS.map(([id, name, color, , m]) =>
  agent(id, name, { color, minutesAgo: m, pendingApprovals: 1 })
);

const cards = Object.fromEntries(
  ASKS.map(([id, , , title, m]) => [
    id,
    [
      msg('approval', '', m, {
        agentId: id,
        approval: { requestId: `r-${id}`, title, detail: '', summary: '', status: 'pending' },
      }),
    ],
  ])
);

const away = new Date(Date.now() - 95 * 60_000);
const hm = `${String(away.getHours()).padStart(2, '0')}:${String(away.getMinutes()).padStart(2, '0')}`;

const WELCOME = [
  `Welcome back (away since ${hm}): 3 cards wait for you.`,
  '',
  '**Needs you**',
  '- Lead Gen: Send 12 intro emails as you',
  '- Mail: Reply to Globex as you',
  '- Scout: Post the launch thread on X',
  '',
  'Notifications held for you: Mail and Scout.',
].join('\n');

const chief = [
  msg('user', 'I’m stepping out for a bit. Keep things moving.', 100),
  msg('agent', 'Will do. Anything that needs you will wait here.', 99),
  msg('agent', WELCOME, 0),
];

/** The fixture team without its own Lead Gen, Mail and Scout (these ask here). */
const BASE = TEAM.filter((a) => !ASKS.some(([, name]) => name === a.name));

const commands = (team: ReturnType<typeof agent>[], lines: Record<string, unknown[]>) => ({
  agents_overview: overview(team),
  agents_messages: (args: Record<string, unknown>) => lines[String(args.agentId)] ?? [],
});

export const agentsWelcomeBackScenarios: Scenario[] = [
  {
    id: 'agents-welcome-back',
    title: 'Agents — back at the desk: welcome-back card under the Chief’s line',
    looksRightWhen:
      'The Chief’s chat ends on its “Welcome back (away since …)” line, and under it a card titled “Welcome back”, “3 things to review, in order.” and a muted “1 of 3 · Lead Gen: Send 12 intro emails as you”, with Later (outlined) and Review (neutral strong) at the right. Never the accent colour.',
    requires: '[data-testid="welcome-back-card"]',
    openSelector: AGENTS_TAB,
    commands: commands([...BASE, ...askers], { chief, ...cards }),
  },
  {
    id: 'agents-welcome-back-one',
    title: 'Agents — back at the desk with one thing waiting',
    looksRightWhen:
      'The card reads “1 thing to review.” and “1 of 1 · Scout: Post the launch thread on X”.',
    requires: '[data-testid="welcome-back-card"]',
    openSelector: AGENTS_TAB,
    commands: commands([...BASE, askers[2]], { chief, scout: cards.scout }),
  },
  {
    id: 'agents-welcome-back-later',
    title: 'Agents — welcome-back card put away with Later',
    looksRightWhen:
      'The Chief’s welcome-back line is the last thing in the chat; no card under it after Later.',
    requires: '.agent-chat',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-testid="welcome-back-card"] .button--secondary' }],
    commands: commands([...BASE, ...askers], { chief, ...cards }),
  },
];
