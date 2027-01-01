/**
 * The Agents screen as a real, lived-in window has it, for a look-and-feel
 * review: a list longer than the sidebar scrolled under the pinned Needs you
 * row, a chat an hourly routine keeps answering the same way, a long routine
 * instruction with a shell path in it, the live row over the composer, and
 * everything that docks above the composer at once. Fictional (Northwind).
 * Capture each with `--theme light` and `--theme dark`, and at
 * `HARNESS_WIDTH=1100` and `1728`.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, MIN, agent, msg, now, overview, status } from './agents';

const SEC = 1000;
type Line = ReturnType<typeof msg> & Record<string, unknown>;

/** A finished turn that started `startMin` ago and ran `secs`. */
const worked = (startMin: number, secs: number, steps: number) => ({
  startedAt: now - startMin * MIN,
  endedAt: now - startMin * MIN + secs * SEC,
  stepCount: steps,
  fileCount: 0,
  files: [],
  engine: 'Codex',
  account: 'ops@northwind.example',
  model: 'gpt-5.5',
  steps: Array.from({ length: Math.min(steps, 2) }, (_, i) => ({
    at: now - startMin * MIN + (2 + i * 9) * SEC,
    kind: 'command',
    label: i === 0 ? 'Ran the health check' : 'Read its output',
  })),
});

const said = (text: string, minutesAgo: number) =>
  msg('user', text, minutesAgo, { agentId: 'ops' }) as Line;

const did = (id: string, text: string, minutesAgo: number, secs = 30, steps = 2) =>
  msg('agent', text, minutesAgo, {
    id,
    agentId: 'ops',
    work: worked(minutesAgo + secs / 60, secs, steps),
  }) as Line;

/** What the user typed when they set the routine up: one long line, a path and all. */
export const HEALTH_NOTE =
  'Services health check (read-only, message no one). Run: "$HOME/Library/Application Support/Northwind/routines/health/check.sh". OK means reply with one line; anything else, say exactly what failed and stop.';

const ran = (id: string, minutesAgo: number) =>
  msg('check_in', HEALTH_NOTE, minutesAgo, {
    id,
    agentId: 'ops',
    checkIn: { dueAt: now - minutesAgo * MIN, late: false, repeats: true },
  }) as Line;

const QUIET = 'All six services are healthy. Nothing needs you.';

/** Three hourly runs that all said the same thing, between two real exchanges. */
const OPS_CHAT: Line[] = [
  said('Check the services every hour and only tell me when something is wrong.', 250),
  did(
    'ops-setup',
    'Done. I’ll run the health check on the hour and stay quiet unless one fails.',
    249
  ),
  ran('ops-run-1', 170),
  did('ops-quiet-1', QUIET, 169.5),
  ran('ops-run-2', 110),
  did('ops-quiet-2', QUIET, 109.5),
  ran('ops-run-3', 50),
  did('ops-quiet-3', QUIET, 49.5),
  said('Did last night’s deploy change anything?', 6),
  did(
    'ops-deploy',
    'No. The deploy finished at 2:14 AM, every check since has passed, and response times are where they were yesterday.',
    5,
    7 * 60,
    20
  ),
];

const LIVE = {
  startedAt: now - 107 * SEC,
  stepCount: 6,
  fileCount: 0,
  doing: 'Thinking',
  steps: [
    { at: now - 100 * SEC, kind: 'read', label: 'Read the deploy log' },
    { at: now - 60 * SEC, kind: 'command', label: 'Ran the health check' },
  ],
  lastSignAt: now,
};

const OPS = agent('ops', 'Ops', {
  color: 'teal',
  colorway: 'teal',
  icon: 'check',
  engine: 'codex',
  model: 'gpt-5.5',
  independence: 'go_hard',
  minutesAgo: 5,
  role: 'Keeps the services up and says when one isn’t.',
  preview: 'No. The deploy finished at 2:14 AM.',
});

const waiting = (minutesAgo: number) => ({
  minutesAgo,
  pendingApprovals: 1,
  status: { ...status('waiting', 'Waiting for your OK'), since: now - minutesAgo * MIN },
});

const working = (doing: string) => ({
  minutesAgo: 1,
  status: { ...status('working', doing), since: now - 90 * SEC },
});

