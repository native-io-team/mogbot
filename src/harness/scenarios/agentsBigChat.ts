/**
 * A Chief's chat the size of a real one: 30,000 lines (the owner's was 27 MB,
 * ~31,000 lines, 17 Dec 2026), served in pages as `agents_messages` serves
 * them. Opening it showed the empty-chat welcome while it loaded, then a
 * blank pane once 5,000 lines arrived and were all mounted at once.
 *
 * - `agents-bigchat-loading`: its first read never answers. Quiet loading
 *   rows where the lines will be; never the welcome, never a blank pane.
 * - `agents-bigchat-loaded`: the newest page, at the bottom.
 * - `agents-needs-you-stale`: Needs you with 90 requests the app closed (days
 *   old, asked again since) and two fresh ones blocking live jobs.
 *
 * Fictional: every name and figure here is made up.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, MIN, TEAM, agent, now, overview, status } from './agents';

const LINES = 30_000;
const PAGE = 150;

const TOPICS = [
  'the pricing page copy',
  'the staging deploy',
  'the spring range photos',
  'the Northwind proposal',
  'the invoice reminders',
  'the homepage headings',
  'the onboarding emails',
  'the comparison pages',
];

/** One line of the long chat, oldest first, about a minute apart. */
function line(i: number) {
  const topic = TOPICS[i % TOPICS.length];
  const mine = i % 4 === 0;
  return {
    id: `big-${i}`,
    agentId: 'chief',
    ts: now - (LINES - i) * MIN,
    kind: mine ? 'user' : 'agent',
    text: mine
      ? `Where are we on ${topic}?`
      : `Update ${i}: ${topic} is moving. I checked the last change against what you asked for, and the one open question is noted below.\n\n- Done: the first pass\n- Next: your review`,
    conversation: 'first',
  };
}

const ALL = Array.from({ length: LINES }, (_, i) => line(i));

/** A page as the Mac serves it: the `limit` lines before `before`, oldest first. */
function page(args: Record<string, unknown>) {
  const limit = Number(args.limit) || PAGE;
  const before = typeof args.before === 'string' ? ALL.findIndex((m) => m.id === args.before) : -1;
  const end = before >= 0 ? before : ALL.length;
  return ALL.slice(Math.max(0, end - limit), end);
}

/** Rows whose stored preview is old hand-off chatter: they say nothing now. */
const CHATTY = [
  agent('outreach', 'Outreach', {
    color: 'blue',
    minutesAgo: 6 * 24 * 60,
    preview: 'Messaged Chief of Staff',
  }),
  agent('finance', 'Finance', {
    color: 'green',
    minutesAgo: 7 * 24 * 60,
    preview: 'Message from Chief of Staff',
  }),
  agent('siteqa', 'Site QA', {
    color: 'orange',
    minutesAgo: 2 * 60,
    preview: 'All 14 pages pass the link check. Two images are over 1 MB.',
  }),
];

const CHIEF = {
  ...TEAM[0],
  minutesAgo: 1,
  lastActivityAt: now - MIN,
  preview: 'Update 29999: the comparison pages are moving.',
};

const team = [CHIEF, ...CHATTY];

const bigChat = (loading: boolean) => ({
  agents_overview: overview(team as unknown as typeof TEAM),
  agents_messages: (args: Record<string, unknown>) =>
    args.agentId === 'chief'
      ? loading
        ? // The first read of a 27 MB chat, still going.
          new Promise(() => {})
        : page(args)
      : [],
});

/* ------------------------------------------------ Needs you, 90 stale + 2 */

const H = 60 * MIN;
const DAY = 24 * H;

const PLAN_STEPS = [
  'Push branch aeo/live-with-audit to cd5751b7',
  'Push the homepage branch aeo/home-headings',
  'Fast-forward seo/comparisons-stack to 9d5777ef',
  'Push 71b3eb08 to the staging branch',
  'Open the pricing PR against main',
];

