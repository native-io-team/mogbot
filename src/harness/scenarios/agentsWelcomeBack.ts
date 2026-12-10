/**
 * Back at the desk (Active / Away, spec line 39): the Chief's welcome-back
 * line in plain sentences, no card under it (Julian, 9 Dec: "it's just
 * simple and it explains what it's doing"). Fictional.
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

// As `welcome_back::plain` words it.
const WELCOME = `Welcome back (away since ${hm}). Access is working. Lead Gen, Mail and Scout need your OK on 3 things between them, in Catch up. Mail and Scout posted while you were away.`;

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
    title: 'Agents — back at the desk: the Chief’s welcome-back line, in plain words',
    looksRightWhen:
      'The Chief’s chat ends on one plain paragraph: “Welcome back (away since …). Access is working. Lead Gen, Mail and Scout need your OK on 3 things between them, in Catch up. …”. No heading, no list of card titles, no review card under it.',
    requires: '.agent-chat',
    openSelector: AGENTS_TAB,
    commands: commands([...BASE, ...askers], { chief, ...cards }),
  },
];
