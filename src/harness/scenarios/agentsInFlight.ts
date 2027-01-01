/**
 * What's in flight as a board ordered by attention (docs/design/in-flight-board-2026-11-10.md):
 * twenty agents, with nothing, one or five needing you (an email to send, a
 * login, a session's question, a failed turn), three working,
 * three unread results, one paused by a usage limit, the rest idle. And the
 * same board at a narrow window. Fictional team. Capture with `--theme light` too.
 */

import type { Scenario } from '../types';
import { MIN, agent, msg, now, overview, status } from './agents';
import { GMAIL_LOGIN } from './agentsLogins';

const COLORS = [
  'purple',
  'green',
  'orange',
  'teal',
  'amber',
  'pink',
  'red',
  'blue',
  'brown',
  'gray',
];

/** Twenty agents, the Chief first. Who needs you is laid over this. */
const ROSTER = [
  agent('chief', 'Chief of Staff', {
    isMain: true,
    pinned: true,
    color: 'white',
    colorway: 'graphite',
    icon: 'mogbot',
    minutesAgo: 3,
    role: 'Runs the other agents.',
    preview: 'Morning brief is posted. Two things wait on you.',
  }),
  ...[
    ['siteqa', 'Site QA', 'Checked 14 pages on staging; two forms fail on Safari.'],
    ['memberstack', 'Memberstack', 'Migrated 212 members to the new plan.'],
    ['recruiter', 'Recruiter', 'Three candidates replied overnight.'],
    ['finance', 'Finance', 'Two invoices are overdue: Northwind and Globex.'],
    ['acme', 'Acme Site', 'Pricing table fixed on mobile.'],
    ['inbox', 'Inbox', 'Nine new, two worth your time.'],
    ['research', 'Research', 'Two competitors changed pricing this month.'],
    ['travel', 'Travel', 'Your Lisbon hotel is confirmed for the 14th.'],
    ['books', 'Bookkeeping', 'October is reconciled against the bank.'],
    ['social', 'Social Posts', 'Three drafts for Thursday are ready.'],
    ['native', 'Native App', 'Build 42 is on TestFlight.'],
    ['support', 'Support', 'Answered 11 tickets; one refund needs a look.'],
    ['seo', 'SEO', 'The sitemap had 40 dead links; fixed in a branch.'],
    ['legal', 'Contracts', 'The Globex MSA redline is in your Drive.'],
    ['ops', 'Security & DevOps', 'Backups ran; nothing failed overnight.'],
    ['events', 'Events', 'The venue holds the 22nd until Friday.'],
    ['partners', 'Partnerships', 'Webflow replied: a call next week works.'],
    ['content', 'Blog', 'Outline for the pricing post is ready for you.'],
    ['analytics', 'Analytics', 'Signups up 18% week on week.'],
  ].map(([id, name, preview], i) =>
    agent(id, name, {
      color: COLORS[i % COLORS.length],
      minutesAgo: 30 + i * 47,
      role: '',
      preview,
    })
  ),
];

const at = (agentId: string) => ({ agentId });

