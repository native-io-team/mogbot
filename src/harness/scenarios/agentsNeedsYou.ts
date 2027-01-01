/**
 * Needs you: the one queue for everything waiting on you, one card at a time
 * (`components/agents/NeedsYouQueue.tsx`), and a chat whose waiting cards
 * are one line instead of a stack. Fictional. Capture each with `--theme
 * light` and `--theme dark`.
 *
 * Seven cards from three jobs: Acme Site's go-live card (“Do these under your
 * name?”) and a command for “Put the new pricing page live”, Recruiter's Gmail
 * sign-in and a reply for “Reply to the three candidates”, and Lead Gen's
 * three intro sends for “Find agencies like Northwind and write to them”.
 */

import { emit } from '@tauri-apps/api/event';
import type { Scenario } from '../types';
import { AGENTS_TAB, agent, msg, overview } from './agents';
import { GMAIL_LOGIN } from './agentsLogins';

type Line = ReturnType<typeof msg>;

const ask = (agentId: string, id: string, minutesAgo: number, approval: Record<string, unknown>) =>
  msg('approval', '', minutesAgo, {
    id,
    agentId,
    approval: { requestId: `r-${id}`, detail: '', status: 'pending', ...approval },
  });

const said = (agentId: string, text: string, minutesAgo: number) =>
  msg('user', text, minutesAgo, { agentId });

const LINES: Record<string, Line[]> = {
  acme: [
    said('acme', 'Put the new pricing page live', 50),
    msg('agent', 'The pricing page is ready on staging. Two steps need your name.', 41, {
      agentId: 'acme',
    }),
    ask('acme', 'acme-cmd', 44, {
      title: 'Run a command',
      tool: 'Bash',
      input: { command: 'pnpm build && pnpm test' },
      detail: 'pnpm build && pnpm test',
      summary: 'Build the site and run its tests — before it goes live',
    }),
    ask('acme', 'acme-golive', 40, {
      title: 'Do these under your name?',
      plan: {
        why: 'The pricing page, live on the main site.',
        actions: [
          { kind: 'push', summary: 'Push the pricing page to main', target: 'acme-site · main' },
          { kind: 'deploy', summary: 'Deploy main to production', target: 'acme.example' },
        ],
      },
    }),
  ],
  recruiter: [
    said('recruiter', 'Reply to the three candidates from overnight', 120),
    ask('recruiter', 'rec-login', 110, {
      title: 'Recruiter needs your Gmail',
      login: { ...GMAIL_LOGIN, why: 'Read the candidates’ replies and answer them as you.' },
    }),
    ask('recruiter', 'rec-send', 100, {
      title: 'Send an email · Gmail',
      tool: 'mcp__gmail__send_email',
      input: {
        to: 'priya@example.com',
        subject: 'Next steps',
        body: 'Hi Priya, thanks for the portfolio. Could you do a call on Thursday?',
      },
    }),
  ],
  leadgen: [
    said('leadgen', 'Find agencies like Northwind and write to them', 200),
    ...['sam@northwind.example', 'ana@brightside.example', 'li@foundry.example'].map((to, i) =>
      ask('leadgen', `lead-${i}`, 190 - i * 5, {
        title: 'Send an email · Gmail',
        tool: 'mcp__gmail__send_email',
        input: { to, subject: 'Your site, faster', body: 'Hi, I build marketing sites…' },
      })
    ),
  ],
};

const TEAM = [
  agent('chief', 'Chief of Staff', { isMain: true, color: 'gray', minutesAgo: 3 }),
  agent('acme', 'Acme Site', { color: 'yellow', minutesAgo: 40, pendingApprovals: 2 }),
  agent('recruiter', 'Recruiter', { color: 'orange', minutesAgo: 100, pendingApprovals: 2 }),
  agent('leadgen', 'Lead Gen', { color: 'green', minutesAgo: 180, pendingApprovals: 3 }),
];

/** The team and lines, answerable: an answer marks the card and tells the app, as the Mac does. */
function team(lines: Record<string, Line[]>, agents = TEAM) {
  const answered = new Set<string>();
  return {
    agents_overview: () =>
      overview(
        agents.map((a) => ({
          ...a,
          pendingApprovals: (lines[a.id] ?? []).filter(
            (m) =>
              (m as { approval?: { status: string } }).approval?.status === 'pending' &&
              !answered.has(m.id)
          ).length,
        }))
      ),
    agents_messages: (args: Record<string, unknown>) => lines[String(args.agentId)] ?? [],
    agents_open_cards: (args: Record<string, unknown>) =>
      (lines[String(args.agentId)] ?? []).filter(
        (m) => (m as { approval?: { status: string } }).approval?.status === 'pending'
      ),
    agents_answer_approval: (args: Record<string, unknown>) => {
      for (const [id, list] of Object.entries(lines)) {
        const at = list.findIndex(
          (m) => (m as { approval?: { requestId: string } }).approval?.requestId === args.requestId
        );
        if (at < 0) continue;
        const was = list[at] as Line & { approval: Record<string, unknown> };
        const next = {
          ...was,
          approval: { ...was.approval, status: args.allow ? 'allowed' : 'denied' },
        };
        lines[id] = list.map((m, i) => (i === at ? next : m));
        answered.add(was.id);
        void emit('agents://message', next);
        void emit('agents://registry', {});
      }
    },
  };
}

