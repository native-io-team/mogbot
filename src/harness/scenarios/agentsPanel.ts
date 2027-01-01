/**
 * The panel beside a chat (`components/agents/AgentActivity.tsx`): what needs
 * you, what is going on now, what was done. The team on the Chief's chat, one
 * agent on its own. Fictional (Northwind, a nine-agent team). Capture each
 * with `--theme light` and `--theme dark`.
 */

import { emit } from '@tauri-apps/api/event';
import type { Scenario } from '../types';
import { AGENTS_TAB, MIN, agent, msg, now, overview, status } from './agents';

const SEC = 1000;
type Line = ReturnType<typeof msg> & Record<string, unknown>;

/** A step `s` seconds into a turn that started `startMin` minutes ago. */
const at = (startMin: number, s: number) => now - startMin * MIN + s * SEC;
const step = (startMin: number, s: number, kind: string, label: string, extra = {}) => ({
  at: at(startMin, s),
  kind,
  label,
  ...extra,
});

/** A finished turn: started `startMin` ago, ran `secs`, `steps` steps. */
const worked = (startMin: number, secs: number, steps: number, files: string[] = []) => ({
  startedAt: at(startMin, 0),
  endedAt: at(startMin, secs),
  stepCount: steps,
  fileCount: files.length,
  files,
  steps: Array.from({ length: Math.min(steps, 3) }, (_, i) =>
    step(
      startMin,
      2 + i * 5,
      i === 0 ? 'read' : 'command',
      i === 0 ? 'Read the brief' : 'Ran a check'
    )
  ),
});

/** A reply that ended a turn `minutesAgo` ago. */
const did = (agentId: string, id: string, text: string, minutesAgo: number, secs = 41, steps = 3) =>
  msg('agent', text, minutesAgo, {
    id,
    agentId,
    work: worked(minutesAgo + secs / 60, secs, steps),
  }) as Line;

const ask = (agentId: string, id: string, minutesAgo: number, approval: Record<string, unknown>) =>
  msg('approval', '', minutesAgo, {
    id,
    agentId,
    approval: { requestId: `r-${id}`, detail: '', status: 'pending', ...approval },
  }) as Line;

const said = (agentId: string, text: string, minutesAgo: number) =>
  msg('user', text, minutesAgo, { agentId }) as Line;

const GO_LIVE = (minutesAgo: number) =>
  ask('sites', 'sites-golive', minutesAgo, {
    title: '3 steps to go live',
    plan: {
      why: 'The footer fix, live on northwind.studio.',
      actions: [
        { kind: 'push', summary: 'Push branch site/footer-links', target: 'northwind/site' },
        { kind: 'pr', summary: 'Open a pull request into main', target: 'northwind/site' },
        {
          kind: 'deploy',
          summary: 'Deploy northwind.studio to production',
          target: 'northwind.studio',
        },
      ],
    },
  });

const SEND = (minutesAgo: number) =>
  ask('leadgen', 'lead-send', minutesAgo, {
    title: 'Click “Send” on mail.google.com',
    summary: 'Click “Send” on mail.google.com — sends as you, to sam@harborandpine.example',
  });

const PAY = (minutesAgo: number) =>
  ask('finance', 'fin-pay', minutesAgo, {
    title: 'Pay $49.00 to Figma',
    summary: 'Pay $49.00 to Figma — the monthly seat, from the studio card',
    risk: 'high',
  });

const SUBMIT = (minutesAgo: number) =>
  ask('native', 'native-submit', minutesAgo, {
    title: 'Submit build 43 for App Review',
    summary: 'Submit build 43 for App Review — Apple will see it',
  });

const QUESTION = (minutesAgo: number) =>
  msg('agent', 'Two people want Thursday 2:00 PM.', minutesAgo, {
    id: 'hiring-q',
    agentId: 'hiring',
    blocks: {
      v: 1,
      items: [
        {
          kind: 'choices',
          summary: 'Dana Okafor / Luis Marin',
          question: 'Who gets Thursday 2:00 PM?',
          options: [
            { label: 'Dana Okafor', reply: 'Dana Okafor' },
            { label: 'Luis Marin', reply: 'Luis Marin' },
          ],
        },
      ],
    },
  }) as Line;