/** What each agent needing you is asking for, and what its overview row says. */
const ASKS: Record<string, { lines: unknown[]; row: Record<string, unknown> }> = {
  siteqa: {
    row: {
      status: status('waiting', 'Waiting for your OK'),
      pendingApprovals: 1,
      preview: 'Needs your OK: Site QA needs to send the QA report',
    },
    lines: [
      msg('user', 'Send the QA report to the client when it’s done.', 30, at('siteqa')),
      msg('approval', '', 6, {
        ...at('siteqa'),
        approval: {
          requestId: 'iq-email',
          title: 'Send an email · Gmail',
          summary: 'Send the staging QA report to dana@northwind.example',
          detail:
            '{\n  "to": "dana@northwind.example",\n  "subject": "Staging QA: two Safari issues"\n}',
          status: 'pending',
          tool: 'mcp__gmail__send_email',
          input: { to: 'dana@northwind.example', subject: 'Staging QA: two Safari issues' },
        },
      }),
    ],
  },
  recruiter: {
    row: { pendingApprovals: 1, preview: 'Needs your OK: Recruiter needs your Gmail (work)' },
    lines: [
      msg('approval', '', 12, {
        ...at('recruiter'),
        approval: {
          requestId: 'iq-login',
          title: 'Gmail',
          detail: GMAIL_LOGIN.why,
          status: 'pending',
          login: GMAIL_LOGIN,
        },
      }),
    ],
  },
  finance: {
    row: {
      status: status('waiting', 'Waiting for your OK'),
      pendingApprovals: 1,
      preview: 'Needs your OK: send October’s invoice summary to Acme',
    },
    lines: [
      msg('approval', '', 2, {
        ...at('finance'),
        approval: {
          requestId: 'iq-step',
          title: 'Send October’s invoice summary to Acme’s billing contact?',
          detail: 'One email, from your Gmail, with the 14 invoices attached.',
          status: 'pending',
        },
      }),
    ],
  },
  acme: {
    row: { pendingApprovals: 1, preview: 'Needs your OK: Do you want to make this edit?' },
    lines: [
      msg('approval', '', 20, {
        ...at('acme'),
        approval: {
          requestId: 'iq-prompt',
          title: 'Claude Code asks',
          detail: '',
          status: 'pending',
          prompt: {
            kind: 'permission',
            project: '/Users/demo/ShipStudio/acme-marketing',
            sessionId: 'pty-acme',
            tab: 1,
            question: 'Do you want to make this edit to PricingTable.tsx?',
            options: [
              { label: 'Yes', keys: ['1'], role: 'allow' },
              { label: 'No', keys: ['esc'], role: 'deny' },
            ],
            owner: { id: 'acme', name: 'Acme Site' },
            chats: ['acme'],
          },
        },
      }),
    ],
  },
  inbox: {
    row: {
      failure: { kind: 'other' },
      preview:
        "Claude Code couldn't reach Anthropic over the network. Retry once this Mac is back online.",
    },
    lines: [
      msg('user', 'Sort this morning’s mail.', 41, at('inbox')),
      msg(
        'error',
        "Claude Code couldn't reach Anthropic over the network. Retry once this Mac is back online.",
        40,
        { ...at('inbox'), failure: { kind: 'other' } }
      ),
    ],
  },
};

/** The order agents start needing you in: one needs Site QA, five needs all of these. */
const ASK_ORDER = ['siteqa', 'recruiter', 'finance', 'acme', 'inbox'];

const WORKING: Record<string, Record<string, unknown>> = {
  memberstack: { status: status('working', 'Thinking') },
  research: {
    status: { state: 'working', activity: 'Reading three pricing pages', since: now - 7 * MIN },
  },
  seo: {
    status: { state: 'working', activity: 'Running the link checker', since: now - 22 * MIN },
  },
};

const RESULT = (title: string, summary: string) => ({
  id: `r-${title}`,
  version: 1,
  title,
  summary,
  checked: ['Checked against the source'],
});

/** Finished and not read yet: two result cards and a plain reply. */
const UNREAD: Record<string, { lines: unknown[]; unread: number }> = {
  travel: {
    unread: 1,
    lines: [
      msg('agent', 'Lisbon is booked: hotel, trains and the dinner on the 15th.', 25, {
        ...at('travel'),
        result: RESULT('Lisbon trip, booked', 'Hotel, trains and dinner on the 15th.'),
      }),
    ],
  },
  books: {
    unread: 1,
    lines: [
      msg('agent', 'Every October invoice on one page, grouped by client.', 55, {
        ...at('books'),
        result: RESULT('October invoice summary', 'Every October invoice on one page.'),
      }),
    ],
  },
  social: {
    unread: 2,
    lines: [
      msg(
        'agent',
        'Three drafts for Thursday are ready: a launch thread, a carousel and a reply.',
        90,
        {
          ...at('social'),
        }
      ),
    ],
  },
};

const PAUSED = {
  native: { failure: { kind: 'usage_limit', resetsAt: now + 90 * MIN } },
};