const QUEUE = '.needs-you__body';

export const agentsNeedsYouScenarios: Scenario[] = [
  {
    id: 'agents-needs-you-empty',
    title: 'Agents — Needs you with nothing waiting',
    looksRightWhen:
      'A dialog titled “Needs you” says “Nothing is waiting on you.” centred, and closes by itself a moment later. No list, no count.',
    command: 'agents.needsYou',
    requires: '.needs-you__empty',
    commands: team({}, TEAM.slice(0, 1)),
  },
  {
    id: 'agents-needs-you-one',
    title: 'Agents — Needs you with one card',
    looksRightWhen:
      'The dialog: Recruiter’s key, “Recruiter”, “For “Reply to the three candidates from overnight” · 1h”, “1 of 1” at the right. Under it the email card exactly as the chat draws it (To, Subject, Body; Deny and a neutral Allow). Under the card “Open chat” on the left; no Skip (nothing to skip to) and no jobs list.',
    command: 'agents.needsYou',
    requires: `${QUEUE} .agent-approval`,
    commands: team({ recruiter: [LINES.recruiter[0], LINES.recruiter[2]] }, [TEAM[0], TEAM[2]]),
  },
  {
    id: 'agents-needs-you-seven',
    title: 'Agents — Needs you: seven cards from three jobs',
    looksRightWhen:
      'Opens on Acme Site’s go-live card first (“Do these under your name?”, the push and the deploy listed, “Allow all 2”), headed “For “Put the new pricing page live””, “1 of 7”. Open chat and Skip under it. Then “7 things from 3 jobs” and three quiet rows, each a key, the user’s own ask and a count: Put the new pricing page live 2 (current, selected fill), Reply to the three candidates from overnight 2, Find agencies like Northwind and write to them 3. Nothing is accent-coloured.',
    command: 'agents.needsYou',
    requires: `${QUEUE} .agent-approval`,
    commands: team(structuredClone(LINES)),
  },
  {
    id: 'agents-needs-you-signin',
    title: 'Agents — Needs you: a sign-in card in the queue',
    looksRightWhen:
      'Recruiter’s job picked from the list: its Gmail sign-in card as the chat draws it (Use my browser, Connect on claude.ai), “For “Reply to the three candidates from overnight””, “6 of 7” (its job is the newest of the three, after Acme Site’s 2 and Lead Gen’s 3); the Recruiter row is the selected one.',
    command: 'agents.needsYou',
    afterCommand: [{ click: '.needs-you__job-row', text: 'Reply to the three' }],
    requires: `${QUEUE} .agent-login, ${QUEUE} .agent-approval`,
    commands: team(structuredClone(LINES)),
  },
  {
    id: 'agents-needs-you-answered',
    title: 'Agents — Needs you: answering moves on by itself',
    looksRightWhen:
      'After Allow on the go-live card, the next card is up without a click: Acme Site’s “Build the site and run its tests”, “2 of 7”; the jobs list says “6 things from 3 jobs” with Put the new pricing page live at 1.',
    command: 'agents.needsYou',
    mockEvents: true,
    afterCommand: [
      // A card ignores a click in its first moment (its guard).
      { wait: 1200 },
      { click: `${QUEUE} [data-allow]` },
      { wait: 600 },
    ],
    requires: `${QUEUE} .agent-approval`,
    commands: team(structuredClone(LINES)),
  },
  {
    id: 'agents-needs-you-chat-line',
    title: 'Agents — a chat whose waiting cards are one line',
    looksRightWhen:
      'Lead Gen’s chat: your ask, then where three email cards would have stacked, one muted line “Waiting on you: Send an email · Gmail and 2 more · Review”. Above the composer one amber bar “4 more things need you”, “Acme Site and Recruiter”, Review. No card in the chat.',
    openSelector: AGENTS_TAB,
    storage: { 'shipstudio.agents.selected': 'leadgen' },
    requires: '[data-testid="needs-you-line"]',
    commands: team(structuredClone(LINES)),
  },
  {
    id: 'agents-needs-you-chat-one',
    title: 'Agents — a chat with its one waiting card inline',
    looksRightWhen:
      'Recruiter’s chat with only the email card waiting: the card shows in full in the chat as always (one card is not a stack). The bar above the composer counts what waits elsewhere: “5 more things need you”, “Acme Site and Lead Gen”, Review.',
    openSelector: AGENTS_TAB,
    storage: { 'shipstudio.agents.selected': 'recruiter' },
    requires: '.agent-chat .agent-approval',
    commands: team({
      ...structuredClone(LINES),
      recruiter: [LINES.recruiter[0], LINES.recruiter[2]],
    }),
  },
];
