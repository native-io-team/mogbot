/**
 * Every card another agent asks also shows in the Chief's chat
 * (`agents/chief_copy.rs`, designs/chief-cards/spec-chief-approvals.md): a
 * line with no words of its own carrying the card, read live from the asking
 * agent's chat and answered there under that agent's id. A secret card is
 * only a line pointing to the agent's chat.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, TEAM, msg, overview } from './agents';

const PUSH = {
  requestId: 'lg-push',
  title: 'Run a command',
  detail: 'git push origin main',
  summary: 'Push code to the project’s online copy — so the new pricing page goes live',
  status: 'pending',
  tool: 'Bash',
  input: { command: 'git push origin main', description: 'So the new pricing page goes live' },
};

const PLAN = {
  requestId: 'acme-plan',
  title: 'Do these under your name?',
  detail: 'Ship the new pricing page.',
  status: 'pending',
  plan: {
    actions: [
      { kind: 'push', target: 'acme/site', summary: 'Push the pricing page to main' },
      { kind: 'deploy', target: 'acme-site', summary: 'Deploy it to production' },
    ],
  },
};

// Long on purpose: a send card in the Chief's chat shows its whole text, no
// "Show all" (CTO, 25 Nov).
const EMAIL_BODY =
  'Hi Dana,\n\nThe new pricing page is live at northwind.example/pricing. Three plans now, with the yearly price shown first and the monthly one underneath.\n\nThe old /plans address sends people to the new page, so links in past emails still work.\n\nShout if anything reads wrong and I will fix it today.\n\nJulian';
const EMAIL = {
  requestId: 'lg-email',
  title: 'Send an email · Gmail',
  detail: `To: dana@northwind.example\n\n${EMAIL_BODY}`,
  status: 'pending',
  tool: 'mcp__gmail__send',
  input: { to: 'dana@northwind.example', body: EMAIL_BODY },
};

type Copy = { agentId: string; agentName: string; approval: Record<string, unknown> };
const copyLine = (item: Copy, minutesAgo: number) =>
  msg('agent', '', minutesAgo, { decide: [item] });
const own = (agentId: string, approval: Record<string, unknown>, minutesAgo: number) =>
  msg('approval', '', minutesAgo, { agentId, approval });

/** What each asking agent's chat holds: the live card the copy reads. */
function chats(state: 'open' | 'answered'): Record<string, ReturnType<typeof msg>[]> {
  const answered = state === 'answered';
  const push = answered ? { ...PUSH, status: 'allowed', answeredFrom: 'desk' } : PUSH;
  const plan = answered ? { ...PLAN, status: 'denied', answeredFrom: 'phone' } : PLAN;
  const email = answered ? { ...EMAIL, status: 'expired', expiry: 'no_answer' } : EMAIL;
  return {
    chief: [
      msg('user', 'Ship the pricing page today.', 12),
      msg('agent', 'On it. Lead Gen and Acme Site are doing the work; their asks land here.', 11),
      copyLine({ agentId: 'leadgen', agentName: 'Lead Gen', approval: push }, 8),
      msg('note', 'Finance needs a secret. Open its chat to enter it.', 6, {
        peer: { id: 'finance', name: 'Finance' },
      }),
      copyLine({ agentId: 'acme', agentName: 'Acme Site', approval: plan }, 4),
      copyLine({ agentId: 'leadgen', agentName: 'Lead Gen', approval: email }, 2),
    ],
    leadgen: [own('leadgen', push, 8), own('leadgen', email, 2)],
    acme: [own('acme', plan, 4)],
    finance: [],
  };
}

function scenario(
  id: string,
  title: string,
  looksRightWhen: string,
  state: 'open' | 'answered',
  extra: Partial<Scenario> = {}
): Scenario {
  const data = chats(state);
  const pending = state === 'open';
  return {
    id,
    title,
    looksRightWhen,
    openSelector: AGENTS_TAB,
    requires: '.agent-decide .agent-approval',
    commands: {
      agents_overview: overview(
        TEAM.map((a) =>
          pending && a.id === 'leadgen'
            ? { ...a, pendingApprovals: 2 }
            : pending && (a.id === 'acme' || a.id === 'finance')
              ? { ...a, pendingApprovals: 1 }
              : a
        )
      ),
      agents_messages: (args: Record<string, unknown>) => data[String(args.agentId)] ?? [],
    },
    ...extra,
  };
}

export const agentsChiefCopiesScenarios: Scenario[] = [
  scenario(
    'agents-chief-copies-open',
    'Agents — other agents’ cards, answerable in the Chief’s chat',
    'The Chief’s chat, in the order asked: Lead Gen’s “Run a command” card headed by Lead Gen’s small key and name, no empty bubble above it; a quiet line “Finance needs a secret. Open its chat to enter it.” (no field); Acme Site’s plan card with its two steps; Lead Gen’s email card with its whole text (no Show all). Each has Deny and a neutral Allow. No “waiting on your OK” pointer lines.',
    'open'
  ),
  scenario(
    'agents-chief-copies-answered',
    'Agents — the Chief’s copies once answered (here, on the phone, expired)',
    'The same chat with each card greyed and no buttons: Lead Gen’s push reads Allowed, Acme Site’s plan Denied from the phone, Lead Gen’s email Expired. The secret line is unchanged.',
    'answered'
  ),
  scenario(
    'agents-chief-copies-narrow',
    'Agents — the Chief’s copies at 800 px',
    'As agents-chief-copies-open at 800 px wide: each key and name stays on its line, the Allow and Deny row wraps before it crops.',
    'open',
    { viewport: { width: 800, height: 900 } }
  ),
];