/** The board with `needing` agents waiting on you, three working, three unread and one paused. */
function board(needing: number) {
  const asking = new Set(ASK_ORDER.slice(0, needing));
  const agents = ROSTER.map((a) => {
    if (asking.has(a.id)) return { ...a, ...ASKS[a.id].row };
    if (WORKING[a.id]) return { ...a, ...WORKING[a.id] };
    if (UNREAD[a.id]) return { ...a, unread: UNREAD[a.id].unread };
    if (a.id in PAUSED) return { ...a, ...PAUSED[a.id as keyof typeof PAUSED] };
    return a;
  });
  const lines = (args: Record<string, unknown>) => {
    const id = String(args.agentId);
    if (asking.has(id)) return ASKS[id].lines;
    if (UNREAD[id]) return UNREAD[id].lines;
    const a = ROSTER.find((r) => r.id === id);
    return a?.preview ? [msg('agent', String(a.preview), 60 * 5, at(id))] : [];
  };
  return {
    agents_overview: overview(agents),
    agents_messages: lines,
    agents_stop: true,
    agents_answer_approval: null,
  };
}

const LOOK =
  'Keys keep their look (colourway, legend, lit states) but the page is ordered by attention: Needs you first, Working now, Finished recently, then everyone else as a quieter grid of smaller keys, names only (the last line on hover or focus). Each heading carries its count. No wall of “…” previews. Answers are neutral, never accent.';

const ask = (id: string, title: string, hoursAgo: number, from = 'Chief of Staff', extra = {}) => ({
  id,
  title,
  source: 'agent' as const,
  from: { id: 'chief', name: from },
  state: 'next' as const,
  createdAt: now - hoursAgo * 60 * MIN,
  updatedAt: now - hoursAgo * 60 * MIN,
  chased: 0,
  ...extra,
});

const load = (agentId: string, name: string, role: string, open: unknown[], extra = {}) => ({
  agentId,
  name,
  role,
  doing: null,
  open,
  recent: [],
  overloaded: false,
  overloadedWhy: null,
  stuck: 0,
  ...extra,
});

/** Who has what open: one overloaded, one stuck, one light. */
function asksBoard() {
  return {
    ...board(0),
    agents_task_board: [
      load(
        'finance',
        'Finance',
        'Keeps the books',
        [
          ask('a1', 'Reconcile October against the bank', 30, 'Chief of Staff', { state: 'doing' }),
          ask('a2', 'Chase the Globex invoice', 26),
          ask('a3', 'Update the Apollo budget sheet', 20),
          ask('a4', 'Draft the Q4 tax estimate', 9),
          ask('a5', 'Send Northwind the payment link', 5),
          ask('a6', 'Categorise the card spend', 2),
        ],
        { overloaded: true, overloadedWhy: 'one open 1d with no movement' }
      ),
      load(
        'recruiter',
        'Recruiter',
        'Screens candidates',
        [
          ask('b1', 'Reply to the three candidates from overnight', 7, 'Chief of Staff', {
            state: 'stuck',
          }),
        ],
        { stuck: 1 }
      ),
      load('research', 'Research', 'Watches competitors', [
        ask('c1', 'Pull the two pricing changes into one table', 1),
      ]),
    ],
  };
}