/** The Chief's cards the app closed: days old, or the same ask posted again since. */
const STALE = Array.from({ length: 90 }, (_, i) => ({
  id: `stale-${i}`,
  agentId: 'chief',
  ts: now - (3 * DAY + i * 2 * H),
  kind: 'approval',
  text: '',
  conversation: 'first',
  approval: {
    requestId: `stale-r${i}`,
    title: 'Do these under your name?',
    detail: '',
    summary: `1. ${PLAN_STEPS[i % PLAN_STEPS.length]}`,
    status: 'expired',
    expiry: 'moved_on',
    plan: {
      actions: [{ kind: 'push', target: 'acme/site', summary: PLAN_STEPS[i % PLAN_STEPS.length] }],
    },
  },
}));

const fresh = (id: string, agentId: string, minutesAgo: number, summary: string) => ({
  id,
  agentId,
  ts: now - minutesAgo * MIN,
  kind: 'approval',
  text: '',
  conversation: 'first',
  approval: {
    requestId: `${id}-r`,
    title: 'Run a command',
    detail: summary,
    summary,
    tool: 'Bash',
    status: 'pending',
  },
});

const FISHER = agent('fisher', 'Fisher Farms App Lead', {
  color: 'green',
  minutesAgo: 4,
  pendingApprovals: 1,
  status: status('waiting', 'Waiting on your OK'),
});
const JANITOR = agent('janitor', 'Janitor', {
  color: 'orange',
  minutesAgo: 9,
  pendingApprovals: 1,
  status: status('waiting', 'Waiting on your OK'),
});
/** One of the Chief's still open: a day old, answerable, not blocking anything. */
const CHIEF_OPEN = fresh(
  'chief-open',
  'chief',
  26 * 60,
  'Run a script: git — commit the GPC change locally on its branch (no push)'
);

const CARDS: Record<string, unknown[]> = {
  chief: [...STALE, CHIEF_OPEN],
  fisher: [
    fresh(
      'fisher-1',
      'fisher',
      4,
      'Run the script grab.sh in the scratchpad folder — crop the crew frames'
    ),
  ],
  janitor: [
    fresh(
      'janitor-1',
      'janitor',
      9,
      'Run the “df” command, then 3 more steps — find what grew the disk'
    ),
  ],
};

const staleQueue = {
  agents_overview: overview([
    { ...CHIEF, pendingApprovals: 1 },
    FISHER,
    JANITOR,
  ] as unknown as typeof TEAM),
  agents_messages: (args: Record<string, unknown>) =>
    // The chat's newest page holds none of the old cards.
    args.agentId === 'chief' ? page(args) : (CARDS[String(args.agentId)] ?? []),
  agents_open_cards: (args: Record<string, unknown>) => CARDS[String(args.agentId)] ?? [],
};

export const agentsBigChatScenarios: Scenario[] = [
  {
    id: 'agents-bigchat-loading',
    title: 'Agents — a 30,000-line chat, still loading',
    looksRightWhen:
      'The Chief’s chat with five quiet grey rows in the message area (wide ones on the left, narrower on the right), pulsing gently; no “Tell me what you’re working on” welcome, no starter chips, and not a blank pane. The composer is at the bottom. In the sidebar, Outreach and Finance show no “Messaged Chief of Staff” / “Message from Chief of Staff” line; Site QA shows its last result.',
    openSelector: AGENTS_TAB,
    requires: '.agent-chat__loading',
    commands: bigChat(true),
  },
  {
    id: 'agents-bigchat-loaded',
    title: 'Agents — a 30,000-line chat, loaded',
    looksRightWhen:
      'The Chief’s chat at the bottom of its history: the newest “Update 29999” reply last, above the composer, with earlier updates and questions above it. No welcome, no loading rows. Only the newest page is in the DOM (about 150 rows), not 30,000.',
    openSelector: AGENTS_TAB,
    requires: '.agent-chat__messages [data-message-ids~="big-29999"]',
    commands: bigChat(false),
  },
  {
    id: 'agents-needs-you-stale',
    title: 'Agents — Needs you with 90 expired requests and 2 fresh',
    looksRightWhen:
      'Needs you opens on a card someone is blocked on right now (Janitor or Fisher Farms App Lead, minutes old), never the Chief’s day-old one first; the count says “1 of 3” at most. None of the 90 expired requests is in the queue or counted.',
    openSelector: AGENTS_TAB,
    viewport: { width: 1420, height: 900 },
    steps: [{ click: '.agents-needs-you-row' }],
    requires: '.needs-you__body',
    commands: staleQueue,
  },
];