/** Sixteen agents: more than the sidebar holds, some with names longer than a row. */
const TEAM = (ops: ReturnType<typeof agent> = OPS) => [
  agent('chief', 'Chief of Staff', {
    isMain: true,
    pinned: true,
    color: 'white',
    colorway: 'graphite',
    icon: 'mogbot',
    minutesAgo: 4,
    preview: 'Three things are moving.',
  }),
  ops,
  agent('native', 'Native App', {
    color: 'amber',
    colorway: 'mustard',
    icon: 'code',
    engine: 'codex',
    independence: 'go_hard',
    ...working('Building the iOS app'),
  }),
  agent('investors', 'Quarterly Investor Update Drafting and Review', {
    color: 'blue',
    colorway: 'navy',
    icon: 'search',
    ...waiting(4),
  }),
  agent('sites', 'Client Sites', {
    color: 'green',
    colorway: 'sage',
    icon: 'globe',
    ...waiting(11),
  }),
  agent('finance', 'Finance', {
    color: 'orange',
    colorway: 'orange',
    icon: 'money',
    ...working('Matching 31 payments against the October bank statement'),
  }),
  agent('social', 'Social Posts', {
    color: 'red',
    colorway: 'brick',
    icon: 'megaphone',
    ...working('Drafting Thursday’s posts'),
  }),
  agent('hiring', 'Hiring', { color: 'pink', colorway: 'pink', icon: 'people', ...waiting(16) }),
  agent('qa', 'QA', {
    color: 'purple',
    colorway: 'plum',
    icon: 'check',
    minutesAgo: 24,
    unread: 1,
    preview: 'Checkout passes on staging.',
  }),
  agent('research', 'Research', {
    color: 'blue',
    colorway: 'navy',
    icon: 'search',
    minutesAgo: 40,
    preview: 'Five pricing pages compared.',
  }),
  agent('support', 'Customer Support Inbox Triage', {
    color: 'teal',
    colorway: 'teal',
    icon: 'send',
    ...waiting(22),
  }),
  agent('legal', 'Contracts', { color: 'purple', minutesAgo: 90, preview: 'The NDA is signed.' }),
  agent('travel', 'Travel', { color: 'green', minutesAgo: 180, preview: 'Lisbon is booked.' }),
  agent('newsletter', 'Newsletter', { color: 'amber', ...waiting(30) }),
  agent('seo', 'Search Rankings', {
    color: 'red',
    minutesAgo: 60 * 30,
    preview: 'Up two places this week.',
  }),
  agent('books', 'Bookkeeping', { color: 'orange', minutesAgo: 60 * 50, preview: 'Closed.' }),
];

const commandsFor = (team: ReturnType<typeof TEAM>, lines: Line[]) => ({
  agents_overview: overview(team as never),
  agents_messages: (args: Record<string, unknown>) => (String(args.agentId) === 'ops' ? lines : []),
});

const TODOS = {
  count: 10,
  titles: [
    'Rotate the staging database password',
    'Reply to the hosting invoice',
    'Archive last quarter’s logs',
  ],
};

const openOps = { click: '[data-agent-id="ops"]' };