const QA_REPORT = (minutesAgo: number) =>
  msg('agent', 'All 42 checkout tests pass on staging.', minutesAgo, {
    id: 'qa-report',
    agentId: 'qa',
    work: worked(minutesAgo + 4, 4 * 60, 12),
    result: {
      id: 'res-checkout',
      version: 1,
      title: 'Checkout report',
      summary: 'All 42 checkout tests pass on staging. The card form takes 2.1s to appear.',
      items: [
        {
          kind: 'link',
          url: 'https://staging.northwind.example/checkout',
          label: 'Staging checkout',
        },
        { kind: 'link', url: 'https://staging.northwind.example/report', label: 'The report' },
      ],
      checked: ['42 tests pass', 'Paid with a test card', 'Phone and desktop widths'],
      notVerified: ['Real cards', 'Safari'],
    },
  }) as Line;

const PRICING_TEARDOWN = (minutesAgo: number) =>
  msg('agent', 'Four of five show one fixed price.', minutesAgo, {
    id: 'research-report',
    agentId: 'research',
    work: worked(minutesAgo + 6, 6 * 60, 9),
    result: {
      id: 'res-pricing',
      version: 1,
      title: 'Pricing pages compared',
      summary: 'Four of five show one fixed price. Only one still hides pricing behind a call.',
      checked: ['All five pages opened today'],
      notVerified: ['Prices behind a sign-in'],
    },
  }) as Line;

const NATIVE_LIVE = {
  engine: 'Codex',
  model: 'gpt-5-codex',
  startedAt: at(3.2, 0),
  stepCount: 6,
  fileCount: 1,
  doing: 'Building the iOS app',
  steps: [
    step(3.2, 4, 'read', 'Read the release checklist'),
    step(3.2, 19, 'edit', 'Edited app.json'),
    step(3.2, 41, 'command', 'Ran the type check'),
    step(3.2, 72, 'command', 'Installed the pods'),
    step(3.2, 90, 'command', 'Building the iOS app'),
  ],
  current: {
    kind: 'command',
    label: 'Building the iOS app',
    startedAt: at(3.2, 90),
    streams: true,
    canStop: true,
  },
  lastSignAt: now,
};

const live = (startMin: number, doing: string) => ({
  startedAt: at(startMin, 0),
  stepCount: 2,
  fileCount: 0,
  doing,
  steps: [step(startMin, 3, 'read', 'Read the brief')],
  current: {
    kind: 'tool',
    label: doing,
    startedAt: at(startMin, 6),
    streams: false,
    canStop: true,
  },
  lastSignAt: now,
});

const working = (startMin: number, doing: string, work: object = live(startMin, doing)) => ({
  status: { ...status('working', doing), since: at(startMin, 0), work },
});

const CHIEF = agent('chief', 'Chief of Staff', {
  isMain: true,
  pinned: true,
  color: 'white',
  colorway: 'graphite',
  icon: 'mogbot',
  minutesAgo: 4,
  role: 'Runs the other agents and keeps track of what’s in flight.',
  preview: 'On it. Three things are moving.',
});
const NATIVE = agent('native', 'Native App', {
  color: 'amber',
  colorway: 'mustard',
  icon: 'code',
  pinned: true,
});
const FINANCE = agent('finance', 'Finance', { color: 'orange', colorway: 'orange', icon: 'money' });
const SOCIAL = agent('social', 'Social Posts', {
  color: 'red',
  colorway: 'brick',
  icon: 'megaphone',
});
const LEADGEN = agent('leadgen', 'Lead Gen', { color: 'teal', colorway: 'teal', icon: 'send' });
const SITES = agent('sites', 'Client Sites', { color: 'green', colorway: 'sage', icon: 'globe' });
const HIRING = agent('hiring', 'Hiring', { color: 'pink', colorway: 'pink', icon: 'people' });
const QA = agent('qa', 'QA', { color: 'purple', colorway: 'plum', icon: 'check' });
const RESEARCH = agent('research', 'Research', { color: 'blue', colorway: 'navy', icon: 'search' });