export const agentsInFlightScenarios: Scenario[] = [
  {
    id: 'agents-inflight-asks',
    title: 'Agents — What’s in flight, open asks per agent',
    looksRightWhen: `${LOOK} “Team tasks · 3 agents” sits right after Needs you, before Working now: Finance first with an amber Busy pill, its first ask and “+5 more”, “6 open · oldest 30h” at the right; Recruiter with an amber “1 stuck” pill; Research with its one ask. No red.`,
    command: 'agents.team',
    requires: '.agents-team__section[aria-label^="Team tasks"]',
    viewport: { width: 1440, height: 1000 },
    commands: asksBoard(),
  },
  {
    id: 'agents-inflight-none',
    title: 'Agents — What’s in flight, twenty agents, nothing needs you',
    looksRightWhen: `${LOOK} Needs you says one calm line: “Nothing needs you”. Working now · 3 (Memberstack, Research, SEO) with their step and elapsed, a Stop on each. Finished recently · 3 (Lisbon trip, booked; October invoice summary; Social Posts’ reply), names in bold and lines in full ink (unread, as in the sidebar). Paused · 1 (Native App, until its reset). Everyone else · 13 as small keys.`,
    command: 'agents.team',
    requires: '.agents-team__column',
    viewport: { width: 1440, height: 1000 },
    commands: board(0),
  },
  {
    id: 'agents-inflight-one',
    title: 'Agents — What’s in flight, one agent needs you',
    looksRightWhen: `${LOOK} Needs you · 1: Site QA’s row with its key, “Send the staging QA report to dana@northwind.example” in plain words, its row opens Needs you on the card (no card answered here).`,
    command: 'agents.team',
    requires: '.agents-team .agents-team__ask',
    viewport: { width: 1440, height: 1000 },
    commands: board(1),
  },
  {
    id: 'agents-inflight-five',
    title: 'Agents — What’s in flight, five agents need you',
    looksRightWhen: `${LOOK} Needs you · 5, in the order they asked: one line each, no cards under them (a row with cards opens Needs you on them): Finance (“Needs you in its browser: …”, its name not repeated), Acme Site’s question and Inbox’s “Didn’t finish”, Inbox’s with a chevron that opens its next step in place; Open chat beside each. Working now is on screen without scrolling.`,
    command: 'agents.team',
    requires: '.agents-team .agents-team__ask',
    viewport: { width: 1440, height: 1100 },
    commands: board(5),
  },
  {
    id: 'agents-inflight-full',
    title: 'Agents — What’s in flight, five need you, the whole page',
    looksRightWhen: `${LOOK} The whole column at once (a tall window), to judge the balance between sections: Needs you leads and is the loudest, the grid at the foot is the quietest.`,
    command: 'agents.team',
    requires: '.agents-team .agents-team__ask',
    viewport: { width: 1440, height: 2600 },
    commands: board(5),
  },
  {
    id: 'agents-inflight-keys',
    title: 'Agents — What’s in flight, moving through it with the arrow keys',
    looksRightWhen: `${LOOK} The first row was focused, then End (the New agent socket), Up (the key above it in the grid) and Right: focus is a neutral ring on the next key along in Everyone else, scrolled into view, its last line in a tooltip.`,
    command: 'agents.team',
    requires: '.agents-board--quiet .agents-board__key:focus',
    viewport: { width: 1440, height: 1000 },
    afterCommand: [
      { focus: '.agents-team__row' },
      { key: 'End' },
      { key: 'ArrowUp' },
      { key: 'ArrowRight' },
    ],
    commands: board(1),
  },
  {
    id: 'agents-inflight-narrow',
    title: 'Agents — What’s in flight, five need you, a narrow window',
    looksRightWhen: `${LOOK} At 720px: no sidebar, the header switches agents; every section stacks, and the grid keeps several small keys per row. No horizontal scroll.`,
    command: 'agents.team',
    requires: '.agents-team .agents-team__ask',
    viewport: { width: 720, height: 1100 },
    commands: board(5),
  },
  {
    id: 'agents-inflight',
    title: 'Agents — What’s in flight, the header on the content edges (1440)',
    looksRightWhen:
      'The header’s title sits on the same left edge as the section labels and rows below it; Close-style right items on the right edge; the bar’s bottom border runs the full pane width.',
    command: 'agents.team',
    requires: '.agents-team .agents-team__ask',
    viewport: { width: 1440, height: 900 },
    commands: board(5),
  },
  {
    id: 'agents-inflight-narrow-400',
    title: 'Agents — What’s in flight at 400px: the header on the list’s left edge',
    looksRightWhen:
      'At 400px wide: the view toggle and the title start at the same x as the section labels and the rows (x 44 in the 2x shot), the bar’s bottom border spans the whole window.',
    command: 'agents.team',
    requires: '.agents-team .agents-team__ask',
    viewport: { width: 400, height: 900 },
    commands: board(5),
  },
  {
    id: 'agents-inflight-narrow-400-long',
    title: 'Agents — What’s in flight at 400px: a long agent name and a tag',
    looksRightWhen:
      'At 400px: a long name keeps its width up to 14 characters, then ends in an ellipsis; “Didn’t finish” stays whole; the task text ellipsises before the age; no Open chat link, the chevron stays.',
    command: 'agents.team',
    requires: '.agents-team .agents-team__ask',
    viewport: { width: 400, height: 900 },
    commands: (() => {
      const base = board(5);
      const ov = base.agents_overview as { agents: { id: string; name: string }[] };
      return {
        ...base,
        agents_overview: {
          ...ov,
          agents: ov.agents.map((a) =>
            a.id === 'inbox' ? { ...a, name: 'Inbox Triage And Follow-up Assistant' } : a
          ),
        },
      };
    })(),
  },
];