export const agentsPolishScenarios: Scenario[] = [
  {
    id: 'agents-polish-routines',
    title: 'Agents — a chat an hourly routine keeps answering the same way',
    looksRightWhen:
      'Ops’ chat. Between two real exchanges, the three hourly runs that all said the same thing are ONE calm centred line (“Routine · Services health check”, “Ran 3 times · same answer each time”, the answer once, and a quiet Show), never three identical bubbles. No shell path, no “$HOME”, no instruction cut off mid-word anywhere at rest. Centred lines, left replies and your right bubbles share one rhythm: the same gap around every centred line, a smaller one inside a turn. No lone time sits under a “Worked” line. The sidebar’s working rows have a blue dot (the panel’s), keys at rest.',
    requires: '.agent-chat .agent-quiet-runs',
    openSelector: AGENTS_TAB,
    steps: [openOps, { wait: 400 }],
    commands: commandsFor(TEAM(), OPS_CHAT),
  },
  {
    id: 'agents-polish-routines-open',
    title: 'Agents — the same chat with the quiet runs shown',
    looksRightWhen:
      'The line’s Show was clicked: the three runs are listed in full under it, each a “Routine · Services health check” line and its one-line answer, and the line now says Hide. Each routine line has its own quiet Show for the full instruction.',
    requires: '.agent-chat .agent-quiet-runs[data-open]',
    openSelector: AGENTS_TAB,
    steps: [openOps, { wait: 400 }, { click: '.agent-quiet-runs button' }, { wait: 300 }],
    commands: commandsFor(TEAM(), OPS_CHAT),
  },
  {
    id: 'agents-polish-routine-note',
    title: 'Agents — one routine run: its name, the instruction behind Show',
    looksRightWhen:
      'A single run of the routine: one centred line “Routine · Services health check” with a quiet “Show” after it, then its answer. The instruction (and the path in it) is not on screen until Show is clicked.',
    requires: '.agent-chat .agent-checkin',
    openSelector: AGENTS_TAB,
    steps: [openOps, { wait: 400 }],
    commands: commandsFor(TEAM(), [...OPS_CHAT.slice(0, 4), ...OPS_CHAT.slice(8)]),
  },
  {
    id: 'agents-polish-routine-note-open',
    title: 'Agents — one routine run with its instruction shown',
    looksRightWhen:
      'Show was clicked: the whole instruction is under the line, wrapped in the reading column and never cut with an ellipsis; the button says Hide.',
    requires: '.agent-chat .agent-checkin__note',
    openSelector: AGENTS_TAB,
    steps: [openOps, { wait: 400 }, { click: '.agent-checkin button' }, { wait: 200 }],
    commands: commandsFor(TEAM(), [...OPS_CHAT.slice(0, 4), ...OPS_CHAT.slice(8)]),
  },
  {
    id: 'agents-polish-sidebar-scrolled',
    title: 'Agents — a long list scrolled under the pinned Needs you row',
    looksRightWhen:
      'Sixteen agents in a short window, the list scrolled part-way. The pinned “Needs you” row stays put; the rows passing under it fade out softly beneath its lower edge (as they do into the footer), never a hard cut through a name or its chips. Long names end in an ellipsis before the time column; the Codex and Bold chips are whole or absent, never sliced.',
    requires: '[data-agent-id="books"]',
    openSelector: AGENTS_TAB,
    viewport: { width: 1440, height: 760 },
    steps: [openOps, { wait: 300 }, { scroll: '[data-agent-id="newsletter"]' }, { wait: 300 }],
    commands: commandsFor(TEAM(), OPS_CHAT),
  },
  {
    id: 'agents-polish-live-dock',
    title: 'Agents — the live row belongs to the composer',
    looksRightWhen:
      'Ops is working. Under the last reply and its “Worked 7 min · 20 steps” line there is a clear gap (24px), then the live row (“Thinking”, “6 steps · 1m 47s”, a quiet “View ›”) sitting 8px above the composer, the same width, corner and hairline as it: row and composer read as one stack. The key in the row is at rest (not lit); the words’ shimmer says working.',
    requires: '.agent-chat .agent-working__toggle',
    openSelector: AGENTS_TAB,
    steps: [openOps, { wait: 400 }],
    commands: commandsFor(
      TEAM({
        ...OPS,
        lastActivityAt: now - MIN,
        status: { ...status('working', null), since: LIVE.startedAt, work: LIVE },
      } as never),
      OPS_CHAT
    ),
  },
  {
    id: 'agents-polish-dock-stack',
    title: 'Agents — everything that docks above the composer is one stack',
    looksRightWhen:
      'The panel is closed, so the chat has its own bars. Above the composer, one stack with one 8px gap between its parts and the composer: the “things need you · Review” bar and the “10 to-dos from before this update” bar (one line, Show them, Clear, Keep in memory; not a card with a heavy title), each the composer’s width, corner and hairline. A clear 24px between the last chat line and the stack.',
    requires: '.agent-bars [data-testid="old-todos"]',
    openSelector: AGENTS_TAB,
    storage: { 'shipstudio.agents.activityAuto': '0' },
    steps: [openOps, { wait: 400 }],
    commands: { ...commandsFor(TEAM(), OPS_CHAT), agents_old_todos: TODOS },
  },
];