const waitingOn = (minutesAgo: number, cards = 1) => ({
  minutesAgo,
  pendingApprovals: cards,
  status: { ...status('waiting', 'Waiting for your OK'), since: now - minutesAgo * MIN },
});

const CHIEF_CHAT = [
  said('chief', 'How did this morning’s outreach go?', 9),
  did(
    'chief',
    'chief-1',
    'Lead Gen found 12 new studios and drafted intros for the best four. Two replied already; both want a call next week.',
    8,
    41,
    3
  ),
  said('chief', 'Get the footer fix live on Northwind, and get build 43 onto TestFlight.', 5),
  did(
    'chief',
    'chief-2',
    'On it. Client Sites has the footer fix ready and needs your OK to go live. Native App is building 43. QA’s checkout report is ready for you to look at.',
    4,
    22,
    4
  ),
];

/** The lines every state shares: what each agent finished earlier today. */
const EARLIER: Record<string, Line[]> = {
  sites: [
    said('sites', 'And the footer year is still 2024.', 54),
    did('sites', 'sites-year', 'Footer year updated to 2026', 52),
  ],
  leadgen: [did('leadgen', 'lead-intros', 'Sent 4 intros, two replied', 62, 180, 9)],
  native: [
    did('native', 'native-38', 'Version bumped.', 310, 38, 2),
    did('native', 'native-42', 'Build 42 is on TestFlight', 180, 120, 8),
  ],
  hiring: [did('hiring', 'hiring-screen', 'Screened 6, three worth a call', 240, 300, 11)],
};

interface State {
  agents: ReturnType<typeof agent>[];
  lines: Record<string, Line[]>;
}

/** The team's commands for a state: answering a card or "Looks good" updates what the next read says. */
function team({ agents, lines: seed }: State) {
  const lines: Record<string, Line[]> = Object.fromEntries(
    Object.entries(seed).map(([id, list]) => [id, [...list].sort((a, b) => a.ts - b.ts)])
  );
  const pending = (id: string) =>
    (lines[id] ?? []).filter(
      (m) => (m.approval as { status?: string } | undefined)?.status === 'pending'
    );
  return {
    agents_overview: () =>
      overview(agents.map((a) => ({ ...a, pendingApprovals: pending(a.id).length })) as never),
    agents_messages: (args: Record<string, unknown>) => lines[String(args.agentId)] ?? [],
    agents_open_cards: (args: Record<string, unknown>) => pending(String(args.agentId)),
    agents_answer_approval: (args: Record<string, unknown>) => {
      for (const [id, list] of Object.entries(lines)) {
        lines[id] = list.map((m) => {
          const approval = m.approval as { requestId?: string } | undefined;
          if (approval?.requestId !== args.requestId) return m;
          const next = {
            ...m,
            approval: { ...approval, status: args.allow ? 'allowed' : 'denied' },
          };
          void emit('agents://message', next);
          return next;
        });
      }
      void emit('agents://registry', {});
    },
    agents_result_reviewed: (args: Record<string, unknown>) => {
      const id = String(args.agentId);
      lines[id] = (lines[id] ?? []).map((m) => {
        const card = m.result as { id?: string } | undefined;
        if (card?.id !== args.resultId) return m;
        const next = { ...m, result: { ...card, reviewed: true } };
        void emit('agents://message', next);
        return next;
      });
    },
  };
}

/** Five wait, three work: the busy afternoon. */
const BUSY: State = {
  agents: [
    CHIEF,
    {
      ...NATIVE,
      minutesAgo: 3,
      ...working(3.2, 'Building the iOS app', NATIVE_LIVE),
      preview: 'Building the iOS app',
    },
    { ...FINANCE, ...working(2.08, 'Matching 31 payments') },
    { ...SOCIAL, ...working(0.8, 'Drafting Thursday’s posts') },
    { ...LEADGEN, ...waitingOn(4) },
    { ...SITES, ...waitingOn(11) },
    {
      ...HIRING,
      lastActivityAt: now - 16 * MIN,
      status: { ...status('waiting', 'Waiting for your answer'), since: now - 16 * MIN },
    },
    { ...QA, lastActivityAt: now - 24 * MIN, unread: 1, preview: 'Checkout passes on staging.' },
    {
      ...RESEARCH,
      lastActivityAt: now - 40 * MIN,
      unread: 1,
      preview: 'Five pricing pages compared.',
    },
  ].map((a) =>
    'minutesAgo' in a ? { ...a, lastActivityAt: now - a.minutesAgo * MIN } : a
  ) as never,
  lines: {
    chief: CHIEF_CHAT,
    sites: [...EARLIER.sites, GO_LIVE(11)],
    leadgen: [...EARLIER.leadgen, SEND(4)],
    native: EARLIER.native,
    hiring: [...EARLIER.hiring, said('hiring', 'Book the Thursday interviews.', 18), QUESTION(16)],
    qa: [QA_REPORT(24)],
    research: [PRICING_TEARDOWN(40)],
  },
};

/** Seven wait, one works. */
const MANY: State = {
  agents: [
    { ...CHIEF, preview: 'Build 43 is ready; it needs your OK.', lastActivityAt: now - 12 * MIN },
    { ...SOCIAL, ...working(0.8, 'Drafting Thursday’s posts') },
    { ...SITES, ...waitingOn(23), lastActivityAt: now - 23 * MIN },
    { ...LEADGEN, ...waitingOn(21), lastActivityAt: now - 21 * MIN },
    { ...FINANCE, ...waitingOn(16), lastActivityAt: now - 16 * MIN },
    { ...NATIVE, ...waitingOn(12), lastActivityAt: now - 12 * MIN },
    {
      ...HIRING,
      lastActivityAt: now - 9 * MIN,
      status: { ...status('waiting', 'Waiting for your answer'), since: now - 9 * MIN },
    },
    { ...QA, lastActivityAt: now - 6 * MIN, unread: 1 },
    { ...RESEARCH, lastActivityAt: now - 2 * MIN, unread: 1 },
  ] as never,
  lines: {
    chief: CHIEF_CHAT,
    sites: [...EARLIER.sites, GO_LIVE(23)],
    leadgen: [...EARLIER.leadgen, SEND(21)],
    finance: [PAY(16)],
    native: [...EARLIER.native, SUBMIT(12)],
    hiring: [...EARLIER.hiring, QUESTION(9)],
    qa: [QA_REPORT(6)],
    research: [PRICING_TEARDOWN(2)],
  },
};

/** Nothing waits; one works. */
const CALM: State = {
  agents: [
    { ...CHIEF, preview: 'Nothing is waiting on you.', lastActivityAt: now - 2 * MIN },
    { ...NATIVE, ...working(6.67, 'Uploading build 43'), lastActivityAt: now - 6 * MIN },
    { ...SITES, lastActivityAt: now - 9 * MIN },
    { ...QA, lastActivityAt: now - 14 * MIN },
    { ...LEADGEN, lastActivityAt: now - 21 * MIN },
    { ...HIRING, lastActivityAt: now - 38 * MIN },
    { ...FINANCE, lastActivityAt: now - 60 * MIN },
    { ...SOCIAL, lastActivityAt: now - 2 * 24 * 60 * MIN },
    { ...RESEARCH, lastActivityAt: now - 2 * 24 * 60 * MIN },
  ] as never,
  lines: {
    chief: [
      said('chief', 'Anything else I should know before lunch?', 3),
      did(
        'chief',
        'chief-calm',
        'Nothing is waiting on you. The footer fix is live, checkout passes on staging, and build 43 is uploading now. I’ll tell you when it’s on TestFlight.',
        2,
        18,
        2
      ),
    ],
    sites: [did('sites', 'sites-live', 'The footer fix is live', 9)],
    qa: [did('qa', 'qa-pass', 'Checkout passes: 42 passed', 14, 240, 12)],
    leadgen: [did('leadgen', 'lead-harbor', 'Sent the intro to Harbor & Pine', 21)],
    hiring: [did('hiring', 'hiring-dana', 'Dana has Thursday 2:00 PM', 38)],
    finance: [did('finance', 'fin-oct', 'October is reconciled: 48 of 48', 60, 360, 20)],
  },
};

/** Client Sites, three minutes into the footer links, held for a push; QA is helping. */
const SITES_LIVE = {
  engine: 'Claude Code',
  account: 'work@acme.com',
  model: 'claude-opus-5-5',
  startedAt: at(3, 0),
  stepCount: 9,
  fileCount: 1,
  doing: 'Waiting for your OK',
  steps: [
    step(3, 2, 'read', 'Read Footer.tsx'),
    step(3, 21, 'web', 'Browsed staging.northwind.studio'),
    step(3, 96, 'edit', 'Edited Footer.tsx'),
    step(3, 112, 'screenshot', 'Took a screenshot of the footer'),
    step(3, 130, 'command', 'Ran npm test · 42 passed'),
    step(3, 134, 'message', 'Asked QA to check every link on staging', { agentId: 'qa' }),
  ],
  lastSignAt: now,
};
const QA_HELPING = {
  startedAt: at(0.8, 0),
  stepCount: 2,
  fileCount: 0,
  doing: 'Checking 14 footer links',
  steps: [step(0.8, 4, 'web', 'Browsed staging.northwind.studio')],
  current: {
    kind: 'web',
    label: 'Checking 14 footer links',
    startedAt: at(0.8, 12),
    streams: false,
    canStop: true,
  },
  lastSignAt: now,
};
const SITES_RESULT = msg('agent', 'The cards stack below 640px.', 34, {
  id: 'sites-pricing',
  agentId: 'sites',
  work: { ...worked(40, 6 * 60, 14, ['PricingTable.tsx', 'pricing.css']) },
  result: {
    id: 'res-pricing-fix',
    version: 1,
    title: 'Pricing page mobile fix',
    summary: 'The cards stack below 640px and the “Most popular” badge no longer covers the price.',
    checked: ['Tests and lint pass', '390px and 768px wide'],
    notVerified: ['Safari on a real phone'],
  },
}) as Line;

const AGENT_VIEW: State = {
  agents: [
    {
      ...SITES,
      ...waitingOn(1),
      status: { ...status('waiting', 'Waiting for your OK'), since: at(3, 0), work: SITES_LIVE },
    },
    { ...QA, ...working(0.8, 'Checking 14 footer links', QA_HELPING), lastActivityAt: now - MIN },
    { ...CHIEF },
    {
      ...NATIVE,
      ...working(3.2, 'Building the iOS app', NATIVE_LIVE),
      lastActivityAt: now - 3 * MIN,
    },
    { ...LEADGEN, ...waitingOn(11) },
    { ...FINANCE, lastActivityAt: now - 40 * MIN },
    { ...HIRING },
    { ...SOCIAL, lastActivityAt: now - 2 * 24 * 60 * MIN },
    { ...RESEARCH, lastActivityAt: now - 2 * 24 * 60 * MIN },
  ] as never,
  lines: {
    chief: CHIEF_CHAT,
    sites: [
      said('sites', 'The pricing cards overlap on mobile. Can you fix it and show me?', 41),
      SITES_RESULT,
      said('sites', 'And the footer year is still 2024.', 12),
      {
        ...did('sites', 'sites-year', 'Updated to 2026.', 10),
        work: worked(10.7, 41, 3, ['Footer.tsx']),
      },
      said(
        'sites',
        'Now check every footer link on staging, fix what’s broken and put it live.',
        3.1
      ),
      ask('sites', 'sites-push', 1, {
        title: 'Push branch site/footer-links',
        summary: 'Others will see this on GitHub · northwind/site',
        tool: 'Bash',
        input: { command: 'git push origin site/footer-links' },
        detail: 'git push origin site/footer-links',
      }),
    ],
    leadgen: [...EARLIER.leadgen, SEND(11)],
  },
};

/* A turn driving the browser (seen in the real app): a run of steps that
   used to read alike, a remark made on the way, and long turns behind it. */
const CHROME = 'in your Chrome · localhost';
const BROWSER_LIVE = {
  engine: 'Claude Code',
  model: 'claude-opus-5-5',
  startedAt: at(1.3, 0),
  stepCount: 14,
  fileCount: 0,
  steps: [
    step(1.3, 3, 'read', 'Read script.js'),
    step(1.3, 5, 'read', 'Read script.js'),
    step(1.3, 9, 'web', `Opened a page ${CHROME}`),
    step(1.3, 14, 'screenshot', `Took a screenshot ${CHROME}`),
    step(1.3, 19, 'web', `Clicked ${CHROME}`),
    step(1.3, 24, 'screenshot', `Took a screenshot ${CHROME}`),
    step(1.3, 29, 'screenshot', `Took a screenshot ${CHROME}`),
    step(1.3, 35, 'screenshot', `Took a screenshot ${CHROME}`),
    step(1.3, 41, 'screenshot', `Took a screenshot ${CHROME}`),
    step(1.3, 48, 'web', `Typed in a field ${CHROME}`),
    step(1.3, 53, 'web', `Read the page ${CHROME}`),
    step(1.3, 58, 'web', `Read the page ${CHROME}`),
    step(1.3, 66, 'web', `Clicked ${CHROME}`),
    step(1.3, 72, 'screenshot', `Took a screenshot ${CHROME}`, { endedAt: now - 2 * SEC }),
  ],
  lastSignAt: now - 2 * SEC,
};
const LONG_TURN = {
  ...worked(19, 7 * 60, 388),
  steps: Array.from({ length: 60 }, (_, i) =>
    step(
      19,
      300 + i * 2,
      i % 6 === 0 ? 'read' : i % 6 === 4 ? 'web' : 'screenshot',
      i % 6 === 0
        ? 'Read script.js'
        : i % 6 === 4
          ? `Clicked ${CHROME}`
          : `Took a screenshot ${CHROME}`
    )
  ),
};
const BROWSER_VIEW: State = {
  agents: [
    {
      ...SITES,
      status: { ...status('working', 'Thinking'), since: at(1.3, 0), work: BROWSER_LIVE },
      lastActivityAt: now,
    },
    { ...CHIEF },
    { ...QA, lastActivityAt: now - 50 * MIN },
  ] as never,
  lines: {
    chief: CHIEF_CHAT,
    sites: [
      said('sites', 'Make the joystick fit a phone and show me before and after.', 31),
      msg('agent', 'Both sizes are in the result.', 26.5, {
        id: 'sites-joystick-result',
        agentId: 'sites',
        result: {
          id: 'res-joystick',
          version: 1,
          title: 'Joystick fits a phone',
          summary: 'The joystick and the two buttons fit a 390px screen.',
          reviewed: true,
        },
      }) as Line,
      { ...did('sites', 'sites-joystick', 'Done.', 26), work: worked(30, 4 * 60, 37) },
      said('sites', 'Now beat the local opponent on hard and tell me what it took.', 19.2),
      { ...did('sites', 'sites-long', 'It took three tries.', 12), work: LONG_TURN },
      said('sites', 'Check the menu still opens on the play page.', 1.4),
      msg(
        'agent',
        'The menu opens, but the close button sits under the score on a narrow screen, so I am checking each size from 320px up before changing anything.',
        0.6,
        { id: 'sites-remark', agentId: 'sites' }
      ) as Line,
    ],
  },
};

const openChief = { click: '[data-agent-id="chief"]' };
const openSites = { click: '[data-agent-id="sites"]' };
const PANEL = '.agent-activity';

export const agentsPanelScenarios: Scenario[] = [
  {
    id: 'agents-panel-chief-busy',
    title: 'Agents — the Chief’s chat: the team panel, five waiting and three working',
    looksRightWhen:
      'The Chief’s chat was opened and nothing else clicked. A panel is open on the right: a small team tile on the list’s left edge, “Team”, “3 working”, and a panel button that closes it, its glyph ending on the times’ edge. Three plain headers, each with one row shape (key · what in 13px, over whose it is in 12px · right-aligned time): “Needs you 5” with “3 agents” at its right (the bell’s and the sidebar’s number) and ONE card open (Client Sites’ key and name, an amber dot and “Waiting 11m”, “The footer fix, live on northwind.studio” with “3 steps · one OK covers them for an hour after the last step, 8 hours at most” under it, its three steps (no separate “Why:” line), what the OK covers, “1 of 5” at the foot’s left, Deny and “Allow all 3” at its right), then two rows (Lead Gen, Hiring; no request is cut short) and “Show 2 more ›” on the rows’ text edge; “Now 3” (Native App, Finance, Social Posts, each with a blue dot and a ticking timer); “Done” (finished titles in the secondary colour, each with the time it ended) and “Earlier today ›”. Every key is the app’s ordinary keycap, none lit. The chat shows no card and no “things need you” bar above the composer. Focus is in the message box.',
    requires: `${PANEL}[data-scope="team"] .activity-card`,
    openSelector: AGENTS_TAB,
    steps: [openChief],
    commands: team(BUSY),
  },
  {
    id: 'agents-panel-chief-calm',
    title: 'Agents — the Chief’s chat: nothing needs you',
    looksRightWhen:
      'The team panel says “Team · 1 working”. It starts with “Now 1” (Native App, “Uploading build 43”, a blue dot and its timer): no “Nothing needs you” line, no Needs you header, no empty box. Then “Done” (Client Sites, QA, Lead Gen, each with the time it ended) and “Earlier today ›”.',
    requires: `${PANEL}[data-scope="team"] .activity-row[data-tone="done"]`,
    openSelector: AGENTS_TAB,
    steps: [openChief],
    commands: team(CALM),
  },
  {
    id: 'agents-panel-many-waiting',
    title: 'Agents — the Chief’s chat: seven things waiting',
    looksRightWhen:
      '“Team · 1 working”. “Needs you 7”: one open card (“1 of 7”), two rows, and “Show 4 more ›”; the list never grows past that by itself, so Now stays in reach. Finance’s payment row is shaped like the others. “Now 1”, then Done.',
    requires: `${PANEL}[data-scope="team"] .activity-more`,
    openSelector: AGENTS_TAB,
    steps: [openChief],
    commands: team(MANY),
  },
  {
    id: 'agents-panel-chief-drill',
    title: 'Agents — a Now row opens that agent’s steps in the panel, with a way back',
    looksRightWhen:
      'Native App’s row under Now was clicked. The panel now says Native App, “Working · 3m …” with a back arrow in the header’s left inset (the key and the name sit where the team’s did) and Stop at the right. “Now” with “6 steps” at its right, one muted line “Ran on Codex · gpt-5-codex” (what this turn ran on), its steps with their times and the running one (blue dot, bold) last; “Done” with its two earlier turns today, each “› Worked … · N steps” with the time it ended. The Chief’s chat beside it has its “things need you” bar back, since the panel is no longer listing them.',
    requires: `${PANEL}[data-scope="agent"] .agent-activity__back`,
    openSelector: AGENTS_TAB,
    steps: [openChief, { click: `${PANEL} .activity-row[data-tone="now"]` }],
    commands: team(BUSY),
  },
  {
    id: 'agents-panel-agent',
    title: 'Agents — an agent’s own chat: its requests, its steps, its earlier turns',
    looksRightWhen:
      'Client Sites’ chat. The panel says Client Sites, “Waiting for you”, Stop. “Needs you 2” with “1 to review” at the right: the push open as a card (its title, an amber dot and “Waiting 1m” on the same line, why, “1 of 2”, Deny / Allow) and one line under it, “Pricing page mobile fix, ready to review”, with no key or name (they are all its own). “Now” with “9 steps”: one muted line “Ran on Claude Code · work@acme.com · Opus” (what this turn ran on), its steps, QA’s steps nested under the one that asked it (QA’s key, name, “Working · …”), and a last row with an amber dot. “Done”: two rows, “› Worked 41s · 3 steps · edited 1 file” and “› Worked 6 min · 14 steps · edited 2 files”, each with its time. In the chat, where the push card would be, one quiet centred line; no bar above the composer.',
    requires: `${PANEL}[data-scope="agent"] .activity-card`,
    openSelector: AGENTS_TAB,
    steps: [openSites],
    commands: team(AGENT_VIEW),
  },
  {
    id: 'agents-panel-browser-turn',
    title: 'Agents — a turn driving the browser: each step says what it did, runs folded',
    looksRightWhen:
      'Client Sites’ chat, working. Now: no column of identical rows. “Read script.js ×2”, “Opened a page in your Chrome · localhost”, a screenshot, “Clicked …”, “Took a screenshot in your Chrome · localhost ×4” as one row with a muted count, “Typed in a field …”, “Read the page … ×2”, “Clicked …”, a screenshot. The remark it made on the way is two lines at most with “Show all”. The row above the message box and its sidebar row say the newest step’s words (“Took a screenshot in your Chrome · localhost”), not “Thinking”. Done: “Now beat the local opponent on hard and tell… · 7 min” and “Joystick fits a phone · 4 min”, each with its time at the right; no “Worked … steps” repeated.',
    requires: `${PANEL}[data-scope="agent"] .agent-work__run`,
    openSelector: AGENTS_TAB,
    steps: [openSites],
    commands: team(BROWSER_VIEW),
  },
  {
    id: 'agents-panel-long-turn',
    title: 'Agents — a 388-step turn opened: a dozen rows under one line',
    looksRightWhen:
      'The first Done row is open. One muted line, “370 earlier steps · Show the last 42”, then twelve rows at most, runs of screenshots folded with their count. Never a wall of rows, never two “earlier steps” lines.',
    requires: `${PANEL} .activity-turn[aria-expanded="true"]`,
    openSelector: AGENTS_TAB,
    steps: [openSites, { click: `${PANEL} .activity-turn` }],
    commands: team(BROWSER_VIEW),
  },
  {
    id: 'agents-panel-closed',
    title: 'Agents — the panel closed: the chat is as it always was',
    looksRightWhen:
      'Client Sites’ chat with the panel closed by the user. No panel. The push request is the chat’s own full card again (Deny / Allow), and the “1 more thing needs you · Review” bar is back above the composer.',
    requires: '.agent-chat .agent-approval[data-status="pending"]',
    openSelector: AGENTS_TAB,
    storage: { 'shipstudio.agents.activityAuto': '0' },
    steps: [openSites],
    commands: team(AGENT_VIEW),
  },
  {
    id: 'agents-panel-result',
    title: 'Agents — a finished result open as the card: View details and Looks good',
    looksRightWhen:
      'The Research row under Needs you was clicked: its result is the open card now. Research’s key and name, an amber dot and how long it has waited; the title “Pricing pages compared”, its summary in two lines at most, one quiet trust line (“Says it checked 1” and, with a question-mark icon, “1 not verified”), then its place (“4 of 5”) at the left and “View details” and a neutral “Looks good” at the right. No Allow or Deny. The go-live card is a row now.',
    requires: `${PANEL} .activity-card[data-kind="result"]`,
    openSelector: AGENTS_TAB,
    steps: [
      openChief,
      { click: `${PANEL} .activity-needs .activity-more` },
      { click: `${PANEL} .activity-row[data-tone="wait"]`, text: 'Pricing pages compared' },
    ],
    commands: team(BUSY),
  },
];
