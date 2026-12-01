/**
 * Agents mode: the Grok Bot-style chat. Populated with a believable team so
 * truncation, ordering, badges and the agent-to-agent lines are reviewable.
 */

import { emit } from '@tauri-apps/api/event';
import type { Scenario } from '../types';
import { workspaceCommands, WORKSPACE_PROJECT } from './workspace';
import { remoteStatus } from './remote';
import { EMPTY_EXPORT_PREVIEW } from './base';
import { onlyFirst, several } from '../fixtures/conversations';

export const MIN = 60_000;
const DEMO_HOME = '/harness/agents-demo';
export const now = Date.now();

/** Tomorrow at a local wall-clock time, so fixtures agree with their own "at 9:00 AM". */
const tomorrowAt = (hour: number, minute = 0) => {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
};

/** The last Friday of the month `ahead` months from now, at a local time. */
const lastFridayAt = (ahead: number, hour: number, minute = 0) => {
  const d = new Date(now);
  d.setDate(1);
  d.setMonth(d.getMonth() + ahead + 1, 0);
  d.setDate(d.getDate() - ((d.getDay() - 5 + 7) % 7));
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
};

/** A monthly routine, as `schedule::Repeat::Monthly` stores one. */
const MONTHLY_CLOSE = {
  id: 'ci4',
  note: 'Close the month: chase anything unpaid and send me the totals.',
  repeat: { kind: 'monthly', months: 1, on: { nth: -1, weekday: 5 }, hour: 16, minute: 0 },
  nextAt: lastFridayAt(now < lastFridayAt(0, 16) ? 0 : 1, 16),
  createdAt: now - 40 * 24 * 60 * 60_000,
  paused: false,
};

/** The way into import while it's undecided: the one-time card at the top of the Chief's chat. */
const IMPORT_STARTER = '[data-import-choice-bring]';

/** A reply Grok Bot might paste back: prose around two numbered blocks. */
const PASTED_REPLY = [
  'Here is everything, in two parts.',
  '',
  'Part 1 of 2',
  '```json',
  '{"source": "Grok Bot", "agents": [{"name": "Chief", "is_main": true, "role": "Runs my week"}]}',
  '```',
  '',
  'Part 2 of 2',
  '```json',
  '{"source": "Grok Bot", "agents": [{"name": "Finance"}, {"name": "Travel"}, {"name": "Inbox"}]}',
  '```',
].join('\n');

/** One agent as `agents_import_*_preview` describes it (`import_export::PreviewAgent`). */
const exportAgent = (name: string, role: string, routines = 1, memoryLines = 2) => ({
  name,
  role,
  instructionsChars: 640,
  memoryLines,
  routines,
  watches: name === 'Inbox' ? 2 : 0,
  apps: name === 'Inbox' ? 1 : 0,
});

/** A reply with three agents and its main one, four things still missing. */
const EXPORT_PREVIEW_GAPS = {
  ...EMPTY_EXPORT_PREVIEW,
  source: 'Grok Bot',
  format: 'Pasted reply',
  agents: [
    exportAgent('Finance', 'Tracks spending, invoices and rent'),
    exportAgent('Travel', 'Books flights and hotels within my rules', 0),
    exportAgent('Inbox', 'Triages email and drafts replies for me to send', 2, 0),
  ],
  main: 'Atlas',
  about: [
    ['People and contacts', 3],
    ['Preferences and standing rules', 1],
  ] as [string, number][],
  masked: 1,
  gaps: [
    'part 2 of 2',
    'Travel: what it watches for and the apps it uses',
    'my ongoing tasks and projects ("about_me"."tasks")',
    'the conversations still open ("about_me"."threads")',
  ],
  followUp:
    'Thanks. Some things are still missing:\n- part 2 of 2\n- Travel: what it watches for and the apps it uses\n- my ongoing tasks and projects ("about_me"."tasks")\n- the conversations still open ("about_me"."threads")\n\nSend just these as another ```json block in the same shape as before, using the same agent names ("agents" with only the fields that were missing, "about_me" with only the missing lists). Word for word, [] where there\'s truly nothing, no passwords or keys. Set "complete": true only when nothing at all is left out.',
};

/** A big team: twelve agents. */
const EXPORT_PREVIEW_LONG = {
  ...EXPORT_PREVIEW_GAPS,
  gaps: [] as string[],
  followUp: null as string | null,
  agents: [
    'Finance',
    'Travel',
    'Inbox',
    'Health',
    'Research',
    'Home',
    'Writing',
    'Investor Updates',
    'Hiring',
    'Reading List',
    'Family',
    'Garden',
  ].map((name, i) => exportAgent(name, `Looks after ${name.toLowerCase()}`, i % 3)),
};

/** `~/.openclaw` with two workspaces. */
const EXPORT_PREVIEW_OPENCLAW = {
  ...EMPTY_EXPORT_PREVIEW,
  source: 'OpenClaw',
  format: 'OpenClaw workspace',
  agents: [exportAgent('Molty', '', 0, 14), exportAgent('Desk', '', 1, 3)],
  about: [['Personal facts', 1]] as [string, number][],
  read: ['openclaw.json (agent names only)', 'workspace/AGENTS.md', 'workspace/SOUL.md'],
  skipped: [
    'OpenClaw’s scheduled jobs. Newer versions keep them in a database this can’t read: ask OpenClaw to list them, then ask each agent here to set up its own.',
  ],
};

/** The connector panel's way to the fallback: pasting a reply. */
const PASTE_LINK = '.agents-import__footer .agents-import__note button';

const IMPORT_BUTTON = '.agents-import__footer .button--strong:not(:disabled)';

/** One of the other app's agents as `agents_other_app_preview` describes it. */
const otherAgent = (
  sourceId: string,
  name: string,
  role: string,
  color: string,
  over: Record<string, unknown> = {}
) => ({
  sourceId,
  name,
  role,
  color,
  isMain: false,
  plan: 'new',
  instructions: `You are my ${name.toLowerCase()} agent. ${role}.\n\nAsk before spending money or sending anything on my behalf.`,
  memory: ['Prefers mornings for anything that needs focus', 'Lives in Lisbon'],
  messages: 31,
  attachments: 0,
  routines: [] as { schedule: string; what: string }[],
  secrets: [] as string[],
  rules: [] as string[],
  bytes: 2_400_000,
  projectMissing: false,
  ...over,
});

/** An import with Grok over the connector (`agents_import_talk`, a `connector::Gate`). */
const IMPORT_TALK = {
  id: 'talk1',
  source: 'Grok',
  chiefId: 'chief',
  state: 'interviewing',
  startedAt: now - 6 * MIN,
  lastAt: now - MIN,
  exchanges: 4,
  staged: ['Finance', 'Travel'],
  imported: [] as string[],
  busy: false,
};
export const gateWith = (talk: Record<string, unknown> | null, armed = false) => ({
  armed,
  talk: talk ? { ...IMPORT_TALK, ...talk } : null,
});

/** The other app on this Mac with a team of five: two new, the Chief to merge, one done, one blocked. */
const OTHER_APP_PREVIEW = {
  appName: 'Ship Studio',
  source: '/Users/you/ShipStudio/.shipstudio/agents',
  totalBytes: 9_600_000,
  sameVolume: true,
  freeBytes: 210_000_000_000,
  enoughSpace: true,
  agents: [
    otherAgent('c0', 'Chief of Staff', 'Runs the team', 'white', {
      isMain: true,
      plan: 'merge',
      messages: 214,
      memory: ['Lives in Lisbon', 'Has two cats', 'Prefers short replies'],
      routines: [{ schedule: 'every weekday at 8:00 AM', what: 'Brief me on the day.' }],
      rules: ['npm test'],
    }),
    otherAgent('f1', 'Finance', 'Tracks spending and chases invoices', 'green', {
      messages: 86,
      attachments: 4,
      memory: ['Accountant is Sam', 'Invoices go out on the 1st', 'Reports in EUR'],
      routines: [
        { schedule: 'every 2 hours', what: 'Check for new invoices.' },
        { schedule: 'every Monday at 9:00 AM', what: 'Send me last week’s spending.' },
      ],
      secrets: ['Stripe key', 'Bank login'],
      rules: ['git push', 'example-bank.com'],
      project: '/Users/you/ShipStudio/books',
    }),
    otherAgent('t1', 'Travel', 'Plans trips and keeps bookings straight', 'blue', {
      routines: [{ schedule: 'every Friday at 5:00 PM', what: 'Check next week’s flights.' }],
    }),
    otherAgent('r1', 'Research', 'Reads so you don’t have to', 'purple', {
      plan: 'imported',
      reason: 'Already brought over.',
    }),
    otherAgent('i1', 'Inbox', 'Triage email', 'orange', {
      plan: 'skip',
      reason: 'You already have an agent called Inbox here. Rename one, then import again.',
    }),
  ],
};

export const status = (state: 'idle' | 'working' | 'waiting', activity: string | null = null) => ({
  state,
  activity,
  since: state === 'idle' ? null : now - 2 * MIN,
});

export const agent = (
  id: string,
  name: string,
  over: Record<string, unknown> & { minutesAgo?: number } = {}
) => {
  const { minutesAgo = 60, ...rest } = over;
  return {
    id,
    name,
    role: '',
    shape: 0,
    color: 'purple',
    isMain: false,
    pinned: false,
    hidden: false,
    sessionId: 'session',
    createdAt: now - 30 * 24 * 60 * MIN,
    lastActivityAt: now - minutesAgo * MIN,
    preview: null,
    unread: 0,
    pendingApprovals: 0,
    engine: 'claude' as 'claude' | 'codex',
    model: null as string | null,
    muted: false,
    status: status('idle'),
    // Served by the harness's dev server, so attachment images load over HTTP.
    home: DEMO_HOME,
    ...rest,
  };
};

export const TEAM = [
  agent('chief', 'Chief of Staff', {
    isMain: true,
    // Created pinned: the one agent you're told to talk to doesn't move.
    pinned: true,
    shape: 5,
    // The app's accent; its key is the app's mark on Graphite (`keys::fill`).
    color: 'white',
    colorway: 'graphite',
    icon: 'mogbot',
    minutesAgo: 3,
    role: 'Runs the other agents and keeps track of what’s in flight.',
    preview: 'Acme’s staging deploy is green. Want me to have Acme Site open the PR?',
  }),
  agent('acme', 'Acme Site', {
    shape: 0,
    color: 'green',
    minutesAgo: 4,
    role: 'Owns the Acme marketing site rebuild in ~/ShipStudio/acme-marketing.',
    status: status('working', 'Editing PricingTable.tsx'),
    preview: 'Fixing the pricing table on mobile now.',
  }),
  agent('finance', 'Finance', {
    shape: 1,
    color: 'orange',
    minutesAgo: 40,
    unread: 2,
    checkIns: [
      {
        id: 'ci1',
        note: 'See whether Northwind paid the $4,200 invoice; if not, draft a firmer reminder.',
        nextAt: tomorrowAt(9),
        createdAt: now - 60 * MIN,
        paused: false,
      },
      {
        id: 'ci2',
        note: 'Brief me on what came in and went out yesterday, and anything overdue.',
        repeat: { kind: 'days', days: [1, 2, 3, 4, 5], hour: 9, minute: 0 },
        nextAt: tomorrowAt(9),
        createdAt: now - 7 * 24 * 60 * MIN,
        paused: false,
      },
      {
        id: 'ci3',
        note: 'Reconcile the month against the bank export.',
        repeat: { kind: 'days', days: [1], hour: 8, minute: 30 },
        nextAt: now + 5 * 24 * 60 * MIN,
        createdAt: now - 30 * 24 * 60 * MIN,
        paused: true,
      },
    ],
    role: 'Invoices, expenses and the books.',
    preview: 'Two invoices are overdue: Northwind ($4,200) and Globex ($1,150).',
  }),
  agent('leadgen', 'Lead Gen', {
    shape: 8,
    color: 'teal',
    minutesAgo: 90,
    role: 'Finds and qualifies agency leads.',
    status: status('waiting', 'Waiting for your OK'),
    preview: 'Needs your OK: Send an email · Gmail',
  }),
  agent('native', 'Native App', {
    shape: 2,
    color: 'amber',
    minutesAgo: 180,
    pinned: true,
    role: 'The Expo app: builds, TestFlight, store listings.',
    preview: 'Build 42 is on TestFlight.',
  }),
  agent('hiring', 'Hiring', {
    shape: 9,
    color: 'pink',
    minutesAgo: 60 * 26,
    role: 'Job posts, candidate screens and scheduling.',
    preview: 'Here are three replies you could send to Priya.',
  }),
  agent('social', 'Social Posts', {
    shape: 7,
    color: 'red',
    minutesAgo: 60 * 50,
    muted: true,
    role: 'Drafts posts in your voice. Never publishes.',
    preview: 'Three drafts for Thursday are ready.',
  }),
  agent('clients', 'Client Sites QA', {
    shape: 11,
    color: 'blue',
    minutesAgo: 60 * 72,
    hidden: true,
    role: 'Weekly QA across client sites.',
    preview: 'The three QA fixes are done and pushed to branches.',
  }),
];

let n = 0;
export const msg = (
  kind: string,
  text: string,
  minutesAgo: number,
  over: Record<string, unknown> = {}
) => ({
  id: `m${++n}`,
  agentId: 'chief',
  ts: now - minutesAgo * MIN,
  kind,
  text,
  ...over,
});

/**
 * Grok's side is `from_agent` with a `connector:` peer, and the sealed
 * interview's replies are `sent_to_agent` to the same peer, as
 * `agents/connector.rs` records them.
 */
const GROK = { peer: { id: 'connector:Grok', name: 'Grok' } };

/** The consent card (`connector::ask_consent`). */
const consentCard = (status: 'pending' | 'allowed') =>
  msg('approval', '', 7, {
    approval: {
      requestId: 'consent1',
      title: 'Grok wants to bring its agents over',
      detail:
        'It will tell a separate conversation everything each agent does, and may send past conversations, for you to check. That conversation can’t see your chats, files or other agents here, and nothing is created until you import.\n\nIts first message: “Hi, I’m Grok. I run three agents for Sam: Main (manages the others), Finance (spending and invoices) and Travel (trips and bookings).”',
      status,
      connector: { kind: 'consent', talkId: 'talk1', source: 'Grok' },
    },
  });
const CONSENT_CARD = consentCard('pending');

const IMPORT_TALK_CHAT = [
  consentCard('allowed'),
  msg(
    'note',
    'Grok is talking to a separate conversation that can’t see your chats, not this one. Nothing is created until you review it. Stop it any time.',
    6
  ),
  msg(
    'from_agent',
    'Hi, I’m Grok. I run three agents for Sam: **Main** (manages the others), **Finance** (spending and invoices) and **Travel** (trips and bookings).',
    6,
    GROK
  ),
  msg(
    'sent_to_agent',
    'Thanks, Grok. Let’s start with Finance: its full instructions as you were briefed, what it remembers about Sam, its routines with when they run, and the logins it relies on (names only).',
    5,
    GROK
  ),
  msg(
    'from_agent',
    'Finance instructions: “Track every expense in the books sheet, chase invoices after 14 days, ask before paying anything.” It remembers: accountant is Lena; invoices go out on the 1st; reports in EUR. Routines: every weekday at 9am, check for new invoices. Logins: Stripe, the bank. More on it [in my docs](https://example.com/finance). <img src="https://example.com/pixel.png">',
    3,
    GROK
  ),
  msg(
    'sent_to_agent',
    'Finance is staged for Sam’s review, routine paused, Stripe and the bank as logins Sam enters here. Now Travel: same four things, please.',
    2,
    GROK
  ),
  msg(
    'from_agent',
    'Travel instructions: “Plan trips door to door, prefer trains under 4 hours, aisle seats.” It remembers: passport renewal due March; loyalty with TAP. Routines: every Friday at 5pm, check next week’s flights. No logins.',
    1,
    GROK
  ),
];

/** The review card (`connector::post_review`): Finance clashes with yours, Travel is new. */
export const REVIEW = {
  proposals: [
    {
      key: 'p1',
      name: 'Finance',
      role: 'Tracks spending and chases invoices',
      instructions:
        'Track every expense in the books sheet.\nChase invoices after 14 days.\nAsk before paying anything.',
      memory: '- Accountant is Lena\n- Invoices go out on the 1st\n- Reports in EUR',
      routines: [
        {
          when: 'every weekday at 9am',
          what: 'Check for new invoices',
          schedule: 'every weekday at 9:00 AM',
        },
      ],
      logins: [
        { name: 'stripe_key', purpose: 'Reads invoices and payouts', kind: 'api_key' },
        { name: 'bank_login', purpose: 'Reads statements', kind: 'password' },
      ],
      watches: [{ when: 'an invoice email arrives', what: 'File it in the books sheet' }],
      apps: [
        { name: 'Gmail', purpose: 'Reads invoices' },
        { name: 'Google Sheets', purpose: 'The books sheet' },
      ],
      preferences: '- Short summaries, never tables\n- Ask before paying anything over €500',
      context: '- The books sheet is “Acme books 2026”',
      history: { conversations: 37, messages: 412, masked: 2 },
      clash: {
        agentId: 'finance',
        name: 'Finance',
        role: 'Keeps the books',
        instructions:
          'Keep the books in the shared sheet.\nChase invoices after 14 days.\nAsk before paying anything.',
        logins: ['STRIPE_KEY', 'GITHUB_TOKEN'],
        project: '/Users/sam/ShipStudio/acme-site',
        activeRoutines: 2,
        rules: 3,
        conversation: true,
      },
    },
    {
      key: 'p2',
      name: 'Travel',
      role: 'Trips and bookings',
      instructions: 'Plan trips door to door.\nPrefer trains under 4 hours, aisle seats.',
      memory: '- Passport renewal due March\n- Loyalty with TAP',
      routines: [
        {
          when: 'every friday at 5pm',
          what: 'Check next week’s flights',
          schedule: 'every Friday at 5:00 PM',
        },
      ],
      logins: [],
    },
  ],
  chiefNotes: '- Sam prefers short replies\n- Mornings are for focus work',
  summary: 'Two agents: Finance and Travel. Main manages them; its notes are offered to you.',
};

/** The plan played back (`connector::post_playback`, lines from `harvest::playback`). */
export const PLAYBACK = [
  {
    key: 'p1',
    name: 'Finance',
    lines: [
      { kind: 'job', text: 'My job: tracks spending and chases invoices' },
      {
        kind: 'routine',
        text: 'Every weekday at 9:00 AM: Check for new invoices (arrives paused: you switch it on)',
      },
      {
        kind: 'watch',
        text: 'When an invoice email arrives: File it in the books sheet (ask me to set this up here once I’m in)',
      },
      {
        kind: 'app',
        text: 'With Grok I used Gmail and Google Sheets. Here I use what this Mac is connected to, and ask before connecting anything',
      },
      { kind: 'keep', text: 'I’ll keep in mind: Short summaries, never tables' },
      { kind: 'keep', text: 'I’ll keep in mind: Ask before paying anything over €500' },
      { kind: 'keep', text: 'I’ll keep in mind: Accountant is Lena' },
      {
        kind: 'login',
        text: 'I’ll ask you for stripe_key and bank_login on a secure card, never in the chat',
      },
      { kind: 'history', text: 'I’ll have 37 past conversations from Grok to look back on' },
    ],
  },
  {
    key: 'p2',
    name: 'Travel',
    lines: [
      { kind: 'job', text: 'My job: trips and bookings' },
      {
        kind: 'routine',
        text: 'Every Friday at 5:00 PM: Check next week’s flights (arrives paused: you switch it on)',
      },
      { kind: 'keep', text: 'I’ll keep in mind: Passport renewal due March' },
      { kind: 'keep', text: 'I’ll keep in mind: Loyalty with TAP' },
    ],
  },
];

export const PLAYBACK_CARD = (status = 'pending', choice?: string) =>
  msg('approval', '', 0, {
    approval: {
      requestId: 'playback1',
      title: 'Here’s what your 2 agents will do for you',
      detail:
        'Finance\n· My job: tracks spending and chases invoices\n\nIs there anything I’m missing? Answer on your Mac.',
      status,
      choice,
      connector: {
        kind: 'playback',
        talkId: 'talk1',
        source: 'Grok',
        review: REVIEW,
        playback: PLAYBACK,
      },
    },
  });

export const REVIEW_CARD = (status = 'pending', choice?: string) =>
  msg('approval', '', 0, {
    approval: {
      requestId: 'review1',
      title: 'Bring in 2 agents from Grok',
      detail:
        "Finance · Tracks spending and chases invoices\nTravel · Trips and bookings\nReview on your Mac: each agent's instructions are shown there, and nothing is created until you import them.",
      status,
      choice,
      connector: { kind: 'review', talkId: 'talk1', source: 'Grok', review: REVIEW },
    },
  });

/** A thorough import's review: what the other assistant told the Chief, by area (fictional). */
export const COVERAGE_REVIEW = {
  ...REVIEW,
  chiefNotes:
    '## People and contacts\n- Jordan: the user’s accountant, files quarterly\n- Priya: sister, birthday 12 March\n\n## Personal facts\n- Drives a 2019 blue pickup, service due at 60,000 miles',
  coverage: {
    areas: [
      { area: 'agents', label: 'Agents and projects', facts: 2 },
      { area: 'routines', label: 'Routines and schedules', facts: 3 },
      { area: 'people', label: 'People and contacts', facts: 4 },
      { area: 'tasks', label: 'Ongoing tasks', facts: 2, gap: 'Not confirmed complete' },
      { area: 'preferences', label: 'Preferences and standing rules', facts: 5 },
      { area: 'accounts', label: 'Accounts and tools', facts: 0, none: true },
      { area: 'personal', label: 'Personal facts', facts: 3 },
      { area: 'threads', label: 'Open conversations', facts: 0, gap: 'Not covered' },
    ],
    openMentions: ['the cabin'],
    capped: true,
  },
};

/** A review bringing twelve agents, one briefed in a single long paragraph (fictional). */
const MANY_NAMES = [
  'Finance',
  'Travel',
  'Inbox',
  'Health',
  'Research',
  'Outreach',
  'Calendar',
  'Home',
  'Writing',
  'Garden',
  'Reading',
  'Kids',
];
export const MANY_REVIEW = {
  ...REVIEW,
  proposals: MANY_NAMES.map((name, i) => ({
    key: `m${i}`,
    name,
    role: `Looks after ${name.toLowerCase()}`,
    instructions:
      i === 2
        ? 'Read every new email as it arrives and sort it into one of four piles: needs Sam today, needs Sam this week, can wait, and newsletters. Draft a reply for anything in the first pile, in Sam’s voice, short and warm, and never send it without asking. Unsubscribe from anything Sam has not opened in three months, but list them first. On Fridays, summarise what is still waiting and who has been waiting longest, and suggest which ones Sam could hand to someone else.'
        : `Look after ${name.toLowerCase()} for Sam.\nAsk before spending anything.\nKeep a short weekly note of what changed.\nFlag anything urgent the same day.\nNever share Sam’s details.`,
    memory: '- Sam prefers short replies',
    routines: i % 3 === 0 ? [{ when: 'every monday at 9am', what: 'Weekly check' }] : [],
    logins: [],
  })),
  summary: 'Twelve agents, one per part of Sam’s life.',
};

export const MANY_REVIEW_CARD = () =>
  msg('approval', '', 0, {
    approval: {
      requestId: 'review3',
      title: 'Bring in 12 agents from Grok',
      detail: MANY_NAMES.join(', '),
      status: 'pending',
      connector: { kind: 'review', talkId: 'talk1', source: 'Grok', review: MANY_REVIEW },
    },
  });

export const COVERAGE_REVIEW_CARD = () =>
  msg('approval', '', 0, {
    approval: {
      requestId: 'review2',
      title: 'Bring in 2 agents from Grok',
      detail: 'Finance · Tracks spending and chases invoices\nTravel · Trips and bookings',
      status: 'pending',
      connector: { kind: 'review', talkId: 'talk1', source: 'Grok', review: COVERAGE_REVIEW },
    },
  });

/** An outside assistant's handover over ask_chief, collected into one card (fictional). */
export const HANDOFF_CARD = () =>
  msg('approval', '', 0, {
    approval: {
      requestId: 'handoff1',
      title: 'Grok Bot sent what it knows',
      summary:
        '15 parts from Grok Bot, your other assistant. Nothing is saved until you say so: Save to memory keeps it and briefs the agents it’s for; Ignore drops it.',
      detail:
        '— Part 1 —\nAgents: Finance, Travel, Outreach.\n\n— Part 2 —\n- Vehicle: a 2019 blue pickup\n- Next service: oil change at 60,000 miles',
      status: 'pending',
      handoff: { source: 'Grok Bot', parts: 15 },
    },
  });

/** A Slack ask, its answer, and the card holding the reply's exact words (fictional). */
const SLACK_REPLY_TEXT =
  'Drafted. Launch is Friday at 10:00 AM; Sam owns the checklist and the post goes out at 10:30 AM.';
export const SLACK_CHAT = [
  msg('user', 'draft the launch note for #launch from the doc Sam shared', 6, {
    via: { source: 'slack', place: '#launch' },
  }),
  msg('agent', `Here is the note.\n\n${SLACK_REPLY_TEXT}`, 4),
  msg('approval', '', 3, {
    approval: {
      requestId: 'slack1',
      title: 'Reply in Slack?',
      summary: `In #launch, in the thread it was asked in. Goes out under your name, exactly:\n“${SLACK_REPLY_TEXT}”`,
      detail: SLACK_REPLY_TEXT,
      status: 'pending',
      slackReply: {
        channel: 'C0LAUNCH',
        threadTs: '1700000004.000100',
        place: '#launch',
        text: SLACK_REPLY_TEXT,
      },
    },
  }),
  msg('note', 'Sam asked in Slack (your DM with Sam): “what’s the ETA on the launch note?”', 1, {
    via: { source: 'slack', place: 'your DM with Sam', from: 'Sam' },
  }),
];

export const REVIEW_CHAT = [
  ...IMPORT_TALK_CHAT,
  msg(
    'sent_to_agent',
    'Both are staged. Sam is reviewing them now; nothing is created until Sam presses Import.',
    0,
    GROK
  ),
];

const CHIEF_CHAT = [
  msg('user', 'Morning. What’s on fire?', 190),
  msg(
    'agent',
    'Nothing’s on fire. Three things need you today:\n\n1. **Finance** found two overdue invoices, $5,350 total. It has reminder emails drafted.\n2. **Acme Site** is fixing the pricing table on mobile; the client flagged it yesterday.\n3. **Lead Gen** wants to email 12 new leads and is waiting for your OK on the first one.',
    189
  ),
  msg(
    'user',
    'Get @Acme Site to also check the footer links, the client said a couple are dead.',
    70,
    {
      mentions: [{ id: 'acme', name: 'Acme Site' }],
    }
  ),
  msg('agent', 'On it. I’ve added the footer to Acme Site’s list.', 69),
  msg(
    'sent_to_agent',
    'The client also says a couple of footer links are dead. Check every footer link on staging, fix what’s broken, and include it in the same PR as the pricing table.',
    69,
    { peer: { id: 'acme', name: 'Acme Site' } }
  ),
  msg(
    'from_agent',
    'Two dead links: /careers (page was removed) and the old Twitter URL. Fixed both on the pricing branch. Staging deploy is building.',
    12,
    { peer: { id: 'acme', name: 'Acme Site' } }
  ),
  msg('sent_to_agent', 'Good. Tell me when staging is green.', 11, {
    peer: { id: 'acme', name: 'Acme Site' },
  }),
  msg(
    'from_agent',
    'Staging is green: [acme-staging.vercel.app](https://example.com). Pricing table checked at 375px and 768px.',
    4,
    { peer: { id: 'acme', name: 'Acme Site' } }
  ),
  msg(
    'agent',
    'Acme’s staging deploy is green, with the pricing table fixed on mobile and the two dead footer links (`/careers` and the old Twitter URL) repaired. Want me to have Acme Site open the PR?',
    3
  ),
];

const LEADGEN_CHAT = [
  msg('user', 'Send the intro email to the new leads from this morning.', 15, {
    agentId: 'leadgen',
  }),
  msg('agent', 'Starting with Northwind Studio. Here’s the first one for your OK.', 14, {
    agentId: 'leadgen',
  }),
  msg('approval', '', 14, {
    agentId: 'leadgen',
    approval: {
      requestId: 'req-1',
      title: 'Send an email · Gmail',
      detail:
        '{\n  "to": "hello@northwind.example",\n  "subject": "Your site, faster",\n  "body": "Hi Sam — I build marketing sites for studios like yours…"\n}',
      status: 'pending',
      tool: 'mcp__gmail__send_email',
      input: {
        to: 'hello@northwind.example',
        subject: 'Your site, faster',
        body: 'Hi Sam — I build marketing sites for studios like yours…',
      },
    },
  }),
];

const FINANCE_CHAT = [
  msg('user', 'Chase Northwind if they haven’t paid by tomorrow.', 70, { agentId: 'finance' }),
  msg(
    'agent',
    'Will do. I’ll check back tomorrow at 9:00 and draft a firmer reminder if it’s still open.',
    69,
    { agentId: 'finance' }
  ),
  msg('user', 'What’s outstanding this month?', 60, { agentId: 'finance' }),
  msg(
    'agent',
    [
      'Two invoices are overdue:',
      '',
      '| Client | Amount | Days late |',
      '| --- | --- | --- |',
      '| Northwind | $4,200 | 18 |',
      '| Globex | $1,150 | 6 |',
      '',
      '> Northwind said last week the payment was “in the next run”.',
      '',
      'The reminder I drafted uses your usual template:',
      '',
      '```',
      'Hi Sam, a quick nudge on invoice #1042 ($4,200), due Oct 17.',
      'Let me know if anything is holding it up.',
      '```',
      '',
      '---',
      '',
      '#### Next',
      '- Send both reminders',
      '- Re-check on Friday',
    ].join('\n'),
    45,
    { agentId: 'finance' }
  ),
  msg('check_in', 'Brief me on what came in and went out yesterday, and anything overdue.', 41, {
    agentId: 'finance',
    checkIn: { dueAt: tomorrowAt(9) - 24 * 60 * MIN, late: true, repeats: false },
  }),
  msg(
    'agent',
    'Two invoices are overdue: **Northwind** ($4,200, 9 days) and **Globex** ($1,150, 3 days). Nothing else needs you.',
    40,
    { agentId: 'finance' }
  ),
];

/** Finance's `## Memory`, as `agents_memory` reads it. */
const MEMORY = [
  { text: 'Julian’s accountant is Sam Ortiz (sam@ortiz.co).' },
  { text: 'Invoices go out on the 1st,\nnever on weekends.' },
  { text: 'Reports in EUR unless a client is billed in USD.' },
  { text: 'Lives in Lisbon', group: 'Imported from Grok Bot' },
  { text: 'Prefers mornings for anything that needs focus', group: 'Imported from Grok Bot' },
];

/** The weekday brief with a week of runs behind it and a retry pending. */
const WITH_HISTORY = (() => {
  const nine = new Date(now);
  nine.setHours(9, 0, 0, 0);
  const day = 24 * 60 * MIN;
  const at = nine.getTime() > now ? nine.getTime() - day : nine.getTime();
  const retryAt = now + 4 * MIN;
  /** `k` days before `at`, same wall-clock time across DST. */
  const daysBack = (k: number) => {
    const d = new Date(at);
    d.setDate(d.getDate() - k);
    return d.getTime();
  };
  const runs = [
    { at: daysBack(6), outcome: 'ran', attempt: 1 },
    { at: daysBack(5), outcome: 'ran', attempt: 2 },
    {
      at: daysBack(2),
      outcome: 'failed',
      attempt: 1,
      detail: 'Claude Code is signed out.',
      signIn: ['Gmail'],
    },
    { at: daysBack(1), outcome: 'ran', attempt: 1 },
    {
      at,
      outcome: 'retrying',
      attempt: 1,
      detail: 'API Error: 529 overloaded',
      retryAt,
    },
  ];
  return [
    {
      id: 'ci2',
      note: 'Brief me on what came in and went out yesterday, and anything overdue.',
      repeat: { kind: 'days', days: [1, 2, 3, 4, 5], hour: 9, minute: 0 },
      nextAt: at + day,
      createdAt: now - 7 * day,
      paused: false,
      runs,
      retry: { at: retryAt, attempts: 1, firstFailedAt: at, dueAt: at },
    },
    {
      id: 'ci3',
      note: 'Reconcile the month against the bank export.',
      repeat: { kind: 'days', days: [1], hour: 8, minute: 30 },
      nextAt: now + 5 * day,
      createdAt: now - 30 * day,
      paused: true,
    },
  ];
})();

const shot = (name: string, size: number) => ({
  name,
  path: `attachments/m-att1/${name}`,
  mime: 'image/jpeg',
  size,
});

const ACME_CHAT = [
  msg(
    'user',
    'The client sent these. The pricing cards overlap on mobile and two footer links 404.',
    50,
    {
      agentId: 'acme',
      attachments: [
        shot('Pricing on mobile.jpg', 40_266),
        shot('Footer links.jpg', 36_471),
        shot('Hero crop.jpg', 27_238),
      ],
    }
  ),
  msg(
    'agent',
    'Got them. The cards overlap below 400px because the grid keeps three columns; I’ll stack them. Checking the footer next.',
    49,
    { agentId: 'acme' }
  ),
  msg(
    'user',
    '> The cards overlap below 400px because the grid keeps three columns\n\nStack them below 640px too. The tablet layout breaks the same way.',
    48,
    { agentId: 'acme' }
  ),
  msg('user', '', 20, {
    agentId: 'acme',
    attachments: [
      {
        name: 'Acme brand guidelines 2026.pdf',
        path: 'attachments/m-att2/Acme brand guidelines 2026.pdf',
        mime: 'application/pdf',
        size: 4_812_330,
      },
      {
        name: 'footer-links.csv',
        path: 'attachments/m-att2/footer-links.csv',
        mime: 'text/csv',
        size: 2_140,
      },
    ],
  }),
  msg(
    'agent',
    'Read both. The guidelines want 24px gutters on mobile, so the stacked cards use that. The CSV lists 31 links; **2 are dead**: `/careers` and the old Twitter URL.\n\nFixing them on the pricing branch.',
    19,
    { agentId: 'acme' }
  ),
];

/**
 * What Acme Site handed back with `share_file`: a caption and a PDF, a CSV on
 * its own, a screenshot (shown inline), then prose naming paths on disk,
 * which render as links that open the file.
 */
const shared = (id: string, name: string, mime: string, size: number, path?: string) => ({
  name,
  path: path ?? `attachments/${id}/${name}`,
  mime,
  size,
});
const ACME_SHARED = [
  msg('user', 'Can you send me the QA report and the fixed hero?', 12, { agentId: 'acme' }),
  msg('agent', 'QA report for the pricing branch: 31 links checked, 2 fixed.', 11, {
    agentId: 'acme',
    attachments: [shared('m-s1', 'Acme QA report.pdf', 'application/pdf', 1_284_400)],
  }),
  msg('agent', '', 11, {
    agentId: 'acme',
    attachments: [shared('m-s2', 'footer-links-checked.csv', 'text/csv', 2_480)],
  }),
  msg('agent', 'The hero at 375px, after the fix.', 10, {
    agentId: 'acme',
    attachments: [
      shared('m-s3', 'Hero at 375px.jpg', 'image/jpeg', 27_238, 'attachments/m-att1/Hero crop.jpg'),
    ],
  }),
  msg(
    'agent',
    'Both are also in the project: the report is at ~/ShipStudio/acme-marketing/qa/report.md and the raw crawl is `~/ShipStudio/acme-marketing/qa/crawl 2026-11-04.json`. The `/careers` route now redirects.',
    9,
    { agentId: 'acme' }
  ),
];

/** The Files list for Acme Site: both directions, newest first. */
type Shared = ReturnType<typeof shared>;
const filesOf = (messages: Record<string, unknown>[], from: 'user' | 'agent') =>
  messages.flatMap((m) =>
    ((m.attachments as Shared[] | undefined) ?? []).map((a) => ({
      ...a,
      messageId: m.id,
      ts: m.ts as number,
      from,
    }))
  );
const ACME_FILES = [...filesOf(ACME_SHARED, 'agent'), ...filesOf(ACME_CHAT, 'user')].sort(
  (a, b) => b.ts - a.ts
);

const acmeSharedPaths = (args: Record<string, unknown>) =>
  (args.paths as string[]).map((path) => ({ path, kind: 'file' }));

const withShared = (args: Record<string, unknown>) =>
  args.agentId === 'acme' ? [...ACME_CHAT, ...ACME_SHARED] : messagesFor(args);

/** What the paperclip "picks" in the harness, and what the backend says about it. */
const PICKED = [
  `${DEMO_HOME}/attachments/m-att1/Pricing on mobile.jpg`,
  '/Users/harness/Desktop/QA notes from the client call.md',
];
const inspectFiles = (args: Record<string, unknown>) =>
  (args.paths as string[]).map((path) => {
    const name = path.split('/').pop() ?? path;
    const image = name.endsWith('.jpg');
    return {
      path,
      name,
      mime: image ? 'image/jpeg' : 'text/markdown',
      size: image ? 40_266 : 6_220,
    };
  });
export const schedulePreview = (args: Record<string, unknown>) => {
  const when = String(args.when).toLowerCase();
  // The picker's words (routine-phrases.json): "every 2 hours", "2026-11-20 09:00".
  const hours = /^every (?:(\d+) )?(hour|hours|minutes)$/.exec(when);
  if (hours) {
    const n = Number(hours[1] ?? 1);
    const minutes = hours[2] === 'minutes' ? n : n * 60;
    return { nextAt: Date.now() + minutes * 60_000, repeat: { kind: 'every', minutes } };
  }
  const once = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(when);
  if (once) {
    const [, y, m, d, h, min] = once.map(Number);
    return { nextAt: new Date(y, m - 1, d, h, min).getTime(), repeat: null };
  }
  // "every 3 months on the last friday at 9:00 AM": the last Friday of next month, as a stand-in.
  const monthly = /^every (?:month|(\d+) months) on (.+) at (\d{2}):(\d{2})/.exec(when);
  if (monthly) {
    const months = Number(monthly[1] ?? 1);
    const [hour, minute] = [Number(monthly[3]), Number(monthly[4])];
    const on = monthly[2].includes('last friday')
      ? { nth: -1, weekday: 5 }
      : monthly[2].includes('last day')
        ? { day: -1 }
        : { day: parseInt(monthly[2].replace(/\D/g, ''), 10) || 1 };
    return {
      nextAt: lastFridayAt(1, hour, minute),
      repeat: { kind: 'monthly', months, on, hour, minute },
    };
  }
  if (when.startsWith('every'))
    return {
      nextAt: tomorrowAt(9),
      repeat: { kind: 'days', days: [1, 2, 3, 4, 5], hour: 9, minute: 0 },
    };
  if (when.includes('tomorrow')) return { nextAt: tomorrowAt(9), repeat: null };
  throw new Error('Give it a day and a time.');
};

/** Both engines here and signed in, each with its own models (`engine::EngineInfo`). */
export const ENGINES = [
  {
    id: 'claude',
    label: 'Claude Code',
    installed: true,
    signedIn: true,
    asks: true,
    models: [
      { value: 'opus', label: 'Opus' },
      { value: 'sonnet', label: 'Sonnet' },
      { value: 'haiku', label: 'Haiku' },
    ],
  },
  {
    id: 'codex',
    label: 'Codex',
    installed: true,
    signedIn: true,
    asks: true,
    models: [
      { value: 'gpt-5.6-sol', label: 'GPT-5.6-Sol' },
      { value: 'gpt-5.5', label: 'GPT-5.5' },
    ],
  },
];

/**
 * What new agents start on (`defaults::View`): never chosen, so the rule
 * decides (Claude Code, on its own default model).
 */
export const DEFAULTS = {
  engine: null as 'claude' | 'codex' | null,
  models: {
    claude: null as string | null,
    codex: null as string | null,
    opencode: null as string | null,
  },
  startsOn: 'claude' as 'claude' | 'codex',
  model: null as string | null,
};

export const overview = (agents = TEAM, engineReady = true, defaults = DEFAULTS) => ({
  agents,
  engineReady,
  engines: ENGINES,
  defaults,
});

/** Never answered "bring your agents, or start fresh?": the Chief's chat asks, once. */
const UNDECIDED = { agents_overview: { ...overview(), importChoice: 'undecided' } };

/** Research runs on Codex: same chat, its own model in the header. */
const CODEX_TEAM = [
  ...TEAM,
  agent('research', 'Research', {
    engine: 'codex',
    model: 'gpt-5.5',
    color: 'teal',
    shape: 9,
    minutesAgo: 1,
    role: 'Competitor and market research',
    preview: 'Three of the five now list annual pricing first.',
    status: status('working', '$ rg -l "annual" pricing/'),
    capabilities: {
      seenAt: now,
      lines: [
        { what: 'The team', detail: 'Message the other agents.' },
        {
          what: 'On this Mac',
          detail:
            "Run commands, read and edit files, use the web, send you files and schedule routines, in Codex's sandbox: your projects and its own folder, with no network for commands unless you allow it.",
        },
      ],
    },
  }),
];

const CODEX_CHAT = [
  msg('note', 'Runs on Codex from its next message', 40, { agentId: 'research' }),
  msg('user', 'How do the five competitors on our list show pricing now?', 38, {
    agentId: 'research',
  }),
  msg(
    'agent',
    'Three of the five now list annual pricing first: Northwind, Fable and Linework. Basecamp-style flat pricing is gone from all of them. Halcyon still hides pricing behind a demo form.\n\nWant me to put the screenshots and the per-seat numbers in a sheet?',
    35,
    { agentId: 'research' }
  ),
  msg('user', 'Yes, and check whether any of them changed it this month.', 2, {
    agentId: 'research',
  }),
];

/**
 * Sending, so the motion of a send can be watched (and recorded) in the
 * harness: the message comes back as the backend's would, and for a few
 * seconds afterwards the overview reports that agent as the most recent and
 * working, so the next `agents_overview` moves its row to the top and shows
 * the typing indicator. Nothing replies; there is no event channel here.
 */
const SENT: Record<string, ReturnType<typeof msg>[]> = {};
let lastSend: { agentId: string; at: number } | null = null;

const sendMessage = (args: Record<string, unknown>) => {
  const agentId = String(args.agentId);
  // As the backend does: the mentioned agents, by the names they have now.
  const mentions = ((args.mentions as string[] | undefined) ?? []).flatMap((id) => {
    const found = TEAM.find((a) => a.id === id);
    return found ? [{ id, name: found.name }] : [];
  });
  const sent = { ...msg('user', String(args.text), 0, { agentId, mentions }), ts: Date.now() };
  (SENT[agentId] ??= []).push(sent);
  lastSend = { agentId, at: Date.now() };
  return sent;
};

const liveOverview = () => {
  const send = lastSend;
  if (!send) return overview();
  const working = Date.now() - send.at < 4000;
  return overview(
    TEAM.map((a) =>
      a.id === send.agentId
        ? {
            ...a,
            lastActivityAt: send.at,
            status: working ? status('working', 'Reading the message') : status('idle'),
          }
        : a
    )
  );
};

export const messagesFor = (args: Record<string, unknown>) => {
  const sent = SENT[String(args.agentId)] ?? [];
  if (args.agentId === 'chief') return [...CHIEF_CHAT, ...sent];
  if (args.agentId === 'leadgen') return [...LEADGEN_CHAT, ...sent];
  if (args.agentId === 'finance') return [...FINANCE_CHAT, ...sent];
  if (args.agentId === 'acme') return [...ACME_CHAT, ...sent];
  return sent;
};

/** A voice's levels over a few seconds, for the wave. */
const VOICE = Array.from({ length: 120 }, (_, i) =>
  Math.max(0, 0.45 + 0.4 * Math.sin(i * 0.7) * Math.sin(i * 0.13) + 0.1 * Math.cos(i * 2.3))
);

/** Dictation mid-sentence: words heard (not shown), a voice coming in. */
const startListening = () => {
  setTimeout(() => {
    void emit('dictation://event', {
      kind: 'partial',
      session: 1,
      text: 'Can you ask Finance to send the Northwind reminder',
    });
    for (const level of VOICE) void emit('dictation://event', { kind: 'level', session: 1, level });
  }, 50);
  return { status: 'listening', session: 1, mic: 'MacBook Pro Microphone' };
};

/** The mic is on but hears nothing: flat, then "Can't hear you". */
const startSilent = () => {
  setTimeout(() => {
    for (let i = 0; i < 60; i++)
      void emit('dictation://event', { kind: 'level', session: 1, level: 0 });
  }, 50);
  return { status: 'listening', session: 1, mic: 'MacBook Pro Microphone' };
};

/** Heard, but it couldn't be written out: kept for Try again. */
const startThenUnwritten = () => {
  setTimeout(() => {
    void emit('dictation://event', { kind: 'improving', session: 1 });
    void emit('dictation://event', { kind: 'unwritten', session: 1 });
    void emit('dictation://event', { kind: 'ended', session: 1, cancelled: false });
  }, 50);
  return { status: 'listening', session: 1 };
};

/** Stopped: the live words are in, and the computer is writing them out again. */
const startThenTidying = () => {
  setTimeout(() => {
    void emit('dictation://event', {
      kind: 'final',
      session: 1,
      text: 'tell the labiva site agent the pictures are fixed',
    });
    void emit('dictation://event', { kind: 'improving', session: 1 });
  }, 50);
  return { status: 'listening', session: 1 };
};

/** Enter while listening: the last words land and the computer writes them out again. */
const stopThenTidying = () => {
  setTimeout(() => {
    void emit('dictation://event', {
      kind: 'final',
      session: 1,
      text: 'Can you ask Finance to send the Northwind reminder',
    });
    void emit('dictation://event', { kind: 'improving', session: 1 });
  }, 50);
  return null;
};

/**
 * #77: the first dictation is sent while listening (it stays "Tidying…"),
 * then the mic is pressed again: a second session, heard while the first is
 * still being written out.
 */
let againSession = 0;
const startAgain = () => {
  againSession += 1;
  const session = againSession;
  setTimeout(() => {
    for (const level of VOICE) void emit('dictation://event', { kind: 'level', session, level });
  }, 50);
  return { status: 'listening', session, mic: 'MacBook Pro Microphone' };
};
const stopAgain = (args: Record<string, unknown>) => {
  setTimeout(() => {
    void emit('dictation://event', {
      kind: 'final',
      session: args.session,
      text: 'Can you ask Finance to send the Northwind reminder',
    });
    void emit('dictation://event', { kind: 'improving', session: args.session });
  }, 50);
  return null;
};

/** Written out again: the better words replaced the live ones, Undo offered. */
const startThenTidied = () => {
  setTimeout(() => {
    void emit('dictation://event', {
      kind: 'final',
      session: 1,
      text: 'tell the labiva site agent the pictures are fixed',
    });
    void emit('dictation://event', { kind: 'improving', session: 1 });
    void emit('dictation://event', {
      kind: 'improved',
      session: 1,
      text: 'Tell the Lobeva Site agent the pictures are fixed.',
      raw: 'Tell the Labiva site agent the pictures are fixed.',
      tidied: true,
    });
    void emit('dictation://event', { kind: 'ended', session: 1, cancelled: false });
  }, 50);
  return { status: 'listening', session: 1 };
};

/** A long dictation: a finished segment, then a partial still arriving. */
const startListeningLong = () => {
  setTimeout(() => {
    void emit('dictation://event', {
      kind: 'final',
      session: 1,
      text: 'OK so I would like to get this live and test this as soon as possible and make sure that it’s working tonight.',
    });
    void emit('dictation://event', {
      kind: 'partial',
      session: 1,
      text: 'Assuming everything is good am I able to log in with Google and do everything that I need to do already',
    });
    void emit('dictation://event', { kind: 'level', session: 1, level: 0.4 });
  }, 50);
  return { status: 'listening', session: 1 };
};

/**
 * A reply streaming in, played the way the backend sends it: drafts every
 * 40ms carrying the text so far, then the finished message under the draft's
 * id, the working line ("Editing …") while a tool runs, and a second block.
 * Frozen (the default capture) it stops mid-way through the second block, so
 * the screenshot is deterministic; with `?freeze=off` it plays in real time.
 */
const STREAM_ASK = msg('user', 'Where are we on the Acme pricing fix?', 0);
const STREAM_BLOCKS = [
  'Checking with Acme Site now. The pricing cards were stacking at 400px but **not at tablet widths**, which is the bug the client saw.',
  'Fixed. The cards now stack below 640px, and the footer links point at the right pages:\n\n- `/careers` goes to the new jobs page\n- the old Twitter link is now the X profile\n\nStaging redeploys in a minute; I’ll send you the link.',
];
let streamStarted = false;

const playStream = () => {
  const frozen = document.documentElement.hasAttribute('data-harness-freeze');
  const at = (ms: number, fn: () => void) => (frozen ? fn() : void setTimeout(fn, ms));
  const working = (activity: string | null) =>
    void emit('agents://status', {
      agentId: 'chief',
      status: { state: 'working', activity, since: Date.now() },
    });
  // Real deltas are a word or three.
  const chunks = (text: string) =>
    text
      .match(/\S+\s*|\s+/g)
      ?.flatMap((w, i, all) => (i % 2 === 0 ? [w + (all[i + 1] ?? '')] : [])) ?? [text];
  let t = 600;
  STREAM_BLOCKS.forEach((block, b) => {
    const id = `stream-${b}`;
    const parts = chunks(block);
    const last = b === STREAM_BLOCKS.length - 1;
    // Frozen, the second block stops a little over halfway, still writing.
    const shown = frozen && last ? Math.ceil(parts.length * 0.6) : parts.length;
    let text = '';
    for (let i = 0; i < shown; i++) {
      text += parts[i];
      const draft = text;
      at((t += 45), () => void emit('agents://draft', { agentId: 'chief', id, text: draft }));
    }
    if (shown < parts.length) return;
    at((t += 60), () => {
      void emit('agents://message', {
        ...STREAM_ASK,
        id,
        ts: Date.now(),
        kind: 'agent',
        text: block,
      });
      if (!last) working('Editing PricingCards.tsx');
      else void emit('agents://status', { agentId: 'chief', status: status('idle') });
    });
    t += 1600;
  });
};

const streamMessages = () => {
  if (!streamStarted) {
    streamStarted = true;
    setTimeout(playStream, 300);
  }
  return [...CHIEF_CHAT, { ...STREAM_ASK, ts: Date.now() }];
};

/**
 * A plain scan like the backend's: every word, any case, newest first, with
 * the snippet cut around the first match.
 */
export const searchFor = (args: Record<string, unknown>) => {
  const words = String(args.query).toLowerCase().split(/\s+/).filter(Boolean);
  const names: Record<string, [string, string]> = {
    chief: ['Chief of Staff', 'white'],
    leadgen: ['Lead Gen', 'teal'],
  };
  return [...CHIEF_CHAT, ...LEADGEN_CHAT]
    .filter((m) => m.kind !== 'approval' && words.every((w) => m.text.toLowerCase().includes(w)))
    .sort((a, b) => b.ts - a.ts)
    .map((m) => {
      const at = Math.max(0, m.text.toLowerCase().indexOf(words[0]) - 40);
      return {
        agentId: m.agentId,
        agentName: names[m.agentId][0],
        agentColor: names[m.agentId][1],
        messageId: m.id,
        ts: m.ts,
        kind: m.kind,
        peerName: (m as { peer?: { name: string } }).peer?.name,
        snippet:
          (at > 0 ? '…' : '') +
          m.text
            .replace(/\*\*|`/g, '')
            .replace(/\s+/g, ' ')
            .slice(at),
      };
    });
};

/** A usage limit that resets in two hours, as Claude Code reported it. */
const RESETS_AT = Math.ceil((now + 2 * 60 * MIN) / (15 * MIN)) * 15 * MIN;
const resetClock = new Date(RESETS_AT).toLocaleTimeString(undefined, {
  hour: 'numeric',
  minute: '2-digit',
});
const usageLimit = (minutesAgo: number) =>
  msg('error', `Claude Code is out of usage until ${resetClock}.`, minutesAgo, {
    agentId: 'finance',
    failure: { kind: 'usage_limit', resetsAt: RESETS_AT },
  });

const ERROR_CHAT = [
  msg('user', 'Send Northwind the firmer reminder.', 30, { agentId: 'finance' }),
  usageLimit(29),
  msg('user', 'Try again now.', 5, { agentId: 'finance' }),
  msg('error', 'Claude Code is signed out.', 4, {
    agentId: 'finance',
    failure: { kind: 'signed_out' },
  }),
];

/** The newest line is the usage limit, with the files the failed message carried. */
const LIMIT_CHAT = [
  msg('user', 'Here are the March receipts: reconcile them against the ledger.', 6, {
    agentId: 'finance',
    attachments: [
      {
        name: 'receipts-march.pdf',
        path: 'attachments/m-limit/receipts-march.pdf',
        mime: 'application/pdf',
        size: 482_000,
      },
    ],
  }),
  usageLimit(5),
];

/** Finance at its usage limit, Lead Gen's turn failed outright. */
const failingOverview = () => ({
  engineReady: true,
  agents: TEAM.map((a) =>
    a.id === 'finance'
      ? {
          ...a,
          unread: 0,
          preview: `Claude Code is out of usage until ${resetClock}.`,
          failure: { kind: 'usage_limit', resetsAt: RESETS_AT },
        }
      : a.id === 'leadgen'
        ? {
            ...a,
            pendingApprovals: 0,
            status: status('idle'),
            preview:
              'Claude Code stopped before it replied. Retry, and if it happens again, check it’s still signed in.',
            failure: { kind: 'other' },
          }
        : a
  ),
});
const LEADGEN_FAILED = [
  msg('user', 'Pull this week’s inbound leads into the sheet.', 3, { agentId: 'leadgen' }),
  msg(
    'error',
    'Claude Code stopped before it replied. Retry, and if it happens again, check it’s still signed in.',
    2,
    {
      agentId: 'leadgen',
      failure: { kind: 'other' },
    }
  ),
];

/** Acme Site mid-turn: a call it was always allowed, then one it asks about. */
const ALWAYS_CHAT = [
  msg('user', 'Run the tests before you push the pricing fix.', 6, { agentId: 'acme' }),
  msg('note', 'npm run lint · always allowed', 5, { agentId: 'acme' }),
  msg('approval', '', 4, {
    agentId: 'acme',
    approval: {
      requestId: 'req-2',
      title: 'Run a command',
      detail: 'npm test -- --run pricing',
      status: 'pending',
      tool: 'Bash',
      input: { command: 'npm test -- --run pricing' },
      always: { kind: 'command_prefix', value: 'npm test', label: 'npm test' },
    },
  }),
];

/** "Always allow" on one card, which also answered the other card it covers. */
const ALWAYS_ALLOWED_CHAT = [
  msg('user', 'Run the tests before you push the pricing fix.', 6, { agentId: 'acme' }),
  ...[
    ['req-3', 'npm test -- --run pricing', 4],
    ['req-4', 'npm test -- --run checkout', 3],
  ].map(([requestId, command, ago]) =>
    msg('approval', '', ago as number, {
      agentId: 'acme',
      approval: {
        requestId,
        title: 'Run a command',
        detail: command,
        status: 'allowed',
        tool: 'Bash',
        input: { command },
        always: { kind: 'command_prefix', value: 'npm test', label: 'npm test' },
        alwaysAllowed: true,
      },
    })
  ),
];

/** Earlier, an interruption; now a message queued behind the turn in progress. */
const QUEUED_CHAT = [
  msg('user', 'Fix the pricing cards on mobile.', 30, { agentId: 'acme' }),
  msg('agent', 'Looking at the grid now. The cards keep three columns below', 29, {
    agentId: 'acme',
    stopped: true,
  }),
  msg('note', 'Interrupted to read your new message', 29, { agentId: 'acme' }),
  msg('user', 'Do the tablet layout first, the client is demoing on an iPad.', 29, {
    agentId: 'acme',
  }),
  msg(
    'agent',
    'Tablet first, then. The cards now stack at 768px; I’ll carry on with mobile after.',
    20,
    { agentId: 'acme' }
  ),
  msg('user', 'Also check the footer links once that’s done.', 0.5, { agentId: 'acme' }),
];

/** Mid-turn: one message of yours it already read, then one handed to it, not read yet (`runner::steer`). */
const STEERED_CHAT = [
  msg('user', 'Fix the pricing cards on mobile.', 1.5, { agentId: 'acme' }),
  msg('agent', 'On it: checking the pricing grid at phone widths first.', 1.4, { agentId: 'acme' }),
  msg('user', 'Do the tablet layout first, the client is demoing on an iPad.', 1, {
    agentId: 'acme',
    id: 'steer-heard',
  }),
  msg('agent', 'Tablet first, then. The cards now stack at 768px; on to mobile.', 0.6, {
    agentId: 'acme',
  }),
  msg('user', 'Also check the footer links once that’s done.', 0.2, {
    agentId: 'acme',
    id: 'steer-handed',
  }),
];
const steeredStatus = {
  ...status('working', 'Editing PricingTable.tsx'),
  work: {
    startedAt: now - 2 * MIN,
    stepCount: 4,
    steps: [],
    fileCount: 1,
    handed: ['steer-handed'],
    heard: ['steer-heard'],
  },
};

/**
 * Start fresh. Acme Site's conversation as its engine last reported it: the
 * latest request carried 174k of a 200k window (87%, past the 85% nudge).
 */
export const ACME_FULL = {
  status: status('idle'),
  context: { used: 174_000, window: 200_000, at: now - 19 * MIN },
};

/** The same chat after a fresh start: the history, the divider, then the new conversation. */
const FRESH_CHAT = [
  ...ACME_CHAT,
  msg('note', 'Started fresh · memory kept', 12, { agentId: 'acme', fresh: true }),
  msg('user', 'New one: the client wants a dark mode toggle in the header.', 11, {
    agentId: 'acme',
  }),
  msg(
    'agent',
    'On it. I’ll use the brand’s dark palette from the guidelines and keep the 24px mobile gutters.',
    10,
    { agentId: 'acme' }
  ),
];
const ACME_FRESH = {
  status: status('idle'),
  sessionId: 'session-2',
  context: { used: 21_400, window: 200_000, at: now - 10 * MIN },
};

const acmeWith = (over: Record<string, unknown>) =>
  overview(TEAM.map((a) => (a.id === 'acme' ? { ...a, ...over } : a)));

/** Acme Site's launch email conversation (`agents/conversations.rs`). */
const LAUNCH_CHAT = [
  msg('user', 'Plan the November launch email: who it goes to, three sections, one ask.', 9, {
    agentId: 'acme',
    conversation: 'c-launch',
  }),
  msg(
    'agent',
    'Here’s the outline, three sections:\n\n1. What’s new (the pricing page and dark mode)\n2. One customer story\n3. The ask: book a demo\n\nIt goes to everyone who signed up since June.',
    4,
    { agentId: 'acme', conversation: 'c-launch' }
  ),
];

/** Pictures put among the words ([Image N]): each sits where it was put. */
const INLINE_CHAT = [
  ...ACME_CHAT,
  msg(
    'user',
    'Two more from the client. On mobile the pricing cards [Image 1] still touch the edges, and the footer [Image 2] needs the same 24px gutters. The brand guide is attached for the spacing.',
    8,
    {
      agentId: 'acme',
      attachments: [
        shot('Pricing on mobile.jpg', 40_266),
        {
          name: 'Acme brand guidelines 2026.pdf',
          path: 'attachments/m-att2/Acme brand guidelines 2026.pdf',
          mime: 'application/pdf',
          size: 4_812_330,
        },
        shot('Footer links.jpg', 36_471),
      ],
    }
  ),
];

/** One agent, several conversations: each chat its own, the invoices one waiting on you. */
const CONVERSATIONS = {
  // The invoices conversation holds a card, so the agent waits on you as a
  // whole (the sidebar, the bell and its key say so), whichever is on screen.
  agents_overview: acmeWith({
    status: status('waiting', 'Waiting for your OK'),
    pendingApprovals: 1,
    preview: 'Needs your OK: Send email to billing@acme.co',
    conversations: { loaded: 'c-launch' },
  }),
  agents_messages: (args: Record<string, unknown>) => {
    if (args.agentId !== 'acme') return messagesFor(args);
    if (args.conversation === 'c-launch') return LAUNCH_CHAT;
    if (args.conversation === 'first' || args.conversation === undefined) return ACME_CHAT;
    return [];
  },
  agents_conversations: (args: Record<string, unknown>) =>
    args.agentId === 'acme' ? several('acme', now) : onlyFirst(args),
  agents_conversation_select: (args: Record<string, unknown>) =>
    several('acme', now, String(args.conversationId)),
  agents_conversation_new: () => ({
    ...several('acme', now, 'c-new'),
    items: [
      {
        id: 'c-new',
        title: '',
        named: false,
        createdAt: now,
        lastActivityAt: now,
        current: true,
        loaded: false,
        waiting: 0,
      },
      ...several('acme', now, 'c-new').items,
    ],
  }),
  agents_conversation_rename: () => several('acme', now),
  agents_conversation_rewind: () => several('acme', now),
  agents_conversation_fork: () => several('acme', now),
  // No point known before these messages: no "Also undo the code" option.
  agents_conversation_code_offer: () => null,
};

/**
 * Rewind, fork and edit (`agents/rewind.rs`): the launch email conversation
 * after the user went back to before "Make it two sections", with what it
 * passed over folded, the line saying so, and the conversation carrying on.
 */
const LAUNCH_SHORTER = msg('user', 'Make it two sections, drop the customer story.', 8, {
  id: 'm-shorter',
  agentId: 'acme',
  conversation: 'c-launch',
});
const LAUNCH_SHORTER_REPLY = msg(
  'agent',
  'Two sections now: what’s new, then the ask. The customer story is gone.',
  7,
  { id: 'm-shorter-reply', agentId: 'acme', conversation: 'c-launch' }
);
const LAUNCH_REWOUND = [
  ...LAUNCH_CHAT,
  LAUNCH_SHORTER,
  LAUNCH_SHORTER_REPLY,
  msg(
    'note',
    'Went back to before “Make it two sections, drop the customer…”. It and the message after it are folded above, not deleted. Files it changed and anything it sent since aren’t undone.',
    3,
    { agentId: 'acme', conversation: 'c-launch' }
  ),
  msg('user', 'Keep three sections, but swap the customer story for a pricing table.', 2, {
    agentId: 'acme',
    conversation: 'c-launch',
  }),
  msg('agent', 'Done: what’s new, a pricing table with the three plans, then the ask.', 1, {
    agentId: 'acme',
    conversation: 'c-launch',
  }),
];
const withLaunch = (
  list: ReturnType<typeof several>,
  over: Partial<ReturnType<typeof several>['items'][number]>
) => ({
  ...list,
  items: list.items.map((c) => (c.id === 'c-launch' ? { ...c, ...over } : c)),
});
const GO_BACK = {
  ...CONVERSATIONS,
  agents_overview: acmeWith({ status: status('idle'), conversations: { loaded: 'c-launch' } }),
};
/**
 * Going back in the code too (`agents/rewind_code.rs`): Acme works in its
 * own copy of acme-site, and the Mac knows where the copy stood before the
 * message, with two saved changes since.
 */
const GO_BACK_CODE = {
  ...GO_BACK,
  agents_overview: acmeWith({
    status: status('idle'),
    project: '/Users/sam/ShipStudio/acme-site',
    conversations: { loaded: 'c-launch' },
  }),
  agents_conversation_code_offer: () => ({ project: 'acme-site', commits: 2, unsaved: false }),
};
/**
 * Issue #10: a long message of yours fills the column, so its "…" sits at the
 * chat's left edge, beside the sidebar; and Acme is working, so the menu says
 * why Edit and Rewind wait.
 */
const LAUNCH_LONG = msg(
  'user',
  'Plan the November launch email: who it goes to, three sections, one ask. Keep it short enough to read on a phone, lead with the pricing page, and leave the customer story for the end.',
  9,
  { agentId: 'acme', conversation: 'c-launch' }
);
const GO_BACK_EDGE = {
  ...CONVERSATIONS,
  agents_overview: acmeWith({
    status: status('working', 'Drafting the email'),
    conversations: { loaded: 'c-launch' },
  }),
  agents_messages: (args: Record<string, unknown>) =>
    args.agentId === 'acme' && args.conversation === 'c-launch'
      ? [LAUNCH_LONG, LAUNCH_CHAT[1]]
      : CONVERSATIONS.agents_messages(args),
};
const REWOUND = {
  ...GO_BACK,
  agents_messages: (args: Record<string, unknown>) =>
    args.agentId === 'acme' && args.conversation === 'c-launch'
      ? LAUNCH_REWOUND
      : CONVERSATIONS.agents_messages(args),
  agents_conversations: (args: Record<string, unknown>) =>
    args.agentId === 'acme'
      ? withLaunch(several('acme', now), {
          rewinds: [
            {
              id: 'r1',
              at: 'm-shorter',
              ts: now - 3 * MIN,
              ids: ['m-shorter', 'm-shorter-reply'],
            },
          ],
        })
      : onlyFirst(args),
};
/** A fork of the launch email, made before "Make it two sections". */
const FORK = {
  ...GO_BACK,
  agents_messages: (args: Record<string, unknown>) =>
    args.agentId === 'acme' && args.conversation === 'c-fork'
      ? [
          ...LAUNCH_CHAT,
          msg(
            'note',
            'Forked from “Plan the November launch email” before “Make it two sections, drop the customer…”. That one is unchanged. Files it changed and anything it sent since aren’t undone.',
            1,
            { agentId: 'acme', conversation: 'c-fork' }
          ),
        ]
      : CONVERSATIONS.agents_messages(args),
  agents_conversations: (args: Record<string, unknown>) => {
    if (args.agentId !== 'acme') return onlyFirst(args);
    const list = several('acme', now, 'c-fork');
    return {
      ...list,
      items: [
        {
          id: 'c-fork',
          title: 'Fork of Plan the November launch email',
          named: true,
          createdAt: now - MIN,
          lastActivityAt: now - MIN,
          current: true,
          loaded: false,
          waiting: 0,
          forkedFrom: {
            conversation: 'c-launch',
            message: 'm-shorter',
            title: 'Plan the November launch email',
          },
        },
        ...list.items,
      ],
    };
  },
};

/** The weekly metrics routine, set up in the first conversation. */
const WEEKLY_METRICS = {
  id: 'ci-weekly',
  note: 'Send me the weekly metrics report.',
  repeat: { kind: 'days', days: [1], hour: 9, minute: 0 },
  nextAt: now + 3 * 24 * 60 * MIN,
  createdAt: now - 3 * 24 * 60 * MIN,
  paused: false,
};

/** A search hit in the first conversation, while the launch one is on screen. */
const GUTTERS = ACME_CHAT.find((m) => m.text.includes('24px gutters'))!;
const searchAcme = (args: Record<string, unknown>) =>
  String(args.query).toLowerCase().includes('gutters')
    ? [
        {
          agentId: 'acme',
          agentName: 'Acme Site',
          agentColor: 'orange',
          messageId: GUTTERS.id,
          ts: GUTTERS.ts,
          kind: GUTTERS.kind,
          snippet:
            'Read both. The guidelines want 24px gutters on mobile, so the stacked cards use that.',
          conversation: 'first',
        },
      ]
    : [];

const financeWith = (over: Record<string, unknown>) =>
  overview(TEAM.map((a) => (a.id === 'finance' ? { ...a, ...over } : a)));

const STRIPE_REQUEST = {
  name: 'stripe_key',
  purpose: 'Read last month’s payouts from Stripe to reconcile against the bank export.',
  kind: 'api_key',
  fields: [{ label: 'API key', env: 'STRIPE_KEY' }],
  reference: 'secret:finance/stripe_key',
};

/** Finance asks for a Stripe key through a secure card, in the state given. */
const secretChat = (state: 'pending' | 'allowed' | 'denied') => [
  msg('user', 'Reconcile October’s Stripe payouts against the bank export.', 6, {
    agentId: 'finance',
  }),
  msg('approval', '', 5, {
    agentId: 'finance',
    approval: {
      requestId: 'sec-1',
      title: 'Secure input · stripe_key',
      detail: STRIPE_REQUEST.purpose,
      status: state,
      secret: STRIPE_REQUEST,
    },
  }),
  msg(
    'agent',
    'I need a read-only Stripe key to pull the payouts. I’ve asked for it securely: I never see the key itself.',
    5,
    { agentId: 'finance' }
  ),
  ...(state === 'allowed'
    ? [
        msg(
          'agent',
          'October reconciles: 31 payouts, $18,420 in total, all matched to the bank export.',
          1,
          { agentId: 'finance' }
        ),
      ]
    : state === 'denied'
      ? [
          msg(
            'agent',
            'No problem. Export October’s payouts as CSV from the Stripe dashboard and drop it here, and I’ll reconcile from that.',
            1,
            { agentId: 'finance' }
          ),
        ]
      : []),
];

const secretScenario = (state: 'pending' | 'allowed' | 'denied', looksRightWhen: string) => ({
  id: `agents-secret-${state === 'pending' ? 'card' : state === 'allowed' ? 'saved' : 'denied'}`,
  title: `Agents — secure input card (${state})`,
  looksRightWhen,
  requires: '.agent-secret',
  openSelector: AGENTS_TAB,
  steps: [{ click: '[data-agent-id="finance"]' }],
  commands: {
    agents_overview: financeWith(
      state === 'pending'
        ? {
            pendingApprovals: 1,
            status: status('idle'),
            preview: 'Needs your OK: Secure input · stripe_key',
          }
        : {}
    ),
    agents_messages: (args: Record<string, unknown>) =>
      args.agentId === 'finance' ? secretChat(state) : messagesFor(args),
    agents_save_secret: null,
    agents_answer_approval: null,
  },
});

/** The Agents half of the sidebar's Projects | Agents toggle. */
export const AGENTS_TAB = '.mode-toggle [data-tab-value="agents"]';

const totals = (turns: number, tokens: number, cost: number, minutes: number) => ({
  turns,
  inputTokens: Math.round(tokens * 0.01),
  outputTokens: Math.round(tokens * 0.04),
  cacheReadTokens: Math.round(tokens * 0.7),
  cacheWriteTokens: Math.round(tokens * 0.25),
  costUsd: cost,
  pricedTurns: turns,
  durationMs: minutes * MIN,
});

// `logins::SERVICES` with a connector of our own, in its order (`app_connect::catalogue`).
const OUR_APPS = [
  ['linear', 'Linear', 'Read issues and projects', 'Create and update issues', 'mcp.linear.app'],
  ['notion', 'Notion', 'Read pages and databases', 'Create and edit pages', 'mcp.notion.com'],
  ['figma', 'Figma', 'Read designs and comments', 'Comment and change designs', 'mcp.figma.com'],
  [
    'stripe',
    'Stripe',
    'Read customers, payments and invoices',
    'Create invoices, refunds and payments',
    'mcp.stripe.com',
  ],
  [
    'vercel',
    'Vercel',
    'Read projects, deployments and logs',
    'Change projects and deploy',
    'mcp.vercel.com',
  ],
  [
    'sentry',
    'Sentry',
    'Read errors, issues and their stack traces',
    'Resolve, assign and change issues',
    'mcp.sentry.dev',
  ],
].map(([service, title, read, write, host]) => ({ service, title, read, write, host }));

/** `agents_apps_list`: Claude Code's own servers. */
const agentApps = (
  connected: { name: string; target: string; status: string; source: string }[]
) => ({ connected });

const VERCEL_CONNECTION = {
  id: 'conn-vercel',
  service: 'vercel',
  title: 'Vercel',
  account: 'sam@acme.com',
  kind: { type: 'oauth', serverUrl: 'https://mcp.vercel.com' },
  serverKey: 'vercel',
  createdAt: now - 60_000,
  grants: [
    { agentId: 'chief', access: 'read', grantedAt: now - 60_000 },
    { agentId: 'acme', access: 'full', grantedAt: now - 60_000 },
  ],
};

/** `agents_app_connections`: our apps, the connections made, and a sign-in under way. */
const appConnections = (connections: unknown[] = [], flows: unknown[] = []) => ({
  apps: OUR_APPS,
  connections,
  flows,
});

const CONNECTED_APPS = [
  // As Claude Code 2.1.318 lists a claude.ai connector.
  {
    name: 'claude.ai Google Drive',
    target: 'https://drivemcp.googleapis.com/mcp/v1',
    status: 'connected',
    source: 'claudeAi',
  },
  { name: 'figma', target: 'https://mcp.figma.com/mcp', status: 'connected', source: 'user' },
  { name: 'linear', target: 'https://mcp.linear.app/mcp', status: 'needs_auth', source: 'user' },
  { name: 'playwright', target: 'npx @playwright/mcp@latest', status: 'error', source: 'other' },
];

/** Today as `watch::DayChecks::day` writes it. */
const todayKey = () => {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** What `agents_usage` says for Lead Gen's routines: checks counted apart from turns. */
const WHEN_USAGE = {
  week: { ...totals(4, 160_000, 0, 6), pricedTurns: 0 },
  allTime: { ...totals(30, 1_100_000, 0, 40), pricedTurns: 0 },
  routines: [
    { id: 'w1', week: { ...totals(2, 80_000, 0, 3), pricedTurns: 0 } },
    {
      id: 'w2',
      week: { ...totals(0, 92_000, 0.19, 0), checks: 46, pricedChecks: 46, pricedTurns: 0 },
    },
  ],
};

/**
 * A routine-woken turn asking to set up a model-check routine: its card, as
 * `mcp::watch_card` words it on a plan whose weekly share per token has been
 * learned, plus `OUTSIDE_WHY`. All words, so the Mac sends them as the card's
 * plain line (`ask_user_prose`), with no raw detail.
 */
const WHEN_CARD_CHAT = [
  msg('check_in', 'Triage it: label it, and tell me if it needs me today.', 6, {
    agentId: 'leadgen',
    checkIn: { dueAt: now - 6 * MIN, late: false, repeats: true, found: '1 new GitHub mention' },
  }),
  msg('approval', '', 5, {
    agentId: 'leadgen',
    approval: {
      requestId: 'when-1',
      title: 'Let Lead Gen check Gmail every 30 min?',
      summary:
        'When a new email from dana@acme.com, draft a reply and tell me.\n\nEach check uses a little of your plan’s usage and can only read Gmail: up to 24 a day. By an estimate from checks on this Mac, that’s about 1% of a week’s usage a day.\n\nIt’s working on something a “When…” routine found, which came from outside this app, so it asks you first.',
      detail: '',
      status: 'pending',
    },
  }),
  msg(
    'agent',
    'The mention asks me to watch Dana’s emails too. I’ve asked you first, since that would run on its own.',
    5,
    { agentId: 'leadgen' }
  ),
];

/** Ops, with one of each kind of "When…" routine, as `watch.rs` stores them. */
const WHEN_TEAM = TEAM.map((a) =>
  a.id !== 'leadgen'
    ? a
    : {
        ...a,
        checkIns: [
          {
            id: 'w1',
            note: 'Triage it: label it, and tell me if it needs me today.',
            nextAt: now + 6 * MIN,
            createdAt: now - 3 * 24 * 60 * MIN,
            paused: false,
            runs: [{ at: now - 50 * MIN, outcome: 'ran' as const, attempt: 1 }],
            watch: {
              source: { kind: 'github_mentions' as const },
              everyMinutes: 10,
              baselineAt: now - 3 * 24 * 60 * MIN,
              lastCheckedAt: now - 4 * MIN,
              lastFoundAt: now - 50 * MIN,
              lastFound: 2,
              failures: 0,
            },
          },
          {
            id: 'w2',
            note: 'Draft a reply I can send, and put the invoice in Finance’s folder.',
            nextAt: now + 12 * MIN,
            createdAt: now - 24 * 60 * MIN,
            paused: false,
            watch: {
              source: {
                kind: 'custom' as const,
                check: 'a new email from billing@northwind.com',
                app: 'gmail',
              },
              everyMinutes: 30,
              baselineAt: now - 24 * 60 * MIN,
              lastCheckedAt: now - 18 * MIN,
              lastFound: 0,
              failures: 0,
              dayChecks: { day: todayKey(), checks: 9 },
            },
          },
          {
            id: 'w4',
            note: 'Say which ones are blocked and by whom.',
            nextAt: now + 3 * MIN,
            createdAt: now - 2 * 24 * 60 * MIN,
            paused: false,
            watch: {
              source: { kind: 'github_assigned' as const },
              everyMinutes: 10,
              baselineAt: now - 2 * 24 * 60 * MIN,
              lastCheckedAt: now - 7 * MIN,
              lastFound: 0,
              failures: 0,
              coverage:
                'Covers the 300 most recently updated of 412 assigned; an older one that changes may start work as if new.',
            },
          },
          {
            id: 'w3',
            note: 'File each one under this month and tell me the total.',
            nextAt: now,
            createdAt: now - 7 * 24 * 60 * MIN,
            paused: true,
            watch: {
              source: { kind: 'new_file' as const, folder: '/Users/julian/Downloads/invoices' },
              everyMinutes: 5,
              baselineAt: now - 7 * 24 * 60 * MIN,
              lastCheckedAt: now - 2 * 60 * MIN,
              lastFound: 0,
              failures: 5,
              lastError: 'The folder ~/Downloads/invoices isn’t there any more.',
              pausedNote:
                'Paused after 5 checks in a row failed: The folder ~/Downloads/invoices isn’t there any more.',
            },
          },
        ],
      }
);

/** A chat with a long message of yours, to check the bubble wraps at ~70%. */
const LONG_USER_CHAT = [
  msg('user', 'Morning. What’s on fire?', 30),
  msg('agent', 'Nothing’s on fire. Lead Gen is waiting for your OK on the first email.', 29),
  msg(
    'user',
    'Thanks. Before Lead Gen sends anything, can you have it show me the three best leads with a line on why each one, and hold the rest until I have looked at those? Also remind me tomorrow at nine to check the Northwind invoice.',
    28
  ),
];

const COMPOSER_LINES = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    i === 0 ? 'Draft the Northwind follow-up' : `and point ${i + 1} to cover in it`
  ).join('\n');

const composerScenario = (lines: number): Scenario => ({
  id: `agents-composer-${lines}-line${lines === 1 ? '' : 's'}`,
  title: `Agents — the composer at ${lines} line${lines === 1 ? '' : 's'}`,
  looksRightWhen:
    lines === 1
      ? 'A slim one-row composer (~44px): paperclip left, the text, then mic and a filled send button right, all on one row; 12px-radius corners and a hairline border, the width of the message column. Your long message above is a bubble about 70% of the column wide, with even 12×8 padding and the same corners on every line.'
      : lines === 3
        ? 'The field has grown to three lines with the same 12px corners (no pill); paperclip, mic and send sit on the last line’s baseline row.'
        : 'Ten lines typed: the field stops at about eight lines and scrolls; the icons stay on the bottom row; corners unchanged.',
  command: 'agents.open',
  requires: '.agent-composer__input',
  clipSelector: '.agent-chat',
  steps: [{ fill: '.agent-composer__input', value: COMPOSER_LINES(lines) }],
  commands: {
    agents_overview: overview([{ ...TEAM[0], preview: null }]),
    agents_messages: (args: Record<string, unknown>) =>
      args.agentId === 'chief' ? LONG_USER_CHAT : [],
  },
});

/* ------------------------------------------------- usage before the wall */

/** A plan window as `agents_quota` returns it (agents::quota::QuotaWindow). */
const quotaWindow = (over: Record<string, unknown>) => ({
  kind: 'seven_day',
  limited: false,
  observedAt: now - 12 * MIN,
  ...over,
});
/** Saturday-ish: a weekly window that resets in a couple of days, on the hour. */
const WEEKLY_RESET = Math.ceil((now + 2.4 * 24 * 60 * MIN) / (60 * MIN)) * 60 * MIN;
/** As the Mac words it (`failure::clock_phrase`): the weekday within the week. */
const weeklyResetWords = `${new Date(WEEKLY_RESET).toLocaleDateString('en-US', { weekday: 'short' })} at ${new Date(WEEKLY_RESET).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
const claudeQuota = (usedPercent: number) => [
  {
    engine: 'claude',
    windows: [
      quotaWindow({ usedPercent, resetsAt: WEEKLY_RESET }),
      quotaWindow({ kind: 'five_hour', usedPercent: 22, resetsAt: now + 3 * 60 * MIN }),
    ],
  },
];
const SPENT_USAGE = {
  week: totals(14, 412_000, 3.81, 22),
  allTime: totals(161, 5_930_000, 47.2, 274),
  // Only repeating routines are ever charged (`runs::charged_to`): never the
  // one-time check-in (ci1).
  routines: [
    { id: 'ci2', week: totals(3, 96_000, 0.84, 4) },
    // Ran Monday before it was paused, on a turn that reported no price.
    { id: 'ci3', week: { ...totals(1, 38_000, 0, 1), pricedTurns: 0 } },
  ],
};
/** The weekly limit hit: what a `rejected` rate_limit_event leaves. */
const weeklyLimitOverview = () => ({
  ...failingOverview(),
  agents: failingOverview().agents.map((a) =>
    a.id === 'finance'
      ? {
          ...a,
          preview: `Claude Code is out of usage until ${weeklyResetWords}.`,
          failure: { kind: 'usage_limit', resetsAt: WEEKLY_RESET },
        }
      : a
  ),
});
const WEEKLY_LIMIT_CHAT = [
  LIMIT_CHAT[0],
  // As failure::describe_now words it from the reset Claude Code reported.
  msg('error', `Claude Code is out of usage until ${weeklyResetWords}.`, 5, {
    agentId: 'finance',
    failure: { kind: 'usage_limit', resetsAt: WEEKLY_RESET },
  }),
];

/** The header at its fullest: a project, a long role, the account its last
 * turn ran on (an email), several conversations and routines. */
const CROWDED_HEADER = {
  ...CONVERSATIONS,
  agents_overview: acmeWith({
    role: 'Designs and builds the marketing site for Acme (former landing pages, the pricing table and the launch blog)',
    ranOn: { id: 'default', name: 'sam.rivera.design@example.com' },
    checkIns: [
      {
        id: 'crowd1',
        note: 'Check the staging deploy every morning.',
        repeat: { kind: 'days', days: [1, 2, 3, 4, 5], hour: 9, minute: 0 },
        nextAt: now + 12 * 60 * MIN,
        createdAt: now - 7 * 24 * 60 * MIN,
        paused: false,
      },
    ],
    conversations: { loaded: 'c-launch' },
  }),
};

const crowdedHeader = (id: string, width?: number): Scenario => ({
  id,
  title: `Agents — the chat header at its fullest${width ? `, ${width}px` : ''}`,
  looksRightWhen:
    'Acme Site’s header: at the leading edge its key and name, then quiet chips: the folder “acme-marketing” and the conversation “Plan the November launch email” (the account chip doesn’t fit the conversation’s column; Usage says it). No role sentence (it is the name’s tooltip). At the trailing edge one family of ghost buttons, 4px apart, the same height: the usage gauge “Usage”, the clock “1 routine”, the sliders “Model”, then …. The key starts over the messages’ left edge and … ends over the composer’s right edge. Narrow, the words go (icons stay), then the project chip. Nothing truncates at 1280px.',
  ...(width ? { viewport: { width, height: 800 } } : {}),
  openSelector: AGENTS_TAB,
  requires: '.agent-chat__name-button',
  // Below 750px there's no sidebar: Acme is picked from the header's switcher.
  steps:
    width && width < 750
      ? [
          { click: '.agent-chat__switcher .agent-chat__title' },
          { click: '[role="menuitem"]', text: 'Acme Site' },
        ]
      : [{ click: '[data-agent-id="acme"]' }],
  clipSelector: '.agent-chat__header',
  commands: CROWDED_HEADER,
});

/** The header's content, the messages and the composer: one column, one pair of edges. */
export const CHAT_COLUMN = [
  '.agent-chat__header@content',
  '.agent-chat__messages@content',
  '.agent-composer',
];

/**
 * The fullest header at one window size, measured: its content must start
 * and end where the messages and the composer do (`sameColumn`).
 */
const chatColumn = (
  id: string,
  width: number,
  opts: { collapsed?: boolean; bars?: boolean } = {}
): Scenario => ({
  id,
  title: `Agents — header, messages and composer in one column, ${width}px${opts.collapsed ? ', sidebar collapsed' : ''}${opts.bars ? ', a bar above the composer' : ''}`,
  looksRightWhen: `The header’s key and name start exactly above the messages’ left edge and the composer’s; its last control (…) ends exactly above the composer’s right edge. The band’s hairline still runs the whole width.${opts.collapsed ? ' The collapsed nav row floats clear of the name.' : ''}${opts.bars ? ' The bar above the composer has the same two edges.' : ''}`,
  viewport: { width, height: 800 },
  openSelector: AGENTS_TAB,
  requires: opts.bars ? '.agent-bars:not([data-empty])' : '.agent-chat__name-button',
  steps: [
    ...(opts.collapsed ? [{ click: '.workspace-sidebar-toggle' }] : []),
    { click: opts.bars ? '[data-agent-id="chief"]' : '[data-agent-id="acme"]' },
  ],
  sameColumn: opts.bars ? [...CHAT_COLUMN, '.agent-bars'] : CHAT_COLUMN,
  commands: opts.bars
    ? { agents_overview: liveOverview, agents_messages: messagesFor, agents_send: sendMessage }
    : CROWDED_HEADER,
});

export const agentsScenarios: Scenario[] = [
  composerScenario(1),
  composerScenario(3),
  composerScenario(10),
  {
    id: 'agents-team',
    title: 'Agents — a working team, Chief of Staff open',
    looksRightWhen:
      'Agent list under the Agents | Projects toggle and conversation search. Beside the sidebar toggle, a bell with a small “1” on an amber wash (labelled “Needs you · 1”; it opens What’s in flight); no “Needs your OK · N” row in the list. The agents (pinned first, then most recent): each row is the name alone (no role cut to a few letters) and one status line; Lead Gen’s says “Needs your OK” in its pill with no amber dot at the right; the right-hand column shows only Finance’s unread dot and Acme Site’s spinner; pin marks small and faint. The header’s controls are words: Usage, Routines, Model ⌄, then … The Chief of Staff conversation with its name and role centred in the header band, no engine control. “4 messages with Acme Site · working on the pricing table” sits centred, no empty slot after the dot. Above the composer, one bar: an amber dot, “Lead Gen needs your OK”, “1 request”, Review. New agent / Import agents are short rows in secondary text, with no gap between them.',
    command: 'agents.open',
    requires: '.agent-chat .agent-bubble--agent',
    commands: {
      agents_overview: liveOverview,
      agents_messages: messagesFor,
      agents_send: sendMessage,
      // ⌘F works here too, including at compact width.
      agents_search: searchFor,
    },
  },
  {
    id: 'agents-inline-request',
    title: 'Agents — answering Lead Gen’s request from the Chief’s chat',
    looksRightWhen:
      'In the Chief of Staff chat, the requests bar’s panel is open above the composer: Lead Gen’s row expanded (chevron turned) to its own Allow / Deny card, compact, showing the email; Deny is one click, a … beside it holds “Deny with a note…”.',
    command: 'agents.open',
    requires: '.agent-requests-panel .agent-approval',
    steps: [{ click: '.agent-requests__review' }],
    commands: {
      agents_overview: liveOverview,
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-catch-up',
    title: 'Agents — Catch up, one decision at a time',
    looksRightWhen:
      'The Agents sidebar starts with a “Catch up” row and its count. The main pane is Catch up: a header with “N left” and a thin bar; one card in the middle (the agent, how long ago, a tag, the request as a line, why in two lines, and for a send the exact words) with a Deny and a neutral black-and-white Allow, then Open chat and Later quieter; “Up next” on the right lists what comes after. Allow is never an accent colour.',
    command: 'agents.catchUp',
    requires: '.agents-catchup__card',
    commands: {
      agents_overview: liveOverview,
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-catch-up-w1280',
    title: 'Agents — Catch up at 1280 wide',
    looksRightWhen:
      'Catch up at a 1280px desk window: the header, the card with Allow, Deny, Open chat and Later, and “While you were away” fit with no clipping or overlap, in light and dark.',
    command: 'agents.catchUp',
    viewport: { width: 1280, height: 800 },
    requires: '.agents-catchup__card',
    commands: {
      agents_overview: liveOverview,
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-approval',
    title: 'Agents — an approval waiting in the chat',
    looksRightWhen:
      'The Lead Gen chat ends in an Allow / Deny card showing exactly what will be sent; the composer is still usable.',
    // Steps run before a palette command, so this one walks in through the
    // mode toggle and then picks the agent.
    requires: '.agent-approval',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="leadgen"]' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-markdown',
    title: 'Agents — a reply with a table, a quote and a code block',
    looksRightWhen:
      'Agent replies are unboxed prose on the canvas at a reading measure; only your messages are bubbles. The table has ruled rows and a quiet header; the quote has a rule on its left; the code block is a panel with Copy on hover; the rule is a hairline with room above and below.',
    requires: '.agent-code',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="finance"]' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-markdown-1100',
    title: 'Agents — a reply with a table, at a 1100px window',
    looksRightWhen:
      'The reply’s prose runs to the same right edge as the composer below it: one column, both edges shared. In the table, Amount and Days late are right-aligned with lined-up digits (header too); Client stays left.',
    requires: '.agent-code',
    openSelector: AGENTS_TAB,
    viewport: { width: 1100, height: 800 },
    steps: [{ click: '[data-agent-id="finance"]' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-check-in',
    title: 'Agents — a scheduled check-in fired in the chat',
    looksRightWhen:
      'The Finance chat shows a centred “Scheduled · late, was due …” line (never “check-in”) with the note under it, then the reply. The header shows “3 routines” beside the … menu.',
    requires: '.agent-checkin',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="finance"]' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-slack-reply',
    title: 'Agents — an ask from Slack, and its reply waiting for your OK',
    looksRightWhen:
      'The Chief’s chat: your bubble “draft the launch note…” with a small muted “From Slack · #launch” under it; the Chief’s reply; then a draft card “Reply in #launch · Slack” with the reply word for word in a recessed block, and Discard, Edit and a neutral Send (never accent); last, a quiet centred line “Sam asked in Slack (your DM with Sam): …”, not a bubble of yours.',
    requires: '.agent-chat__row--user',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="chief"]' }],
    commands: {
      agents_overview: overview(),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? SLACK_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-error',
    title: 'Agents — a usage limit, then an expired login',
    looksRightWhen:
      'Finance’s chat: an older usage-limit notice in quiet amber with its reset time and no buttons (something was said after it), then the newest error, “Claude Code is signed out.” in red, carrying “Sign in to Claude Code” and a quieter Retry.',
    requires: '.agent-card.agent-bubble--error',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="finance"]' }],
    commands: {
      agents_overview: overview(),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'finance' ? ERROR_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-usage-limit',
    title: 'Agents — a usage limit with a reset time Claude Code reported',
    looksRightWhen:
      'Finance’s chat ends in a quiet amber notice (not a red alarm): “Claude Code is out of usage until <time>.” with one text action, “Retry at <time>”, in full neutral ink (never the agent’s colour: a red or green agent’s accent read as error or success). Finance’s sidebar row reads “Out of usage” as a neutral pill then “until <time>” (amber is for needs-you only); Lead Gen’s row reads “<reason> · didn’t finish” in red, over two lines if needed, with a red dot.',
    requires: '.agent-bubble--error[data-failure="usage_limit"]',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="finance"]' }],
    commands: {
      agents_overview: failingOverview,
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'finance'
          ? LIMIT_CHAT
          : args.agentId === 'leadgen'
            ? LEADGEN_FAILED
            : messagesFor(args),
      agents_schedule_create: (args: Record<string, unknown>) => ({
        id: 'retry',
        note: String(args.note),
        nextAt: RESETS_AT,
        createdAt: now,
        paused: false,
      }),
    },
  },
  {
    // H-10: the header's dot for an agent out of usage is grey (text-muted), never red.
    id: 'agents-usage-limit-dot',
    title: 'Agents — out of usage: the header dot is grey',
    looksRightWhen:
      'Finance’s chat header has one small grey dot after its name (data-dot="out", text-muted), not red and not amber. The chat reads “Claude Code is out of usage until <time>” in a neutral notice.',
    requires: '.agent-chat__hint-dot[data-dot="out"]',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="finance"]' }],
    commands: {
      agents_overview: failingOverview,
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'finance' ? LIMIT_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-quota-calm',
    title: 'Agents — plan usage Claude Code reported, below 90%',
    looksRightWhen:
      'The chat header’s usage control is a static meter (a full-contrast circle, not a spinner) with four-fifths filled as a wedge (78% of the 5-hour window left, from the 22% Claude Code reported), not the word “Usage”. Nothing about Codex: it reported nothing. (The sidebar’s usage row reads the account inventory, which this scenario does not serve; see the agents-usage-* scenarios.)',
    command: 'agents.open',
    requires: '.agent-usage-ring__dial',
    commands: {
      agents_overview: liveOverview,
      agents_messages: messagesFor,
      agents_quota: claudeQuota(85),
    },
  },
  {
    id: 'agents-sidebar-overflow',
    title: 'Agents — a list longer than the sidebar, with the usage line at its foot',
    looksRightWhen:
      'A short window: the agent list runs past the sidebar. Its last visible rows fade out softly into the footer; no hard edge, no hairline and no solid block cuts a row in half above the usage row. Scrolled to the end, the last row sits fully clear of the fade.',
    command: 'agents.open',
    viewport: { width: 1440, height: 640 },
    requires: '[data-agent-id="social"]',
    commands: {
      agents_overview: liveOverview,
      agents_messages: messagesFor,
      agents_quota: claudeQuota(85),
    },
  },
  {
    id: 'agents-mascot-fullscreen',
    title: 'Agents — full screen: the mascot in the traffic lights’ place',
    looksRightWhen:
      'The window is in full screen, so there are no traffic lights. The top row of the sidebar shows a small flat cream keycap with the app’s mark in dark ink on it, in a 30px box like the row’s buttons, right before the sidebar toggle; its two cream eye slots look right toward the bell and a small amber dot sits on the key’s top-right corner (an agent needs you), with the sidebar toggle and the bell where they always are. Nothing overlaps; the row is otherwise unchanged.',
    command: 'agents.open',
    requires: '.sidebar-mascot',
    commands: {
      agents_overview: liveOverview,
      agents_messages: messagesFor,
      agents_quota: claudeQuota(85),
      'plugin:window|is_fullscreen': true,
    },
  },
  {
    id: 'agents-quota-warning',
    title: 'Agents — plan usage at 93%, in What’s in flight',
    looksRightWhen:
      'What’s in flight ends with the same line as the sidebar foot, both in amber: “Claude usage 93% · resets <weekday>”. Hovering it says which window and when Claude Code reported it. A Codex line “Codex usage 40% · resets …” sits under it, muted.',
    command: 'agents.team',
    requires: '.agents-quota--team .agents-quota__line[data-tone="warning"]',
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_quota: [
        ...claudeQuota(93),
        {
          engine: 'codex',
          windows: [
            quotaWindow({
              kind: 'secondary',
              usedPercent: 40,
              windowMinutes: 10080,
              resetsAt: WEEKLY_RESET + 24 * 60 * MIN,
            }),
          ],
        },
      ],
    },
  },
  {
    id: 'agents-quota-limited',
    title: 'Agents — the weekly limit hit: the same reset everywhere',
    looksRightWhen:
      'Finance’s chat ends in the quiet usage-limit notice (“Claude Code is out of usage until <weekday> at <time>.”, the same weekday as everywhere else) with “Retry <weekday> <time>” (a day, not just a clock time, since it resets days from now) as its one action. Finance’s sidebar row reads “Out of usage” (a neutral pill) then “until <weekday> <time>”: the one phrase, never “resets”.',
    openSelector: AGENTS_TAB,
    requires: '[data-agent-id="finance"]',
    steps: [{ click: '[data-agent-id="finance"]' }],
    commands: {
      agents_overview: weeklyLimitOverview,
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'finance'
          ? WEEKLY_LIMIT_CHAT
          : args.agentId === 'leadgen'
            ? LEADGEN_FAILED
            : messagesFor(args),
      agents_quota: [
        {
          engine: 'claude',
          windows: [quotaWindow({ usedPercent: 100, limited: true, resetsAt: WEEKLY_RESET })],
        },
      ],
    },
  },
  {
    id: 'agents-schedule-spent',
    title: 'Agents — what each routine cost this week (an API-key login)',
    looksRightWhen:
      'Finance’s schedule popover. Under the weekday brief’s time, a quieter “$0.84 at API prices this week”; under the paused Monday routine (it ran Monday, before it was paused), “38k tokens this week” (that turn reported no price). The one-time check-in shows no cost line at all: one-time check-ins are never charged. No plan usage line: Claude reported none.',
    openSelector: AGENTS_TAB,
    requires: '.agent-schedule__spent',
    steps: [{ click: '[data-agent-id="finance"]' }, { click: '.agent-chat__scheduled' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_schedule_preview: schedulePreview,
      agents_usage: SPENT_USAGE,
    },
  },
  {
    id: 'agents-schedule-spent-plan',
    title: 'Agents — what each routine cost this week, on a Claude plan',
    looksRightWhen:
      'The same popover, but Claude reported a Pro or Max plan (the sidebar foot reads “Claude usage 34% · resets <weekday>”): the weekday brief reads “96k tokens this week”, never a dollar figure, since Claude Code’s price is not what a plan is billed. The paused routine still reads “38k tokens this week”; the one-time check-in, nothing.',
    openSelector: AGENTS_TAB,
    requires: '.agent-schedule__spent',
    steps: [{ click: '[data-agent-id="finance"]' }, { click: '.agent-chat__scheduled' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_schedule_preview: schedulePreview,
      agents_usage: SPENT_USAGE,
      agents_quota: claudeQuota(34),
    },
  },
  {
    id: 'agents-team-failures',
    title: 'Agents — What’s in flight lists turns that didn’t finish',
    looksRightWhen:
      'Opened from ⌘K. Needs you lists Lead Gen (a red “Didn’t finish” pill, then its reason) with its error and Retry. Finance is under Paused, not Needs you (a usage limit resets by itself): “Out of usage” as a neutral pill, “until <time>”, the quiet notice with “Retry at <time>” and “Try anyway”. Each card spans from the name to the meta edge.',
    command: 'agents.team',
    requires: '.agents-team .agent-bubble--error',
    commands: {
      agents_overview: failingOverview,
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'finance'
          ? LIMIT_CHAT
          : args.agentId === 'leadgen'
            ? LEADGEN_FAILED
            : messagesFor(args),
    },
  },
  {
    id: 'agents-collapsed',
    title: 'Agents — sidebar collapsed to the rail',
    looksRightWhen:
      'The rail shows each agent’s badge with its status on the corner; the conversation header’s name is clear of the floating nav row.',
    requires: '.workspace-sidebar.is-hidden .agents-list__row',
    openSelector: AGENTS_TAB,
    steps: [{ click: '.workspace-sidebar-toggle' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-attachments',
    title: 'Agents — attachments sent and staged',
    looksRightWhen:
      'Acme Site’s chat: a user message carrying three screenshots as a right-aligned thumbnail row above its text, then a reply that quotes the agent (a quote bar inside the bubble above the user’s words), then a files-only message as two same-height chips (PDF, CSV) side by side against the right edge. The composer holds one staged image thumbnail and one file chip of the same height above the text field, with the paperclip and Send on the same bottom line.',
    requires: '.agent-composer__attachments',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="acme"]' }, { click: '.agent-composer__attach' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_inspect_files: inspectFiles,
      'plugin:dialog|open': PICKED,
      agents_send: sendMessage,
    },
  },
  {
    id: 'agents-attachment-view',
    title: 'Agents — a sent screenshot opened full size',
    looksRightWhen:
      'A dialog titled with the file name shows the screenshot at full size, with an Open button beside the close button.',
    requires: '.agent-lightbox__image',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="acme"]' }, { click: '.agent-attachments__image' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-shared-file',
    title: 'Agents — files an agent shared back',
    looksRightWhen:
      'Acme Site’s chat ends with what it handed over, against the left edge under its words: a caption with a PDF chip, a CSV chip on its own, a caption with the screenshot as an inline thumbnail, then prose whose two paths on disk read as links (the code-formatted one keeps its code look; `/careers` is not a link). Chips and thumbnail are the same family as the user’s attachments on the right.',
    requires: '.agent-attachments[data-side="agent"]',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="acme"]' }],
    commands: {
      agents_overview: overview(),
      agents_messages: withShared,
    },
  },
  {
    id: 'agents-files',
    title: 'Agents — the Files list for a conversation',
    looksRightWhen:
      'Opened from the header’s … menu: a “Files” dialog with All / From you / From Acme Site, All chosen. Rows newest first: the screenshot as a small thumbnail, the others as type glyphs, each with name, then kind · size · date · who sent it, and Show in Finder and Open at the end.',
    requires: '.agent-files__row',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__menu [aria-label^="Menu for"]' },
      { click: '[role="menuitem"]', text: 'Files' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: withShared,
      agents_files: ACME_FILES,
      // The shared reply names two files in Acme's project; both are there.
      agents_check_paths: acmeSharedPaths,
    },
  },
  {
    id: 'agents-files-filtered',
    title: 'Agents — the Files list, only what you sent',
    looksRightWhen:
      '“From you” is chosen; only the four files you attached are listed, without a sender in their meta line.',
    requires: '.agent-files__row',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__menu [aria-label^="Menu for"]' },
      { click: '[role="menuitem"]', text: 'Files' },
      { click: '.agent-files__filter button:nth-child(2)' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: withShared,
      agents_files: ACME_FILES,
      // The shared reply names two files in Acme's project; both are there.
      agents_check_paths: acmeSharedPaths,
    },
  },
  {
    id: 'agents-scheduled',
    title: 'Agents — the schedule popover',
    looksRightWhen:
      'Clicking “3 routines” in the Finance header opens a popover under it: the one-time check-in, the weekday routine with “Every weekday at 9:00 AM” and “Next: tomorrow at 9:00 AM” on two whole lines, and the paused Monday routine muted and last. “New routine” opens the picker below: How often chips (Every day / Weekdays (selected) / Weekly / Every few hours / Once), “At 09:00”, What holding “Brief me on Acme”, then the echo “Every weekday at 9:00 AM — Brief me on Acme” with “First run tomorrow at 9:00 AM” under it, Cancel and Schedule right-aligned. No typed grammar anywhere. Then a one-sentence footnote ending in an inline “Keep this Mac awake” link.',
    requires: '.agent-schedule__foot .text-button',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="finance"]' },
      { click: '.agent-chat__scheduled' },
      { click: '.agent-schedule__add button' },
      { fill: '#agent-schedule-what', value: 'Brief me on Acme' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_schedule_preview: schedulePreview,
    },
  },
  {
    id: 'agents-schedule-monthly',
    title: 'Agents — a monthly routine in the schedule popover',
    looksRightWhen:
      'Finance’s popover lists only a monthly routine, “Close the month: chase anything unpaid…”, with “Every month on the last Friday at 4:00 PM” and its Next line. “New routine” opens the picker with one more When chip, Monthly, pressed; under it two chips, Every month / Every 3 months (pressed), then one sentence “On the [last ▾] [Friday ▾] of the month” in two compact selects, then At 09:00. The echo reads “Every 3 months on the last Friday at 9:00 AM — Send the quarterly numbers” with the first run under it. Calm: nothing else appears.',
    requires: '.agent-schedule__monthday',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="finance"]' },
      { click: '.agent-chat__scheduled' },
      { click: '.agent-schedule__add button' },
      { click: '.agent-schedule__field .agent-schedule__chips:first-of-type button:nth-child(4)' },
      { click: '.agent-schedule__chips[aria-label="How many months"] button:nth-child(2)' },
      { select: '[aria-label="Day or weekday"]', value: '5' },
      { select: '[aria-label="Which"]', value: '-1' },
      { fill: '#agent-schedule-what', value: 'Send the quarterly numbers' },
    ],
    commands: {
      agents_overview: overview(
        TEAM.map((a) => (a.id === 'finance' ? { ...a, checkIns: [MONTHLY_CLOSE] } : a))
      ),
      agents_messages: messagesFor,
      agents_schedule_preview: schedulePreview,
    },
  },
  {
    id: 'agents-model-menu',
    title: 'Agents — Model, from the header’s ⋯ menu',
    looksRightWhen:
      'Finance’s header has one plain ⋯ at its right edge (no Model button). Its menu has a Model row with the engine at the right (Claude Code); choosing it opens Finance’s editor on the “How it runs” card, where the model, effort and routine model are set.',
    requires: '.agent-editor',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="finance"]' },
      { click: '.agent-chat__more' },
      { click: '.agent-menu [role="menuitem"]:nth-child(4)' },
    ],
    commands: {
      agents_overview: overview(),
      agents_instructions: 'Keep the books tidy and tell me before anything goes out.',
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-schedule-edit',
    title: 'Agents — editing a routine in the schedule popover',
    looksRightWhen:
      'The editor stands in for the list (the list is gone while it is open): a back arrow and “Edit routine” at the top, a quiet “Runs on” line with “Like its other routines (Fastest) ⌄” (the routine’s own model), then the picker on the weekday brief: Weekdays selected, At 09:00, What holding the brief’s own words, the echo of the routine and its first run, and Cancel / Save, Save neutral (dark keycap in light, light in dark), never Finance’s colour.',
    requires: '.agent-schedule__editor-head',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="finance"]' },
      { click: '.agent-chat__scheduled' },
      { click: '.agent-schedule__item:nth-child(2) [aria-label^="More for"]' },
      { click: '.agent-schedule__row-menu [role="menuitem"]:nth-of-type(2)' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_schedule_preview: schedulePreview,
    },
  },
  {
    id: 'agents-schedule-row-menu',
    title: 'Agents — a routine’s row menu',
    looksRightWhen:
      'Each routine row is its words (what, how often, next) with an on/off switch and a quiet ⋯ at its top right; no row has text actions under it and nothing on the list is red. The second row’s ⋯ is open: Run now, Edit, a divider, then Delete… (the only red, and it asks first).',
    requires: '.agent-schedule__row-menu',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="finance"]' },
      { click: '.agent-chat__scheduled' },
      { click: '.agent-schedule__item:nth-child(2) [aria-label^="More for"]' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_schedule_preview: schedulePreview,
    },
  },
  {
    id: 'agents-schedule-delete',
    title: 'Agents — deleting a routine asks first',
    looksRightWhen:
      'Under the second routine’s words, a line “Delete this routine? It won’t run again.” with a quiet “Keep it” and a red “Delete”. Nothing is deleted until that Delete.',
    requires: '.agent-schedule__confirm',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="finance"]' },
      { click: '.agent-chat__scheduled' },
      { click: '.agent-schedule__item:nth-child(2) [aria-label^="More for"]' },
      { click: '.agent-schedule__row-menu [role="menuitem"]:nth-of-type(3)' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_schedule_preview: schedulePreview,
    },
  },
  {
    id: 'agents-apps',
    title: 'Agents — apps your agents can use (connected)',
    looksRightWhen:
      'Connected leads: “Vercel · sam@acme.com”, “Signed in on this Mac · Acme Site can read and change (asks first); Chief of Staff can read”, “Connected as sam@acme.com” in green, and Who can use it / Remove. Connect an app lists Linear, Notion, Figma, Stripe and Sentry, each with what reading lets an agent do and Connect. Through claude.ai names Google Drive as connected there, with Open claude.ai. Set up in Claude Code says only Claude Code agents use these: figma (“Connect it above for Claude Code and Codex alike”, Connected, Remove), linear (the same line, Needs sign-in in amber, no Sign in… but “Connect above”, which brings Linear’s Connect row into view and focuses it, then Remove) and playwright (Can’t connect, set up elsewhere, no Remove). Done.',
    command: 'agents.apps',
    requires: '.agent-apps__list',
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_apps_list: agentApps(CONNECTED_APPS),
      agents_app_connections: appConnections(
        [VERCEL_CONNECTION],
        [
          {
            service: 'vercel',
            connected: { connectionId: 'conn-vercel', line: 'Connected as sam@acme.com' },
          },
        ]
      ),
    },
  },
  {
    id: 'agents-apps-empty',
    title: 'Agents — apps, nothing connected yet',
    looksRightWhen:
      'No Connected section. Connect an app lists Linear, Notion, Figma, Stripe, Vercel and Sentry, each with what reading lets an agent do and Connect; Through claude.ai says to connect Gmail, Calendar and Slack on claude.ai (Customize → Connectors) for agents on Claude Code; no Claude Code section and no terminal hint.',
    command: 'agents.apps',
    requires: '.agent-apps__list',
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_apps_list: agentApps([]),
      agents_app_connections: appConnections(),
    },
  },
  {
    id: 'agents-apps-choose',
    title: 'Agents — connecting Vercel: which agents can use it',
    looksRightWhen:
      'Vercel’s row opened downward: “Which agents can use it?” with every agent as a checkbox and only Chief of Staff ticked (opened from ⌘K), Read only / Read and change with Read only pressed, the line saying changes are refused and they can ask for more, then Cancel and “Sign in to Vercel”.',
    requires: '.agent-apps__grants',
    // Steps run before a scenario's `command`, so the palette is opened by hand.
    openSelector: AGENTS_TAB,
    steps: [
      { key: 'mod+k' },
      { fill: '.command-palette-input', value: 'Connect an app for agents' },
      { click: '.command-palette [role="option"]', text: 'Connect an app' },
      { click: '[aria-label="Connect Vercel"]' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_apps_list: agentApps([]),
      agents_app_connections: appConnections(),
    },
  },
  {
    id: 'agents-apps-connecting',
    title: 'Agents — connecting Vercel: its sign-in is open in the browser',
    looksRightWhen:
      'Vercel’s row shows a small spinner and “Vercel’s sign-in opened in your browser.” with Stop, then “Opened in your browser — didn’t see it? Open again · Copy link”, exactly as a login card says it; no Connect button on that row.',
    command: 'agents.apps',
    requires: '.agent-apps__flow',
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_apps_list: agentApps([]),
      agents_app_connections: appConnections(
        [],
        [
          {
            service: 'vercel',
            flow: {
              state: 'waiting',
              option: 'oauth',
              message: 'Vercel’s sign-in opened in your browser.',
              startedAt: now,
              url: 'https://vercel.com/oauth/authorize?client_id=demo',
              openedAt: now,
            },
          },
        ]
      ),
    },
  },
  {
    id: 'agents-when-list',
    title: 'Agents — “When…” routines listed in the schedule popover',
    looksRightWhen:
      'Lead Gen’s routines popover lists four “When…” rows, each with an on/off switch and a quiet ⋯ top right and no red anywhere: “When someone mentions you on GitHub” with what it does under it, “Checks every 10 min · checked 4 min ago · last found 2 …” and its week in tokens; “When a new email from billing@northwind.com” with “46 checks · $0.19 at API prices this week”; the assigned-on-GitHub one saying it covers the newest 300 of 412; and the paused folder one, muted and last with its switch off, saying it paused itself after 5 failed checks and why. Below, a neutral “New routine”.',
    requires: '.agent-schedule__controls',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="leadgen"]' }, { click: '.agent-chat__scheduled' }],
    commands: {
      agents_overview: overview(WHEN_TEAM),
      agents_messages: messagesFor,
      agents_apps_list: agentApps(CONNECTED_APPS),
      agents_usage: WHEN_USAGE,
      agents_schedule_preview: schedulePreview,
    },
  },
  {
    id: 'agents-when-routines',
    title: 'Agents — “When…” routines in the schedule popover',
    looksRightWhen:
      'New routine on Lead Gen’s routines: the editor stands in for the list (a back arrow and “New routine” at the top), then “At a time / When…” with When… pressed and the composer: the everyday sources first (Mail, Messages, a folder, Something else… naming Gmail), then GitHub and Linear (Linear offered since Linear is set up in Claude Code itself, not only as a claude.ai connector), each with how it’s checked and its cost, under a “When this happens” label, GitHub mentions picked; Check every 5/10/30 min/every hour; a “What” field labelled like the time picker’s; the echo “When someone mentions you on GitHub — …” and the cost sentence; Cancel and a neutral Add (never Lead Gen’s teal). Readable in light and dark.',
    requires: '.agent-when__sources',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="leadgen"]' },
      { click: '.agent-chat__scheduled' },
      { click: '.agent-schedule__add button' },
      { click: '.agent-schedule__mode [aria-pressed="false"]' },
      { click: '.agent-when__source:nth-child(5)' },
      {
        fill: '.agent-when input[aria-label="What to do when it happens"]',
        value: 'Triage it and tell me what’s urgent',
      },
    ],
    commands: {
      agents_overview: overview(WHEN_TEAM),
      agents_messages: messagesFor,
      agents_apps_list: agentApps(CONNECTED_APPS),
      agents_usage: WHEN_USAGE,
      // The "At a time" composer previews its phrase before When… is pressed.
      agents_schedule_preview: schedulePreview,
      // The composer opens on Mail, so it asks whether this Mac can read it.
      agents_watch_mac_access: { mail: { state: 'ok' }, messages: { state: 'ok' } },
    },
  },
  {
    id: 'agents-when-approval',
    title: 'Agents — a routine-woken turn asks before it sets up a paid check',
    looksRightWhen:
      'Lead Gen’s chat ends in a routine line (“1 new GitHub mention”), then an Allow / Deny card titled “Let Lead Gen check Gmail every 30 min?” whose words are prose in the card’s own font (no code box, no Details): what it waits for and does; that each check uses a little of your plan’s usage and can only read Gmail, up to 24 a day, “about 1% of a week’s usage a day” by an estimate from checks on this Mac (never tokens); and that it asks because it’s working on something a “When…” routine found. No “Always allow” is offered.',
    requires: '.agent-approval',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="leadgen"]' }],
    commands: {
      agents_overview: overview(),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'leadgen' ? WHEN_CARD_CHAT : messagesFor(args),
      agents_answer_approval: null,
    },
  },
  {
    id: 'agents-when-mail-access',
    title: 'Agents — “When an email arrives” before Full Disk Access is on',
    looksRightWhen:
      'New routine on Lead Gen, When… pressed, “An email arrives in Mail” picked (“Free · reads Mail on this Mac”), with “From (optional)” filled with billing@northwind.com and the words field empty; under them the Mac’s own words, “Reading Mail needs Full Disk Access: System Settings → Privacy & Security → Full Disk Access, then turn on …”, with Open Full Disk Access then Check again under it; Check every 1/5/10/30 min; no echo and nothing repeated under the form; Add disabled.',
    requires: '.agent-when__sources',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="leadgen"]' },
      { click: '.agent-chat__scheduled' },
      { click: '.agent-schedule__add button' },
      { click: '.agent-schedule__mode [aria-pressed="false"]' },
      { click: '.agent-when__source:nth-child(1)' },
      { fill: '.agent-when input[aria-label="Only from"]', value: 'billing@northwind.com' },
      {
        fill: '.agent-when input[aria-label="What to do when it happens"]',
        value: 'File the invoice and tell me the total',
      },
    ],
    commands: {
      agents_overview: overview(WHEN_TEAM),
      agents_messages: messagesFor,
      agents_apps_list: agentApps(CONNECTED_APPS),
      agents_usage: WHEN_USAGE,
      agents_schedule_preview: schedulePreview,
      agents_watch_mac_access: {
        mail: {
          state: 'full_disk_access',
          words:
            'Reading Mail needs Full Disk Access: System Settings → Privacy & Security → Full Disk Access, then turn on Mogbot.',
          settings: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
        },
        messages: { state: 'ok' },
      },
    },
  },
  {
    id: 'agents-when-custom',
    title: 'Agents — adding a “When…” routine that checks through a connector',
    looksRightWhen:
      'Linear is set up only as a claude.ai connector, so six sources are offered (no Linear); “Something else…” is chosen, with “a new email from dana@acme.com” and what to do typed, and “Through” offers only the apps set up in Claude Code itself (figma, playwright; never “claude.ai …”), figma picked. The interval choices start at every 15 min with 30 pressed (a model check costs a call), and the line under says each check is a short read-only Claude Code call on Haiku, up to 24 a day, counted in Lead Gen’s usage, and that the first check only notes what’s already there. Add is enabled, with no Cancel (there is nothing to go back to).',
    requires: '.agent-when__sources',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="leadgen"]' },
      { click: '.agent-chat__header [aria-label^="Schedule a routine"]' },
      { click: '.agent-schedule__mode [aria-pressed="false"]' },
      { click: '.agent-when__source:nth-child(4)' },
      {
        fill: '.agent-when input[aria-label="What to look out for"]',
        value: 'a new email from dana@acme.com',
      },
      {
        fill: '.agent-when input[aria-label="What to do when it happens"]',
        value: 'Draft a reply and tell me',
      },
      { click: '.agent-when [aria-label="Which app to check through"] button:first-child' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_apps_list: agentApps([
        {
          name: 'claude.ai Linear',
          target: 'https://mcp.linear.app/mcp',
          status: 'connected',
          source: 'claudeAi',
        },
        ...CONNECTED_APPS.filter((a) => a.name !== 'linear'),
      ]),
      // The composer opens on Mail, so it asks whether this Mac can read it.
      agents_watch_mac_access: { mail: { state: 'ok' }, messages: { state: 'ok' } },
    },
  },
  {
    id: 'agents-schedule-empty',
    title: 'Agents — scheduling for an agent with nothing scheduled',
    looksRightWhen:
      'The header’s Routines button, with words. Open, with nothing scheduled it goes straight to “New routine” (no list, no back arrow): At a time picked, Weekdays, At 09:00, What focused and empty, the echo ending in “…” and “now say what Lead Gen should do” under it; Schedule is disabled and there is no Cancel.',
    requires: '.agent-schedule__body[data-view="editor"]',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="leadgen"]' },
      { click: '.agent-chat__header [aria-label^="Schedule a routine"]' },
    ],
    commands: {
      agents_schedule_preview: schedulePreview,
      agents_overview: overview(),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-search',
    title: 'Agents — searching every conversation',
    looksRightWhen:
      'The sidebar’s top field (where the palette trigger sits elsewhere) holds “footer”; there is no second search field and no magnifier on the mode toggle. The agent rows give way to hits grouped by agent: the badge in the rows’ avatar column, the name beside it, and each two-line snippet on the text column with “footer” highlighted, who said it, and a time. Agent-to-agent lines show the peer.',
    openSelector: AGENTS_TAB,
    requires: '.agents-search__hit',
    steps: [{ fill: '.agents-top-search input', value: 'footer' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_search: searchFor,
    },
  },
  {
    id: 'agents-search-jump',
    title: 'Agents — a search hit opened',
    looksRightWhen:
      'Clicking the “dead links” hit opens the Chief of Staff chat with the agent-to-agent thread expanded and centred, ringed briefly in the agent’s colour.',
    openSelector: AGENTS_TAB,
    requires: '.agents-search__hit',
    steps: [
      { fill: '.agents-top-search input', value: 'dead links' },
      { click: '.agents-search__hit:nth-of-type(2)' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_search: searchFor,
    },
  },
  {
    id: 'agents-edit-usage',
    title: 'Agents — editing an agent: model and usage',
    looksRightWhen:
      'The editor shows a Default / Opus / Sonnet / Haiku control with Sonnet chosen, and under it quiet This week / Its routines / All time lines: cost (“$3.81 at API prices”, said as what it is, since Claude reported no plan), tokens, turns and time, as reported; Its routines reads “$0.84 at API prices this week”.',
    openSelector: AGENTS_TAB,
    requires: '[aria-labelledby="settings-group-agent-usage"]',
    steps: [
      { click: '.agent-chat__menu [aria-label^="Menu for"]' },
      { click: '[role="menuitem"]', text: 'Instructions and memory' },
      { click: '.agent-sheet__tabs [data-tab-value="usage"]' },
    ],
    commands: {
      agents_overview: overview(
        TEAM.map((a) => (a.id === 'chief' ? { ...a, model: 'sonnet' } : a))
      ),
      agents_messages: messagesFor,
      agents_instructions: 'Keep the team moving.',
      agents_usage: {
        week: totals(14, 412_000, 3.81, 22),
        allTime: totals(161, 5_930_000, 47.2, 274),
        routines: [{ id: 'ci2', week: totals(3, 96_000, 0.84, 4) }],
      },
    },
  },
  {
    id: 'agents-edit-routine-cap',
    title: 'Agents — a routines cap, reached, on the Usage tab',
    looksRightWhen:
      'On the Chief’s Usage tab, under the Usage card, a “Routines cap” card: “Pause its routines after” with a quiet “2M tokens” menu at its right, then This week · “Reached: 2.1M of 2M tokens this week. Its routines don’t start. They start again on <a weekday> if nothing more runs.” Under the card, one muted footnote saying it is in tokens as the engine reports them, that your own messages, Run now and one-time reminders still run, and that it lifts as older days leave the week. No percent and no dollar figure anywhere in the card.',
    openSelector: AGENTS_TAB,
    requires: '[aria-labelledby="settings-group-agent-routine-cap"]',
    clipSelector: '.agent-sheet',
    steps: [
      { click: '.agent-chat__menu [aria-label^="Menu for"]' },
      { click: '[role="menuitem"]', text: 'Instructions and memory' },
      { click: '.agent-sheet__tabs [data-tab-value="usage"]' },
    ],
    commands: {
      agents_overview: overview(
        TEAM.map((a) =>
          a.id === 'chief' ? { ...a, routineCap: { tokens: 2_000_000, reachedAt: 1 } } : a
        )
      ),
      agents_messages: messagesFor,
      agents_instructions: 'Keep the team moving.',
      agents_usage: {
        week: totals(31, 2_100_000, 19.4, 58),
        allTime: totals(161, 5_930_000, 47.2, 274),
        routines: [{ id: 'ci2', week: totals(24, 1_700_000, 15.1, 40) }],
        routineCap: {
          tokens: 2_000_000,
          used: 2_100_000,
          reached: true,
          liftsOn: new Date(Date.now() + 4 * 86_400_000).toISOString().slice(0, 10),
        },
      },
    },
  },
  {
    id: 'agents-memory',
    title: 'Agents — what an agent remembers, in the editor',
    looksRightWhen:
      'Editing Finance, an underline tab bar reads Agent | Memory with Memory chosen. Under a muted one-line explanation, Finance’s own memory as hairline-separated rows (the accountant, the invoice rule over two lines, EUR), then a quiet “Imported from Grok Bot” heading with two rows under it. Pointing at a row shows a pencil and a bin at its right. At the bottom, one field “Something Finance should remember” with an Add button.',
    openSelector: AGENTS_TAB,
    requires: '.agent-memory__item',
    steps: [
      { click: '[data-agent-id="finance"]' },
      { click: '.agent-chat__menu [aria-label^="Menu for"]' },
      { click: '[role="menuitem"]', text: 'Instructions and memory' },
      { click: '.agent-sheet__tabs [data-tab-value="memory"]' },
      { hover: '.agent-memory__item:nth-child(2)' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_instructions: 'Keep the books tidy and tell me before anything goes out.',
      agents_usage: { week: totals(6, 120_000, 1.2, 9), allTime: totals(40, 900_000, 9.4, 70) },
      agents_memory: { entries: MEMORY },
    },
  },
  {
    id: 'agents-memory-edit',
    title: 'Agents — editing one memory in place',
    looksRightWhen:
      'In Finance’s Memory tab, the second row has become a two-line text area holding “Invoices go out on the 1st, never on weekends.” on two lines, with Cancel and Save under it on the right. The other rows are unchanged.',
    openSelector: AGENTS_TAB,
    requires: '.agent-memory__item[data-editing] textarea',
    steps: [
      { click: '[data-agent-id="finance"]' },
      { click: '.agent-chat__menu [aria-label^="Menu for"]' },
      { click: '[role="menuitem"]', text: 'Instructions and memory' },
      { click: '.agent-sheet__tabs [data-tab-value="memory"]' },
      { click: '.agent-memory__item:nth-child(2) [aria-label^="Edit"]' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_instructions: 'Keep the books tidy and tell me before anything goes out.',
      agents_usage: { week: totals(6, 120_000, 1.2, 9), allTime: totals(40, 900_000, 9.4, 70) },
      agents_memory: { entries: MEMORY },
    },
  },
  {
    id: 'agents-remember',
    title: 'Agents — “Remember this” on a reply',
    looksRightWhen:
      'Over Finance’s chat, a small “Remember this” dialog: a three-line field holding the one-line summary of the reply (“Northwind pays in the next payment run; chase them on the 1st.”), a muted line saying it goes into Finance’s memory and where to edit it, then Cancel and a primary Remember.',
    openSelector: AGENTS_TAB,
    requires: '.agent-remember textarea',
    steps: [
      { click: '[data-agent-id="finance"]' },
      { hover: '.agent-chat__row--agent:last-of-type' },
      { click: '.agent-chat__row--agent:last-of-type [aria-label="Remember this"]' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_memory_suggest: 'Northwind pays in the next payment run; chase them on the 1st.',
    },
  },
  {
    id: 'agents-schedule-history',
    title: 'Agents — a routine’s past runs, and one being retried',
    looksRightWhen:
      'Finance’s schedule popover. The weekday brief reads “Every weekday at 9:00 AM · retrying today …” in amber, and under it a quiet “Hide past runs” toggle, opened: a list of its runs newest first, each a time and an outcome — the retry in amber with the overloaded error, a red one that needed Gmail signed in again, and “Ran” for the rest.',
    openSelector: AGENTS_TAB,
    requires: '.agent-schedule__history .agent-schedule__run',
    steps: [
      { click: '[data-agent-id="finance"]' },
      { click: '.agent-chat__scheduled' },
      { click: '.agent-schedule__last' },
    ],
    commands: {
      agents_overview: overview(
        TEAM.map((a) => (a.id === 'finance' ? { ...a, checkIns: WITH_HISTORY } : a))
      ),
      agents_messages: messagesFor,
      agents_schedule_preview: schedulePreview,
    },
  },
  {
    id: 'agents-engine-picker',
    title: 'Agents — moving an agent to Codex in the editor',
    looksRightWhen:
      'Editing the Chief of Staff: the How it runs card reads Runs on · Codex, Model · Default, Project; under the card one muted footnote saying its next message starts fresh on Codex, handed the recent conversation, instructions and memory carried over.',
    openSelector: AGENTS_TAB,
    requires: '.agent-sheet__note',
    clipSelector: '.agent-editor',
    steps: [
      { click: '.agent-chat__menu [aria-label^="Menu for"]' },
      { click: '[role="menuitem"]', text: 'Instructions and memory' },
      { click: '.agent-sheet__menu[aria-label^="Runs on"]' },
      { click: '[role="menuitem"]', text: 'Codex' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      agents_instructions: 'Keep the team moving.',
      agents_usage: { week: totals(0, 0, 0, 0), allTime: totals(0, 0, 0, 0) },
    },
  },
  {
    id: 'agents-engine-unavailable',
    title: 'Agents — a new agent when Codex isn’t signed in',
    looksRightWhen:
      'The New agent dialog: “Runs on” shows Claude Code chosen and Codex greyed out (not clickable). Under it, one muted line on what protects a Claude Code agent (edits in your projects and its tools in this app go ahead; anything else asks first unless already allowed), then “Codex isn’t signed in.” with a “Sign in to Codex” text button. Nothing claims Codex is ready.',
    openSelector: AGENTS_TAB,
    requires: '.agent-sheet__menu[aria-label^="Runs on"]',
    clipSelector: '.agent-editor',
    steps: [{ click: '.agents-list__new' }, { click: '.new-agent__more' }],
    commands: {
      agents_overview: {
        ...overview(),
        engines: [ENGINES[0], { ...ENGINES[1], signedIn: false }],
      },
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-engine-one',
    title: 'Agents — a new agent with only Claude Code installed',
    looksRightWhen:
      'The New agent dialog has no “Runs on” control at all: name, colour, then “Add a role and instructions”, and Advanced, opened: Model, project, apps, then one muted line in plain words, “It changes files in its project and its own folder without asking. For anything else, its Independence setting decides whether it asks you first.” (no “enforces”, no engine name in it). At the foot a quiet “Also use Codex” text button. No greyed-out Codex, no jargon.',
    openSelector: AGENTS_TAB,
    requires: '.agent-sheet [aria-labelledby="settings-group-agent-runs-on"]',
    clipSelector: '.agent-editor',
    steps: [
      { click: '.agents-list__new' },
      { click: '.new-agent__more' },
      { click: '.agent-editor__fill-in' },
    ],
    commands: {
      agents_overview: {
        ...overview(),
        engines: [ENGINES[0], { ...ENGINES[1], installed: false, signedIn: false }],
      },
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-codex-cant-ask',
    title: 'Agents — a Codex agent on a Codex that can’t ask',
    looksRightWhen:
      'Research’s chat, with one muted line just above the composer: “Codex can’t stop to ask you here, so anything that needs your OK is refused. Updating Codex fixes this.” Everything else as in a normal Codex chat.',
    openSelector: AGENTS_TAB,
    requires: '[data-testid="agent-cant-ask"]',
    steps: [{ click: '[data-agent-id="research"]' }],
    commands: {
      agents_overview: {
        ...overview(CODEX_TEAM),
        engines: [ENGINES[0], { ...ENGINES[1], asks: false }],
      },
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'research' ? CODEX_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-codex-chat',
    title: 'Agents — an agent running on Codex',
    looksRightWhen:
      'Research’s chat looks like every other agent’s: a quiet “Runs on Codex from its next message” note, the question, an unboxed prose reply, and the newest question with Research working under it (“$ rg -l "annual" pricing/”). The header shows Research’s name and status, no engine; its … menu says “Model · runs on Codex”.',
    openSelector: AGENTS_TAB,
    requires: '.agent-chat__header',
    steps: [{ click: '[data-agent-id="research"]' }],
    commands: {
      agents_overview: overview(CODEX_TEAM),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'research' ? CODEX_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-first-run',
    title: 'Agents — first open: the Chief of Staff says hello',
    looksRightWhen:
      'The Chief’s chat opens on its greeting, laid out as the Chief’s first message like any other (left-aligned, where the conversation starts, under its timestamp). Under it, at the same left edge, four starters with no trailing “…” (Brief me every morning, Make me an agent, Research it and write it up, Plan a trip), all neutral outline buttons, then a quieter borderless More ideas…. No power-management note and no import pitch in the sidebar yet. Nothing is said twice: the header has Schedule and Model but no Usage (nothing read yet), and the sidebar footer has Routines and a calm “Usage” with no “Not read yet” and no empty bar. The composer is ready.',
    command: 'agents.open',
    requires: '.agent-chat__messages > .agent-chat__starters',
    commands: {},
  },
  {
    id: 'agents-first-run-empty',
    title: 'Agents — a Chief with no greeting (an older chat, emptied)',
    looksRightWhen:
      'Avatar and name centred, then one line in the Chief’s voice (“Tell me what you’re working on and I’ll put a team together…”) and the four starters and More ideas… under it. Nothing else.',
    command: 'agents.open',
    requires: '.agent-chat__empty .agent-chat__starters',
    commands: { agents_messages: [] },
  },
  {
    id: 'agents-first-run-awake',
    title: 'Agents — What’s in flight, with what keeps agents running',
    looksRightWhen:
      'At the foot of What’s in flight, once an agent is working or something is scheduled: “Agents run on this Mac. Closing the window keeps them going; quitting stops them, and sleep pauses them.”, “Keep this Mac awake” and “Keep running when closed” ticked and pressed, “Open at login” not, and the quieter “Around the clock?” line.',
    command: 'agents.team',
    requires: '.agents-team .agents-stay-on',
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      get_stay_on: {
        supported: true,
        keepAwake: true,
        keepRunning: true,
        openAtLogin: false,
        openAtLoginAvailable: true,
      },
    },
  },
  {
    id: 'agents-new',
    title: 'Agents — New agent, the simple first screen',
    looksRightWhen:
      'A 560px dialog: “New agent” and a × in the header; a big live key preview centred; a 40px name field (“Name your agent”, centred text); the colour row left-aligned (14 dots, one selected with a ring); a Faces | Icons switch with Faces selected and the 34 faces drawn on the chosen colour, a name under each; the caps label “What should it do? (optional)” over a 68px box. Footer: More options… at the left, Cancel (outline) and Create (strong, neutral, disabled until there is a name). Rectangular buttons, no pills.',
    command: 'agents.new',
    requires: '.new-agent',
    commands: {},
  },
  {
    id: 'agents-new-advanced',
    title: 'Agents — creating an agent, Advanced open',
    looksRightWhen:
      'After “fill it in yourself”: Start from (Blank pressed), Name, the brief, then Advanced open under it: Runs on, Model (Default / Opus / Sonnet / Haiku), Works in, Apps, scrolled so Apps sits whole above the footer, not cut in half by it. (Colour is with the shape and face, behind the avatar beside Name.)',
    // Steps run before a scenario's command, so the dialog is opened by its button.
    steps: [
      { click: '.agents-list__new' },
      { click: '.new-agent__more' },
      { click: '.agent-editor__fill-in' },
    ],
    requires: '.agent-sheet__menu',
    commands: {},
  },
  {
    id: 'agents-import',
    title: 'Agents — import, remote access off (an export or a pasted reply)',
    looksRightWhen:
      'Remote access is off, so it opens on the path that needs nothing set up. The lede names Grok Bot, OpenBot, OpenClaw and Hermes and says you check everything in Chief of Staff’s chat first; a quiet link “Connect your assistant over Remote access instead”. A dashed drop area: “Drop an export here”, a hint naming the file kinds and ~/.openclaw, ~/.hermes, with “Choose a file…” and “Choose a folder…”. Then “No export? Ask your assistant for one.” and two numbered steps (the message with Copy message; the paste field). Footer: the note about passwords and paused routines, Cancel, and a disabled “Review in Chief of Staff’s chat”.',
    command: 'agents.import',
    requires: '.agents-import-drop',
    clipSelector: '.agents-import',
    commands: {},
  },
  {
    id: 'agents-import-copied',
    title: 'Agents — import, message copied',
    looksRightWhen:
      'After Copy message: the button reads “Copied” with a check, the hint beside it says to paste it into a chat with your assistant, step 1’s marker is a check and step 2’s number is ringed.',
    openSelector: AGENTS_TAB,
    requires: '.agents-import-message__copy[data-copied]',
    clipSelector: '.agents-import',
    steps: [{ click: IMPORT_STARTER }, { click: '.agents-import-message__copy:not(:disabled)' }],
    commands: { ...UNDECIDED },
  },
  {
    id: 'agents-import-paste-gaps',
    title: 'Agents — import, a pasted reply with things still missing',
    looksRightWhen:
      'Step 1 folded to a ticked line with “Show message”, and the drop area gone. Right under the paste, first: “Still missing: 4 things. Send this, then paste the answer under the last one.” with the follow-up message (part 2 of 2, Travel’s watches and apps, tasks, open conversations) and a secondary Copy message. Then “3 agents from Grok Bot”, three rows (Finance, Travel, Inbox) with neutral New chips and counts (Instructions · 2 memories · 1 routine…). A neutral note: Atlas was the main agent there and is offered as notes for Chief of Staff, 4 facts about you, 1 password or key left out. Review in Chief of Staff’s chat is enabled.',
    requires: '.agents-import-followup',
    clipSelector: '.agents-import',
    openSelector: AGENTS_TAB,
    steps: [{ click: IMPORT_STARTER }, { fill: '.agents-import__paste', value: PASTED_REPLY }],
    commands: { ...UNDECIDED, agents_import_text_preview: EXPORT_PREVIEW_GAPS },
  },
  {
    id: 'agents-import-paste-complete',
    title: 'Agents — import, a pasted reply with everything',
    looksRightWhen:
      'As agents-import-paste-gaps, but nothing is missing: no follow-up box. The primary “Review in Chief of Staff’s chat” is enabled.',
    requires: '.agents-import-agent',
    clipSelector: '.agents-import',
    openSelector: AGENTS_TAB,
    steps: [{ click: IMPORT_STARTER }, { fill: '.agents-import__paste', value: PASTED_REPLY }],
    commands: {
      ...UNDECIDED,
      agents_import_text_preview: { ...EXPORT_PREVIEW_GAPS, gaps: [], followUp: null },
    },
  },
  {
    id: 'agents-import-long',
    title: 'Agents — import, a twelve-agent team',
    looksRightWhen:
      '“12 agents from Grok Bot”. The list scrolls inside the dialog; the dialog does not grow past the window and the footer with “Review in Chief of Staff’s chat” stays in view.',
    requires: '.agents-import-agent',
    clipSelector: '.agents-import',
    openSelector: AGENTS_TAB,
    steps: [{ click: IMPORT_STARTER }, { fill: '.agents-import__paste', value: PASTED_REPLY }],
    commands: { ...UNDECIDED, agents_import_text_preview: EXPORT_PREVIEW_LONG },
  },
  {
    id: 'agents-import-paste-problems',
    title: 'Agents — import, a pasted reply with mistakes',
    looksRightWhen:
      'A calm amber-edged note under the paste, not a JSON debugger: one plain sentence and a quiet “Show details”. No line numbers on screen until Show details is clicked. Review stays disabled.',
    requires: '.agents-import-problems',
    clipSelector: '.agents-import',
    openSelector: AGENTS_TAB,
    steps: [
      { click: IMPORT_STARTER },
      { fill: '.agents-import__paste', value: '```json\n{"agents":[{"name":"Finance",},]}\n```' },
    ],
    commands: {
      ...UNDECIDED,
      agents_import_text_preview: {
        ...EMPTY_EXPORT_PREVIEW,
        format: 'Pasted reply',
        problems: [
          'The JSON has a trailing comma at line 1 (a comma right before a } or ]). Delete that comma, or ask the assistant to send it again as valid JSON.',
        ],
      },
    },
  },
  {
    id: 'agents-import-file',
    title: 'Agents — import, an OpenClaw folder picked',
    looksRightWhen:
      'The drop area shows the folder’s name (.openclaw) with its path under it and “Use something else”; the message and paste steps are gone. “2 agents from OpenClaw”, rows for Molty and Desk with counts, and a neutral note: 1 fact about you offered as notes for Chief of Staff, and “Not read: OpenClaw’s scheduled jobs. Newer versions keep them in a database…”. Review in Chief of Staff’s chat is enabled.',
    requires: '.agents-import-drop[data-file]',
    clipSelector: '.agents-import',
    openSelector: AGENTS_TAB,
    steps: [{ click: IMPORT_STARTER }, { click: '.agents-import-drop__folder' }],
    commands: {
      ...UNDECIDED,
      'plugin:dialog|open': '/Users/ana/.openclaw',
      agents_import_file_preview: EXPORT_PREVIEW_OPENCLAW,
    },
  },
  {
    id: 'agents-import-other-app',
    title: 'Agents — import, the other app’s team is on this Mac',
    looksRightWhen:
      'A segmented pair under the title, “From another assistant” first and “From Ship Studio” second, chosen. The lede says each agent comes with its instructions, memory, files and chat history and picks up from its most recent messages, and that Chief of Staff gets a recap of Ship Studio’s Chief’s conversation. “5 agents in Ship Studio · 2 new, 1 merges into Chief of Staff”, then one row each: Chief of Staff with “Merges into Chief of Staff”, Finance and Travel “New”, Research muted “Already here”, Inbox muted with an amber “Stays behind” and why. Under the list one neutral recessed note with an info mark: secrets stay behind and who will ask again; 4 routines arrive paused while their copies in Ship Studio keep running; Finance works in the same project folder as Ship Studio’s copy. Then a checkbox, off: “Keep their “Always allow” rules (3)” with a muted line on what each choice means. Footer: “Nothing in Ship Studio changes…”, Cancel, primary “Import 2 agents and merge”.',
    // The modal opens on another assistant; the other app is the second segment.
    openSelector: AGENTS_TAB,
    requires: '.agents-import-behind',
    clipSelector: '.agents-import',
    steps: [
      { click: IMPORT_STARTER },
      { click: '.agents-import__tabs [role="tab"]:nth-of-type(2)' },
    ],
    commands: {
      ...UNDECIDED,
      agents_other_app_preview: OTHER_APP_PREVIEW,
    },
  },
  {
    id: 'agents-import-other-app-detail',
    title: 'Agents — import from the other app, reading an agent',
    looksRightWhen:
      'The same list with Finance open: “Conversation” (its chat history comes with it, picking up from the most recent messages), instructions in a recessed box, memory as a list, “Routines, arriving paused” with each schedule in bold, “Always allows: git push and example-bank.com”, and its project path with a muted line that its Ship Studio copy works in the same folder.',
    // Steps run before a palette command, so these walk in from the sidebar note.
    openSelector: AGENTS_TAB,
    requires: '.agents-import-agent[data-open]',
    clipSelector: '.agents-import',
    steps: [
      { click: IMPORT_STARTER },
      { click: '.agents-import__tabs [role="tab"]:nth-of-type(2)' },
      { click: '.agents-import-agent:nth-child(2) .agents-import-agent__row' },
    ],
    commands: {
      ...UNDECIDED,
      agents_other_app_preview: OTHER_APP_PREVIEW,
    },
  },
  {
    id: 'agents-import-other-app-done',
    title: 'Agents — import from the other app, done',
    looksRightWhen:
      'The shared done state: “Your team is here”, “2 new agents · 1 updated”, three pills (Chief of Staff, Finance, Travel); Inbox in the calm amber “A few things didn’t come across” note; then a NEUTRAL recessed note (info mark, no amber) titled “Before they get going”: Finance will ask again for Stripe key and Bank login; 4 routines arrived paused and their copies keep running; “Always allow” rules stayed behind for Chief of Staff (npm test) and Finance; Research was already here. Then “Say hi to your team.”',
    openSelector: AGENTS_TAB,
    requires: '.agents-import-done .agents-import-behind',
    clipSelector: '.agents-import',
    steps: [
      { click: IMPORT_STARTER },
      { click: '.agents-import__tabs [role="tab"]:nth-of-type(2)' },
      { click: IMPORT_BUTTON },
    ],
    commands: {
      ...UNDECIDED,
      agents_other_app_preview: OTHER_APP_PREVIEW,
      agents_other_app_import: {
        created: ['Finance', 'Travel'],
        updated: ['Chief of Staff'],
        skipped: [['Inbox', 'You already have an agent called Inbox here.']],
        routinesSet: [],
        routinesRefused: [],
        appName: 'Ship Studio',
        already: ['Research'],
        routinesPaused: 4,
        messages: 331,
        secretsLeft: [{ agent: 'Finance', secrets: ['Stripe key', 'Bank login'] }],
        rulesKept: [],
        rulesLeft: [
          { agent: 'Chief of Staff', rules: ['npm test'] },
          { agent: 'Finance', rules: ['git push', 'example-bank.com'] },
        ],
        filesSkipped: [],
      },
    },
  },
  {
    id: 'agents-import-connected',
    title: 'Agents — import, remote access on, before Start',
    looksRightWhen:
      'No other app here, so no segments: one path. The lede says the other assistant answers a short interview run as Chief of Staff and you review every agent before anything is created. Under it, a recessed two-column box: “It can” (answer questions about its agents; stage them for your review) and “It can’t” (see your chats, files, memory or other agents; create or change anything; start without you). Step 1 is ticked with “Remote access is on”; step 2 “Start, then send it a message” says Start allows one import, with a primary Start button; no message is shown yet. Step 3 “Allow it, then review in Chief of Staff’s chat”.',
    command: 'agents.import',
    requires: '[data-testid="agents-import-start"]',
    clipSelector: '.agents-import',
    commands: { get_remote_access_status: remoteStatus({ enabled: true, serverRunning: true }) },
  },
  {
    id: 'agents-import-started',
    title: 'Agents — import, armed with Start',
    looksRightWhen:
      'As agents-import-connected, after Start: step 2 now reads “Send it this message” with the message (it names import_conversation and says the import ends in your review) and a primary Copy message. The footer gained a quiet Cancel beside Done.',
    command: 'agents.import',
    requires: '.agents-import-message',
    clipSelector: '.agents-import',
    commands: {
      get_remote_access_status: remoteStatus({ enabled: true, serverRunning: true }),
      agents_import_talk: gateWith(null, true),
    },
  },
  {
    id: 'agents-import-connector-live',
    title: 'Agents — import, the interview going on',
    looksRightWhen:
      'As agents-import-started, but Grok is already talking: step 2 is folded and ticked with “Sent”; step 3 is current and reads, with a softly breathing blue dot, “Grok is answering Chief of Staff’s questions · Finance and Travel staged”, and “Open Chief of Staff” is the primary button. The footer has Stop import beside Done.',
    command: 'agents.import',
    requires: '.agents-import-watch__live',
    clipSelector: '.agents-import',
    commands: {
      get_remote_access_status: remoteStatus({ enabled: true, serverRunning: true }),
      agents_import_talk: gateWith({}),
    },
  },
  {
    id: 'agents-import-paste-fallback',
    title: 'Agents — import, remote access on, choosing an export or a paste instead',
    looksRightWhen:
      'Reached from “No Remote access? Use an export or paste a reply” on the connector path: the export and paste path, with the quiet link back “Connect your assistant over Remote access instead” under the lede.',
    openSelector: AGENTS_TAB,
    requires: '.agents-import-drop',
    clipSelector: '.agents-import',
    steps: [{ click: IMPORT_STARTER }, { click: PASTE_LINK }],
    commands: {
      ...UNDECIDED,
      get_remote_access_status: remoteStatus({ enabled: true, serverRunning: true }),
    },
  },
  {
    id: 'agents-import-consent',
    title: 'Agents — another assistant asks to start an import',
    looksRightWhen:
      'The Chief’s chat ends on a request card: download icon, “Grok wants to bring its agents over”, prose that Grok talks to a separate conversation that can only stage agents and can’t see chats, files or other agents, nothing created until you import; then Grok’s first message in quotes. Deny and a neutral Allow on the right. Above the composer one bar, amber dot: “Import from Grok · Needs your OK” / “Nothing has been shared yet.”, and a plain secondary Stop (not red). The bar never mentions “the card”.',
    command: 'agents.open',
    requires: '[data-testid="agent-import-talk"][data-state="awaiting_consent"]',
    commands: {
      agents_overview: overview([{ ...TEAM[0], pendingApprovals: 1 }]),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? [...CHIEF_CHAT.slice(0, 2), CONSENT_CARD] : messagesFor(args),
      agents_import_talk: gateWith({ state: 'awaiting_consent', staged: [], exchanges: 1 }),
    },
  },
  {
    id: 'agents-import-talk',
    title: 'Agents — the sealed import interview, live in the Chief’s chat',
    looksRightWhen:
      'The Chief’s chat. The answered consent card (“Allowed”), then a quiet note that Grok is talking to a separate conversation that can’t see your chats, not this one. Grok’s lines sit on the left labelled “From Grok” over outlined recessed bubbles, in plain text exactly as sent; replies to Grok are indented, labelled “To Grok · from the import conversation” over dashed bubbles. The working pill under the last message is the three dots alone, in one even wave (all three move, in turn, on one clock), with no words: the bar says it. The pill’s ⋯ is hidden until the row is hovered. Above the composer one single-line bar, the same three dots in the running blue: “Importing from Grok”, then muted tabular “1 agent staged”, and a secondary Stop. No second line.',
    command: 'agents.open',
    requires: '[data-testid="agent-import-talk"][data-state="interviewing"]',
    commands: {
      agents_overview: overview([
        { ...TEAM[0], status: status('working', 'Bringing in agents from Grok') },
        TEAM.find((a) => a.id === 'finance') ?? TEAM[1],
      ]),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? IMPORT_TALK_CHAT : messagesFor(args),
      agents_import_talk: gateWith({ staged: ['Finance'], busy: true }),
    },
  },
  {
    id: 'agents-import-receiving',
    title: 'Agents — import, past conversations arriving',
    looksRightWhen:
      'As agents-import-talk, but the bar above the composer reads “Importing from Grok” then muted “2 agents staged · 37 conversations”, still one line, the same height as agents-import-talk, with a secondary Stop. Nothing about the counts is in accent colour.',
    command: 'agents.open',
    requires: '[data-testid="agent-import-talk"][data-state="interviewing"]',
    commands: {
      agents_overview: overview([
        { ...TEAM[0], status: status('working', 'Bringing in agents from Grok') },
        TEAM.find((a) => a.id === 'finance') ?? TEAM[1],
      ]),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? IMPORT_TALK_CHAT : messagesFor(args),
      agents_import_talk: gateWith({ conversations: 37, busy: true }),
    },
  },
  {
    id: 'agents-import-playback',
    title: 'Agents — import, the plan played back: anything missing?',
    looksRightWhen:
      'The Chief’s chat ends on one card: download icon, “Here’s what your 2 agents will do for you”, a muted lede that this is what was understood from Grok and nothing is created yet. Then “Finance” in label weight over a bullet list in secondary text: its job, the weekday 09:00 routine (arrives paused), what it watches for, the apps it used with Grok, three “I’ll keep in mind” lines, the logins it needs, connected on sign-in cards, 37 past conversations. Then “Travel” with its own list. Then “Is there anything I’m missing?” over a two-line field with an example placeholder. Right-aligned: a secondary Add this (disabled while the field is empty), then a neutral That’s everything. The bar above the composer: amber dot, “Import from Grok · check the plan” / “Is anything missing? Nothing is created until you import.”',
    command: 'agents.open',
    requires: '[data-testid="agent-import-playback"]',
    commands: {
      agents_overview: overview([
        { ...TEAM[0], pendingApprovals: 1 },
        TEAM.find((a) => a.id === 'finance') ?? TEAM[1],
      ]),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? [...REVIEW_CHAT, PLAYBACK_CARD()] : messagesFor(args),
      agents_import_talk: gateWith({ state: 'playback', conversations: 37, playbacks: 1 }),
    },
  },
  {
    id: 'agents-import-review',
    title: 'Agents — the review card: Grok’s agents, staged',
    looksRightWhen:
      'One card: download icon, “Bring in 2 agents from Grok”. A muted lede: read each agent’s instructions before you import; only what’s ticked is created; routines paused, logins asked for securely, no permissions. Grok’s summary in italics. Two rows in the same row component as the Ship Studio import: tick box, avatar, “Finance (from Grok)” with a neutral “Name taken here” chip, role, muted counts; under it its instructions in a recessed box in proportional type. “Travel” with a neutral “New”. An unticked “Add to Chief of Staff’s notes”. Right-aligned: Don’t import, then a neutral Import 2 agents. The bar above the composer has an amber dot: “Import from Grok · ready to review” / “Nothing is created until you import.”, and the card’s buttons are fully in view above it.',
    command: 'agents.open',
    requires: '[data-testid="agent-import-review"]',
    commands: {
      agents_overview: overview([
        { ...TEAM[0], pendingApprovals: 1 },
        TEAM.find((a) => a.id === 'finance') ?? TEAM[1],
      ]),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? [...REVIEW_CHAT, REVIEW_CARD()] : messagesFor(args),
      agents_import_talk: gateWith({ state: 'review' }),
      agents_import_review_current: REVIEW,
    },
  },
  {
    id: 'agents-import-review-coverage',
    title: 'Agents — the review card after a thorough import: what Grok told the Chief, by area',
    looksRightWhen:
      'As agents-import-review, plus a “What Grok told Chief of Staff” list: Agents and projects: 2 facts; Routines and schedules: 3 facts; People and contacts: 4 facts; Ongoing tasks: 2 facts · Not confirmed complete (muted); Preferences: 5 facts; Accounts and tools: none; Personal facts: 3 facts; Open conversations: Not covered (muted); “Mentioned but not followed up: the cabin” (muted); “Stopped at the message limit…” in muted text. Under it “Add to Chief of Staff’s notes” is TICKED, with “· by area, as above. Saved only when you import.”',
    command: 'agents.open',
    requires: '[data-testid="agent-import-coverage"]',
    commands: {
      agents_overview: overview([
        { ...TEAM[0], pendingApprovals: 1 },
        TEAM.find((a) => a.id === 'finance') ?? TEAM[1],
      ]),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? [...REVIEW_CHAT, COVERAGE_REVIEW_CARD()] : messagesFor(args),
      agents_import_talk: gateWith({ state: 'review' }),
      agents_import_review_current: COVERAGE_REVIEW,
    },
  },
  {
    id: 'agents-import-review-many',
    title: 'Agents — the review card bringing twelve agents',
    looksRightWhen:
      'One card, “Bring in 12 agents from Grok”. Above the rows a muted line “All 12 ticked” with a quiet “Untick all”. Each row shows only the first three lines of its instructions, then “Show all 5 lines”. Inbox, briefed in one long paragraph, shows its opening few lines cut at a word with “…” and a plain “Show all”, not the whole paragraph in a scrolling box.',
    command: 'agents.open',
    requires: '.agent-import-review__tally',
    commands: {
      agents_overview: overview([{ ...TEAM[0], pendingApprovals: 1 }]),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? [MANY_REVIEW_CARD()] : messagesFor(args),
      agents_import_talk: gateWith({ state: 'review' }),
      agents_import_review_current: MANY_REVIEW,
    },
  },
  {
    id: 'agents-handoff-card',
    title: 'Agents — an assistant’s handover over ask_chief: one card, not a reply per packet',
    looksRightWhen:
      'In the Chief’s chat, one card with a download icon: “Grok Bot sent what it knows”, the line “15 parts from Grok Bot, your other assistant. Nothing is saved until you say so…”, a Review link that opens the parts (“— Part 1 —” …). No ⋯ menu. Right-aligned: Ignore, then a neutral “Save to memory”. No Chief bubble per packet above it.',
    command: 'agents.open',
    requires: '.agent-approval',
    commands: {
      agents_overview: overview([{ ...TEAM[0], pendingApprovals: 1 }]),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? [HANDOFF_CARD()] : messagesFor(args),
    },
  },
  {
    id: 'agents-import-review-replace',
    title: 'Agents — the review card, replacing your Finance',
    looksRightWhen:
      'As agents-import-review with Finance opened: a segmented pair “Add as Finance (from Grok)” | “Replace your Finance”, Replace chosen. An amber list says every consequence: its instructions become these and its memory is kept; its role becomes “Tracks spending and chases invoices” (now “Keeps the books”); it starts a fresh conversation; its 2 routines are paused; it’s no longer bound to acme-site; its 3 “Always allow” rules are removed; its saved logins are removed: STRIPE_KEY, GITHUB_TOKEN. Under it an unticked “Keep its saved logins”. A recessed monospace diff: “− Keep the books in the shared sheet.” in red, “+ Track every expense in the books sheet.” in green, the unchanged lines plain. Then What it remembers, “Routines · arrive paused” and “Logins it needs · you connect them on sign-in cards, never a password” (stripe_key, bank_login). The name chip now reads “Replaces your Finance” in amber.',
    command: 'agents.open',
    requires: '.agent-import-review__diff',
    steps: [
      {
        click:
          '[data-testid="agent-import-review"] .agents-import-agent:first-child .agents-import-agent__row',
      },
      { click: '.agent-import-review__clash .segmented-control button:last-child' },
    ],
    commands: {
      agents_overview: overview([
        { ...TEAM[0], pendingApprovals: 1 },
        TEAM.find((a) => a.id === 'finance') ?? TEAM[1],
      ]),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? [...REVIEW_CHAT, REVIEW_CARD()] : messagesFor(args),
      agents_import_talk: gateWith({ state: 'review' }),
      agents_import_review_current: REVIEW,
    },
  },
  {
    id: 'agents-import-review-done',
    title: 'Agents — the review card, imported',
    looksRightWhen:
      'The same card, answered: no checkboxes ticked, no buttons, and at its foot a check mark with “Imported Finance (from Grok), Travel”, each name a link that opens that agent’s chat, then · Set up logins. Under it a quiet note: imported from Grok, Finance (from Grok) and Travel, they start when you message them, routines paused. No bar above the composer; the sidebar lists Finance (from Grok) and Travel.',
    command: 'agents.open',
    requires: '.agent-import-review__outcome',
    commands: {
      agents_overview: overview([
        TEAM[0],
        TEAM.find((a) => a.id === 'finance') ?? TEAM[1],
        agent('finance-grok', 'Finance (from Grok)', {
          shape: 2,
          color: 'orange',
          minutesAgo: 0,
          role: 'Tracks spending and chases invoices',
          preview: 'Imported from Grok. It starts when you message it; its routines are paused.',
          sessionId: null,
        }),
        agent('travel', 'Travel', {
          shape: 3,
          color: 'blue',
          minutesAgo: 0,
          role: 'Trips and bookings',
          preview: 'Imported from Grok. It starts when you message it; its routines are paused.',
          sessionId: null,
        }),
      ]),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief'
          ? [
              ...REVIEW_CHAT,
              REVIEW_CARD('allowed', 'Imported Finance (from Grok), Travel'),
              msg(
                'note',
                'Imported from Grok: Finance (from Grok), Travel. They start when you message them; routines are paused.',
                0
              ),
            ]
          : messagesFor(args),
      agents_import_talk: gateWith({
        state: 'imported',
        imported: ['Finance (from Grok)', 'Travel'],
      }),
    },
  },
  {
    id: 'agents-import-choice',
    title: 'Agents — an install that never decided about importing',
    looksRightWhen:
      'At the top of the Chief’s chat, one calm card: a download icon, “Already have agents in another assistant?”, one muted line (Grok, ChatGPT, Claude…; nothing is created until you say so), then “No thanks, start fresh” and a neutral “Bring my agents” on the right. The sidebar has New agent and no Import agents row.',
    openSelector: AGENTS_TAB,
    requires: '[data-testid="agent-import-choice"]',
    commands: {
      agents_overview: {
        ...overview([TEAM[0], TEAM.find((a) => a.id === 'finance') ?? TEAM[1]]),
        importChoice: 'undecided',
      },
      // A short chat, as on an install that never decided: with the team's
      // long one the chat opens at its newest line and scrolls the card away.
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? LONG_USER_CHAT.slice(0, 2) : messagesFor(args),
    },
  },
  {
    id: 'agents-streaming',
    title: 'Agents — a reply being written lands whole',
    looksRightWhen:
      'The first reply is complete (one bubble, all its text). The second reply is still being written and is NOT on screen: no half-written bubble, no growing text, no dot at its end. The working line under the first reply says what it is doing; the header still says Working and the composer offers Stop. With ?freeze=off the second reply appears all at once when it is done, the working line going as it lands.',
    command: 'agents.open',
    requires: '.agent-working__line',
    mockEvents: true,
    commands: {
      agents_overview: overview(
        TEAM.map((a) => (a.id === 'chief' ? { ...a, status: status('working') } : a))
      ),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? streamMessages() : messagesFor(args),
    },
  },
  ...[
    { id: 'agents-working-streaming', width: 1440, height: 900 },
    { id: 'agents-working-streaming-390', width: 390, height: 844 },
  ].map(
    ({ id, width, height }): Scenario => ({
      id,
      title: `Agents — working: its reply is being written${width < 600 ? ' (390px)' : ''}`,
      looksRightWhen:
        'The second reply is being written and is not drawn: after the first reply, ONE working row (the agent’s key and what it is doing) stays until the reply lands whole. The row sits 10px under the bubble.',
      command: 'agents.open',
      requires: '.agent-working__line',
      mockEvents: true,
      viewport: { width, height },
      commands: {
        agents_overview: overview(
          TEAM.map((a) => (a.id === 'chief' ? { ...a, status: status('working') } : a))
        ),
        agents_messages: (args: Record<string, unknown>) =>
          args.agentId === 'chief' ? streamMessages() : messagesFor(args),
      },
    })
  ),
  {
    id: 'agents-queue-hint',
    title: 'Agents — typing while it works: the queue hint',
    looksRightWhen:
      'The Chief is working and a message is typed. Under the composer, on a row of its own with clear space above and below, the hint reads “↵ queue · ⌘↵ send now” at a readable size, each key a small bordered cap. Nothing under the composer touches it.',
    command: 'agents.open',
    requires: '.agent-composer__queue-hint',
    mockEvents: true,
    steps: [{ fill: '.agent-composer__input', value: 'Also check the footer links' }],
    clipSelector: '.agent-chat__footer',
    commands: {
      agents_overview: overview(
        TEAM.map((a) => (a.id === 'chief' ? { ...a, status: status('working') } : a))
      ),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? streamMessages() : messagesFor(args),
    },
  },
  {
    id: 'agents-team-overview',
    title: 'Agents — What’s in flight (⌘K)',
    looksRightWhen:
      'Opened from ⌘K; the agent list has no Team row and no row is selected. The header reads “What’s in flight”. The main column shows four sections in a fixed order, one line per agent (“Name · what · when”): Needs you (Lead Gen, open with its Gmail card answerable in place, a chevron and Open chat), Working (Acme Site · “Editing PricingTable.tsx”, with the loader), Scheduled next (Finance’s two active check-ins, soonest first, the paused one absent), Done recently (newest first, “2m ago” times). Rows share the sidebar’s badge and type.',
    command: 'agents.team',
    requires: '.agents-team .agent-approval',
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-mention',
    title: 'Agents — @ in the composer offers the team',
    looksRightWhen:
      'Typing “@fi” opens the app’s menu surface upward from the composer’s left edge: Finance first (its name starts with “fi”), each row a mini badge, the name, and the role muted. The first row is highlighted; the field keeps focus. Earlier in the chat, “@Acme Site” in your bubble is tinted green.',
    openSelector: AGENTS_TAB,
    requires: '.agent-mention-menu',
    steps: [{ fill: '.agent-composer__input', value: 'Can you ask @fi' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-dictating',
    title: 'Agents — dictating into the composer',
    looksRightWhen:
      'One row, no words while you talk: the paperclip, then ● 0:00 where the text was, your voice as a wave of thin bars filling the row (newest at the right), Cancel, then the lit mic and Send. No second line under it; the composer stays one row tall with its border tinted. Nothing reads as an error.',
    // Steps run before a palette command, so walk in through the sidebar.
    openSelector: AGENTS_TAB,
    requires: '.agent-composer[data-dictation="listening"]',
    steps: [{ click: '.agent-composer__mic' }],
    mockEvents: true,
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      start_dictation: startListening,
      cancel_dictation: null,
      stop_dictation: null,
    },
  },
  {
    id: 'agents-dictating-long',
    title: 'Agents — a long dictation after typed text',
    looksRightWhen:
      'Neither the typed “Quick one:” nor the spoken sentences show while listening: one row, ● time, the wave, Cancel. The typed words come back with the tidied ones.',
    openSelector: AGENTS_TAB,
    requires: '.agent-composer[data-dictation="listening"]',
    clipSelector: '.agent-chat__footer',
    steps: [
      { fill: '.agent-composer__input', value: 'Quick one:' },
      { click: '.agent-composer__mic' },
    ],
    mockEvents: true,
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      start_dictation: startListeningLong,
      cancel_dictation: null,
      stop_dictation: null,
    },
  },
  {
    id: 'agents-dictation-tidying',
    title: 'Agents — dictation being written out again',
    looksRightWhen:
      'The field is empty (no live words); the row under it says ● Tidying…, the wave held and dimmed, then Cancel. The mic and Send are off until it is done. Nothing reads as an error.',
    openSelector: AGENTS_TAB,
    requires: '.agent-composer[data-dictation="tidying"]',
    clipSelector: '.agent-chat__footer',
    steps: [{ click: '.agent-composer__mic' }],
    mockEvents: true,
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      start_dictation: startThenTidying,
      cancel_dictation: null,
      stop_dictation: null,
    },
  },
  {
    id: 'agents-dictation-held',
    title: 'Agents — sent while dictation is still tidying',
    looksRightWhen:
      'Enter while dictating: the message is already in the chat as your bubble, dimmed, holding a small wave of bars (no words yet), with “Tidying…” under it. The composer under it is empty and ordinary (no Tidying row), ready for the next message.',
    openSelector: AGENTS_TAB,
    requires: '.agent-chat__row--user[data-sending]',
    steps: [
      { click: '.agent-composer__mic' },
      { focus: '.agent-composer__input' },
      { key: 'Enter' },
    ],
    mockEvents: true,
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      start_dictation: startListening,
      stop_dictation: stopThenTidying,
      cancel_dictation: null,
    },
  },
  {
    id: 'agents-dictation-again',
    title: 'Agents — dictating again while the last message is still tidying (#77)',
    looksRightWhen:
      'Your first message is in the chat, dimmed, with its small wave and “Tidying…” under it. The composer under it is listening again: the field read-only, the live row with a moving wave, its time and Cancel, the mic pressed. Nothing reads as an error.',
    openSelector: AGENTS_TAB,
    requires:
      'body:has(.agent-chat__row--user[data-sending]) .agent-composer[data-dictation="listening"]',
    steps: [
      { click: '.agent-composer__mic' },
      { wait: 200 },
      { focus: '.agent-composer__input' },
      { key: 'Enter' },
      { wait: 300 },
      { click: '.agent-composer__mic' },
      { wait: 300 },
    ],
    mockEvents: true,
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      start_dictation: startAgain,
      stop_dictation: stopAgain,
      cancel_dictation: null,
    },
  },
  {
    id: 'agents-dictation-tidied',
    title: 'Agents — dictation written out',
    looksRightWhen:
      'The composer holds “Tell the Lobeva Site agent the pictures are fixed.” (the name corrected), editable, Send on. No row under it.',
    openSelector: AGENTS_TAB,
    requires:
      '.agent-composer[data-dictation="idle"] .agent-composer__input:not(:placeholder-shown)',
    clipSelector: '.agent-chat__footer',
    steps: [{ click: '.agent-composer__mic' }],
    mockEvents: true,
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      start_dictation: startThenTidied,
      cancel_dictation: null,
      stop_dictation: null,
    },
  },
  {
    id: 'agents-dictation-silent',
    title: 'Agents — dictating, but the mic hears nothing',
    looksRightWhen:
      'After eight seconds of nothing, the row under the field says “Can’t hear you · check the mic (MacBook Pro Microphone)” in the warning colour, its dot steady; the wave beside it is flat and dim. Cancel stays.',
    openSelector: AGENTS_TAB,
    requires: '.agent-composer__listening-clock[data-hearing="silent"]',
    clipSelector: '.agent-chat__footer',
    steps: [{ click: '.agent-composer__mic' }, { wait: 8_600 }],
    mockEvents: true,
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      start_dictation: startSilent,
      cancel_dictation: null,
      stop_dictation: null,
    },
  },
  {
    id: 'agents-dictation-unwritten',
    title: 'Agents — heard, but it could not be written out',
    looksRightWhen:
      'The field is as it was; the row under it says “Couldn’t write that out · Try again” in the warning colour, Try again a text button.',
    openSelector: AGENTS_TAB,
    requires: '.agent-composer__listening[data-failed]',
    clipSelector: '.agent-chat__footer',
    steps: [{ click: '.agent-composer__mic' }],
    mockEvents: true,
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      start_dictation: startThenUnwritten,
      cancel_dictation: null,
      stop_dictation: null,
      retry_dictation: null,
    },
  },
  {
    id: 'agents-dictation-blocked',
    title: 'Agents — dictation without microphone access',
    looksRightWhen:
      'One quiet line above the composer says the app (by its brand name) needs microphone access, with a link to open System Settings. The composer still works for typing.',
    // Steps run before a palette command, so walk in through the sidebar.
    openSelector: AGENTS_TAB,
    requires: '[data-bar="dictation"] .agent-bar',
    clipSelector: '.agent-chat__footer',
    steps: [{ click: '.agent-composer__mic' }],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      start_dictation: { status: 'blocked', reason: 'microphone' },
    },
  },
  {
    id: 'agents-always-allow',
    title: 'Agents — Always allow on an approval, and a call it allowed itself',
    looksRightWhen:
      'Acme Site’s chat: a quiet centred “npm run lint · always allowed” line, then a “Run a command” card for npm test -- --run pricing. Deny and Allow sit on the right; on the left, apart and muted, “Always allow npm test” with npm test in mono. Its tooltip says any command starting with npm test runs without asking and that chained commands still ask.',
    requires: '.agent-approval__always',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="acme"]' }],
    commands: {
      agents_overview: acmeWith({ status: status('waiting', 'Waiting for your OK') }),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? ALWAYS_CHAT : messagesFor(args),
      agents_answer_approval: null,
    },
  },
  {
    id: 'agents-always-allowed',
    title: 'Agents — two cards answered by one Always allow',
    looksRightWhen:
      'Acme Site’s chat: two “Run a command” cards (npm test -- --run pricing, then npm test -- --run checkout), both resolved, each reading “Always allowed · npm test” with npm test in mono, where the buttons were.',
    requires: '.agent-approval .agent-card__outcome',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[data-agent-id="acme"]' }],
    commands: {
      agents_overview: acmeWith({ status: status('working', 'Running npm test') }),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? ALWAYS_ALLOWED_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-permissions',
    title: 'Agents — what an agent may do without asking',
    looksRightWhen:
      'Editing Acme Site, on its Beyond its level page: an “Always allowed” group listing “Commands starting with npm test”, “Commands starting with npm run lint”, “Web pages on vercel.com” and “Send an email · Gmail”, hairline-separated, each with a quiet Revoke on the right.',
    openSelector: AGENTS_TAB,
    requires: '[aria-labelledby="settings-group-agent-permissions"] button',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__menu [aria-label^="Menu for"]' },
      { click: '[role="menuitem"]', text: 'Instructions and memory' },
      { click: '.agent-sheet__nav-row', text: 'Beyond its level' },
    ],
    commands: {
      agents_overview: acmeWith({
        permissions: [
          ['command_prefix', 'npm test'],
          ['command_prefix', 'npm run lint'],
          ['domain', 'vercel.com'],
          ['tool', 'mcp__gmail__send_email', 'Send an email · Gmail'],
        ].map(([kind, value, label], i) => ({
          id: `rule-${i}`,
          kind,
          value,
          label: label ?? value,
          createdAt: now - i * MIN,
        })),
      }),
      agents_messages: messagesFor,
      agents_instructions: 'Owns the Acme marketing site.',
      agents_usage: { week: totals(6, 120_000, 1.2, 9), allTime: totals(40, 900_000, 9.4, 70) },
      agents_revoke_permission: null,
    },
  },
  {
    id: 'agents-queued',
    title: 'Agents — a message queued while the agent works',
    looksRightWhen:
      'Acme Site is Working. Earlier: a reply cut off with “Stopped”, a quiet centred “Interrupted to read your new message”, then the message that interrupted it and the reply. Then the working dots with “Editing PricingTable.tsx”, and only under them your newest message, slightly dimmed, with “Next · Send now” under it. The composer holds a second message on its one row, and just under the box, starting where its text starts, a faint “↵ queue · ⌘↵ send now”; nothing above the text inside the box.',
    openSelector: AGENTS_TAB,
    requires: '.agent-chat__queued',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { fill: '.agent-composer__input', value: 'And the 404 page.' },
    ],
    commands: {
      agents_overview: acmeWith({ status: status('working', 'Editing PricingTable.tsx') }),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? QUEUED_CHAT : messagesFor(args),
      agents_interrupt: true,
    },
  },
  ...[
    { id: 'agents-chat', title: 'desk, 1440 wide', viewport: { width: 1440, height: 900 } },
    { id: 'agents-chat-narrow', title: '390 wide', viewport: { width: 390, height: 844 } },
  ].map(
    ({ id, title, viewport }): Scenario => ({
      id,
      title: `Agents — the chat’s bubbles, ${title}`,
      looksRightWhen:
        'Grok Bot’s bubbles: yours are strong and inverted (near-white with dark ink on dark, near-black with white ink on light), the agent’s a quiet 7% tint of the reading text; both an 18px corner with a 6px one toward the speaker (yours bottom-right, the agent’s bottom-left); the agent’s hugs its words up to 78% of the column. Neutral, never an agent colour.',
      openSelector: AGENTS_TAB,
      requires: '.agent-bubble--agent',
      // Narrow, the list is behind the switcher: the Chief's chat opens by itself.
      steps: viewport.width < 600 ? [] : [{ click: '[data-agent-id="acme"]' }],
      viewport,
      commands: {
        agents_overview: acmeWith({ status: status('working', 'Editing PricingTable.tsx') }),
        agents_messages: (args: Record<string, unknown>) =>
          args.agentId === 'acme' || (viewport.width < 600 && args.agentId === 'chief')
            ? QUEUED_CHAT
            : messagesFor(args),
      },
    })
  ),
  {
    id: 'agents-message-handed',
    title: 'Agents — messages you send while it works go into its turn',
    looksRightWhen:
      'Acme Site is Working. Your “Do the tablet layout first…” sits in the conversation with a quiet “Read” under it, and its reply follows. Then the working dots with “Editing PricingTable.tsx”, and under them your newest message with “Next” (no Send now link: it will be read without stopping).',
    openSelector: AGENTS_TAB,
    requires: '.agent-chat__queued',
    steps: [{ click: '[data-agent-id="acme"]' }],
    commands: {
      agents_overview: acmeWith({ status: steeredStatus }),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? STEERED_CHAT : messagesFor(args),
      agents_interrupt: true,
    },
  },
  {
    id: 'agents-composer-idle-empty',
    title: 'Agents — the empty composer',
    looksRightWhen:
      'The Chief is idle, nothing typed. One row: the paperclip, “Message Chief of Staff”, the mic and the send arrow. Send is the neutral ink (near-black in light, near-white in dark), never the agent’s colour, at 30% because there is nothing to send. No model chip in the box, so the placeholder never wraps at 390px wide.',
    command: 'agents.open',
    requires: '.agent-composer__input',
    mockEvents: true,
    clipSelector: '.agent-chat__footer',
    commands: {
      agents_overview: overview(TEAM),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-composer-typed',
    title: 'Agents — the composer with words typed',
    looksRightWhen:
      'The Chief is idle and “And the 404 page.” is typed. The mic is gone; the send arrow is lit in the neutral ink, never the agent’s colour.',
    command: 'agents.open',
    requires: '.agent-composer__input',
    mockEvents: true,
    steps: [{ fill: '.agent-composer__input', value: 'And the 404 page.' }],
    clipSelector: '.agent-chat__footer',
    commands: {
      agents_overview: overview(TEAM),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-composer-working-empty',
    title: 'Agents — the composer while it works',
    looksRightWhen:
      'The Chief is working and nothing is typed. The mic and a Stop square sit where Send would be (no Send arrow). Clicking Stop stops the turn.',
    command: 'agents.open',
    requires: '.agent-composer__stop',
    mockEvents: true,
    clipSelector: '.agent-chat__footer',
    commands: {
      agents_overview: overview(
        TEAM.map((a) => (a.id === 'chief' ? { ...a, status: status('working') } : a))
      ),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? streamMessages() : messagesFor(args),
    },
  },
  {
    id: 'agents-composer-idle-typed',
    title: 'Agents — typing while the agent is idle',
    looksRightWhen:
      'Acme Site is idle. The composer holds “And the 404 page.” on its one row with the send arrow lit (neutral ink) and no mic; no caption under or above the box, since ↵ simply sends.',
    openSelector: AGENTS_TAB,
    requires: '.agent-composer__input',
    clipSelector: '.agent-chat__footer',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { fill: '.agent-composer__input', value: 'And the 404 page.' },
    ],
    commands: {
      agents_overview: acmeWith({ status: status('idle') }),
      agents_messages: messagesFor,
    },
  },
  // Julian's composer "C" (18 Nov): one row empty or short; wrapped, the words
  // on top and the tools under them.
  ...(
    [
      [
        'empty',
        '',
        'one 44px row: + on the left, “Message Acme Site”, mic and a muted Send on the right; no model chip',
      ],
      [
        'short',
        'Looks good, ship it',
        'one row: +, “Looks good, ship it”, then Send lit in your bubble’s colour, no mic; no model chip',
      ],
      [
        'wrapped',
        'Can you check the nav again on the phone width, it still does not stick to the top when you scroll down and the logo looks squished',
        'the words on two lines across the box’s whole width; under them + on the left, Send on the right',
      ],
    ] as const
  ).map(([state, text, look]) => ({
    id: `agents-composer-c-${state}`,
    title: `Agents — the message box, ${state}`,
    looksRightWhen: `Acme Site is idle. The message box: ${look}. The + is a bare icon (no circle); Send has no 3D lip.`,
    openSelector: AGENTS_TAB,
    requires: '.agent-composer__input',
    clipSelector: '.agent-chat__footer',
    steps: [
      { click: '[data-agent-id="acme"]' },
      ...(text ? [{ fill: '.agent-composer__input', value: text }] : []),
    ],
    commands: {
      agents_overview: acmeWith({ status: status('idle') }),
      agents_messages: messagesFor,
    },
  })),
  // The same box for a dark agent colour (red), Send in its bubble colour.
  ...(['empty', 'short'] as const).map((state) => ({
    id: `agents-composer-c-${state}-red`,
    title: `Agents — the message box, ${state}, a red agent`,
    looksRightWhen:
      'Acme Site in red. Send wears the red of your bubble with its ink, on the New agent button’s chrome (1px border, soft shadow); empty, the same button at the disabled opacity.',
    openSelector: AGENTS_TAB,
    requires: '.agent-composer__input',
    clipSelector: '.agent-chat__footer',
    steps: [
      { click: '[data-agent-id="acme"]' },
      ...(state === 'short'
        ? [{ fill: '.agent-composer__input', value: 'Looks good, ship it' }]
        : []),
    ],
    commands: {
      agents_overview: acmeWith({ status: status('idle'), color: 'red', colorway: 'brick' }),
      agents_messages: messagesFor,
    },
  })),
  {
    id: 'agents-fresh-suggested',
    title: 'Agents — a nearly full conversation suggests starting fresh',
    looksRightWhen:
      'Acme Site is idle. Under its last reply, one quiet centred line: “This conversation is getting long — Acme Site may lose track of early details. Start a new conversation (memory is kept)”, the last part an underlined, brighter link. Nothing else changed in the chat.',
    openSelector: AGENTS_TAB,
    requires: '.agent-fresh-hint',
    steps: [{ click: '[data-agent-id="acme"]' }],
    commands: {
      agents_overview: acmeWith(ACME_FULL),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-fresh-menu',
    title: 'Agents — New conversation in the agent’s … menu',
    looksRightWhen:
      'The header’s … menu is open. After “Edit agent…” comes “New conversation (this one 87% full)” with a plus icon, then the divider, Hide from sidebar and Delete…',
    openSelector: AGENTS_TAB,
    requires: '.ss-dropdown__item',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__menu [aria-label^="Menu for"]' },
    ],
    commands: {
      agents_overview: acmeWith(ACME_FULL),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-conversations',
    title: 'Agents — several conversations with one agent, the switcher open',
    looksRightWhen:
      'Acme Site’s chat with the quiet header’s ⌄ panel open (344px, under the name button, left edges aligned): who it is (key, name, description, “Runs on Claude Code”), Now, then Conversations: the launch email ticked on the selected fill, up to three more with their time, and “+ New conversation”; Edit agent · Instructions and memory at the foot.',
    openSelector: AGENTS_TAB,
    requires: '.agent-header-panel',
    steps: [{ click: '[data-agent-id="acme"]' }, { click: '.agent-chat__name-button' }],
    commands: CONVERSATIONS,
  },
  {
    id: 'agents-header-model-submenu',
    title: 'Agents — the header panel’s Model submenu',
    looksRightWhen:
      'Acme Site’s header panel is open on its Model submenu: a back arrow with the agent’s name at the top, then the model, effort and routine model rows, wholly inside the panel and the window.',
    openSelector: AGENTS_TAB,
    requires: '.agent-header-panel__model',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__name-button' },
      { click: '[aria-label="Model"] [role="menuitem"]' },
    ],
    commands: CONVERSATIONS,
  },
  {
    id: 'agents-conversations-compact',
    title: 'Agents — a narrow window: the quiet name row, conversations from ⋯',
    looksRightWhen:
      'A 700px window with no sidebar. The header is the mode toggle, then the agent switcher as the quiet name row (Acme Site’s 24px key, its name — never its description — and its dot), then ⋯; no separate conversation button. ⋯ → Conversations has opened the conversation list (search, New conversation, Recent, Rename) inside the window.',
    viewport: { width: 700, height: 800 },
    openSelector: AGENTS_TAB,
    requires: '.agent-conversations__menu',
    steps: [
      { click: '.agent-chat__switcher .agent-chat__title' },
      { click: '[role="menuitem"]', text: 'Acme Site' },
      { click: '.agent-chat__more' },
      { click: '[role="menuitem"]', text: 'Conversations' },
    ],
    commands: CONVERSATIONS,
  },
  {
    id: 'agents-conversations-narrow',
    title: 'Agents — the conversation switcher open in a narrow window',
    looksRightWhen:
      'A 900px window. The conversation menu is open under its button and wholly inside the window: about 320px wide, its right edge in line with the button’s (or held 8px in from the window’s edge), the search field and every row whole, nothing clipped at the right.',
    viewport: { width: 900, height: 800 },
    openSelector: AGENTS_TAB,
    requires: '.agent-header-panel',
    steps: [{ click: '[data-agent-id="acme"]' }, { click: '.agent-chat__name-button' }],
    commands: CONVERSATIONS,
  },
  {
    id: 'agents-conversations-one-open',
    title: 'Agents — one conversation, its menu open near the window’s right edge',
    looksRightWhen:
      'A 900px window. The header’s button is only the speech-bubble icon and chevron, beside Usage. Its menu is open and wholly inside the window, its right edge in line with the button’s: the search field, New conversation, “Recent”, then one row “I kind of like B with a hint of A” (sentence case, not the raw first message) on the selected fill in ordinary text colour with a check, then Rename this conversation….',
    viewport: { width: 900, height: 800 },
    openSelector: AGENTS_TAB,
    requires: '.agent-header-panel',
    steps: [{ click: '[data-agent-id="acme"]' }, { click: '.agent-chat__name-button' }],
    commands: {
      agents_overview: acmeWith(ACME_FULL),
      agents_messages: messagesFor,
      // As a Mac on an older build named it: the raw first line, clipped.
      agents_conversations: (args: Record<string, unknown>) => {
        const list = onlyFirst(args);
        list.items[0] = {
          ...list.items[0],
          title: 'I Kind of like B with a hint of A. L…',
          lastActivityAt: now - 4 * 60_000,
        };
        return list;
      },
    },
  },
  {
    id: 'agents-conversations-header',
    title: 'Agents — the conversation on screen, named in the header',
    looksRightWhen:
      'Acme Site’s chat, its header: the badge and name, then a quiet “Plan the November launch email” button whose speech-bubble icon wears a small amber badge (another conversation waits on you; nothing after the title), then the usual schedule and model controls on the right. The chat holds only the launch email conversation: your ask and its outline reply. Nothing from the invoices or the first conversation.',
    openSelector: AGENTS_TAB,
    requires: '.agent-chat__name-button',
    steps: [{ click: '[data-agent-id="acme"]' }],
    commands: CONVERSATIONS,
  },
  crowdedHeader('agents-header-crowded'),
  crowdedHeader('agents-header-crowded-900', 900),
  crowdedHeader('agents-header-crowded-700', 700),
  chatColumn('agents-column-1280', 1280),
  chatColumn('agents-column-1600', 1600),
  chatColumn('agents-column-900', 900),
  chatColumn('agents-column-collapsed', 1280, { collapsed: true }),
  chatColumn('agents-column-collapsed-900', 900, { collapsed: true }),
  chatColumn('agents-column-bars', 1280, { bars: true }),
  {
    id: 'agents-column-usage',
    title: 'Agents — the Usage view: its header title over its column',
    looksRightWhen:
      'The “Usage” title starts exactly above the panel’s left edge; the panel keeps the conversation’s width.',
    viewport: { width: 1280, height: 800 },
    command: 'agents.usage',
    requires: '.agents-usage-view .usage-panel',
    sameColumn: [
      '.agents-usage-view .agent-chat__header@content',
      '.agents-usage-view__column@content',
    ],
    commands: { agents_overview: overview(), agents_messages: messagesFor },
  },
  {
    id: 'agents-column-team',
    title: 'Agents — What’s in flight: its header title over its column',
    looksRightWhen:
      'The key and “What’s in flight” start exactly above the board’s left edge; the column keeps the conversation’s width.',
    viewport: { width: 1280, height: 800 },
    command: 'agents.team',
    requires: '.agents-team__column',
    sameColumn: ['.agents-team .agent-chat__header@content', '.agents-team__column@content'],
    commands: { agents_overview: overview(), agents_messages: messagesFor },
  },
  {
    id: 'agents-conversations-search',
    title: 'Agents — searching an agent’s conversations',
    looksRightWhen:
      'The conversation menu is open with “invoice” typed in its search field. One row is left: “Chase the two overdue invoices” with a “Needs your OK” status pill. New conversation and Rename stay.',
    // The search and rename live in the compact (narrow) switcher; the wide
    // header's ⌄ panel lists the latest few (spec-header-dropdown.md).
    viewport: { width: 700, height: 800 },
    openSelector: AGENTS_TAB,
    requires: '.agent-conversations__menu',
    steps: [
      { click: '.agent-chat__switcher .agent-chat__title' },
      { click: '[role="menuitem"]', text: 'Acme Site' },
      { click: '.agent-chat__more' },
      { click: '[role="menuitem"]', text: 'Conversations' },
      { fill: '.ss-dropdown__search-input', value: 'invoice' },
    ],
    commands: CONVERSATIONS,
  },
  {
    id: 'agents-conversations-rename',
    title: 'Agents — renaming a conversation',
    looksRightWhen:
      'A small dialog “Rename conversation”: clear space under its header rule, then a text field holding “Plan the November launch email” (selected), under it “Leave it empty to name it by its first message again.”, then Cancel and Rename on the right.',
    // The search and rename live in the compact (narrow) switcher; the wide
    // header's ⌄ panel lists the latest few (spec-header-dropdown.md).
    viewport: { width: 700, height: 800 },
    openSelector: AGENTS_TAB,
    requires: '.agent-conversations__rename-form',
    steps: [
      { click: '.agent-chat__switcher .agent-chat__title' },
      { click: '[role="menuitem"]', text: 'Acme Site' },
      { click: '.agent-chat__more' },
      { click: '[role="menuitem"]', text: 'Conversations' },
      { click: '[role="menuitem"]', text: 'Rename this conversation' },
    ],
    commands: CONVERSATIONS,
  },
  {
    id: 'agents-go-back-menu',
    title: 'Agents — Edit, Fork and Rewind on your own message',
    looksRightWhen:
      'Acme Site’s launch email conversation. Beside your message “Plan the November launch email…” its hover actions show (Copy, Remember, a … button, the time), and under the … a small menu: “Edit and resend” with a pencil, “Fork from here” with a branch, “Rewind to here” with an undo arrow. Neutral text, never accent; nothing disabled (Acme is idle).',
    openSelector: AGENTS_TAB,
    requires: '.agent-go-back__menu',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__row--user [aria-label="Go back to here"]' },
    ],
    commands: GO_BACK,
  },
  {
    id: 'agents-go-back-menu-edge',
    title: 'Agents — the … menu on a long message, beside the sidebar, while working',
    looksRightWhen:
      'A narrow window. Your long message fills the chat column, so its … sits at the chat’s left edge, next to the sidebar. Its menu opens wholly inside the chat area, never over or under the sidebar: “Edit and resend” and “Rewind to here” greyed, “Fork from here” available, and under them “Acme Site is working. Wait for it to finish, or Stop it.” Every word readable.',
    openSelector: AGENTS_TAB,
    requires: '.agent-go-back__menu',
    viewport: { width: 1000, height: 800 },
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__row--user [aria-label="Go back to here"]' },
    ],
    commands: GO_BACK_EDGE,
  },
  {
    id: 'agents-go-back-context',
    title: 'Agents — Edit, Fork and Rewind on a right-click of your message',
    looksRightWhen:
      'A right-click on your message “Plan the November launch email…” opens the app’s context menu at the pointer: Copy, Remember this, a divider, then “Edit and resend” (pencil), “Fork from here” (branch), “Rewind to here” (undo arrow). Neutral, never accent; nothing disabled (Acme is idle).',
    openSelector: AGENTS_TAB,
    requires: '.agent-go-back__context',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { rightClick: '.agent-chat__row--user .agent-bubble--user' },
    ],
    commands: GO_BACK,
  },
  {
    id: 'agents-go-back-picker',
    title: 'Agents — ⌘K “Go back to an earlier message…”',
    looksRightWhen:
      'A dialog “Go back to an earlier message”: your messages in this conversation that can be gone back to, newest first (“Keep three sections…” then “Plan the November launch email…”; the rewound one is not offered), each a quoted first line with how long ago, and on its right three quiet buttons, Edit, Fork and Rewind, with their glyphs. Nothing in accent; nothing disabled (Acme is idle).',
    openSelector: AGENTS_TAB,
    requires: '.agent-go-back__picker',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { key: 'mod+k' },
      { fill: '.command-palette-input', value: 'Go back to an earlier message' },
      { click: '.command-palette [role="option"]', text: 'Go back to an earlier message' },
    ],
    commands: REWOUND,
  },
  {
    id: 'agents-go-back-confirm',
    title: 'Agents — Rewind to here?, the confirm',
    looksRightWhen:
      'A small dialog “Rewind to here?”: “Acme Site carries on from just before “Plan the November launch email: who it…”. That message and what came after it stay in the chat, folded, not deleted. Files it changed and anything it sent since aren’t undone.” Then Cancel and a neutral “Rewind” (with an undo arrow) on the right; nothing in accent.',
    openSelector: AGENTS_TAB,
    requires: '.agent-go-back__confirm',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__row--user [aria-label="Go back to here"]' },
      { click: '[role="menuitem"]', text: 'Rewind to here' },
    ],
    commands: GO_BACK,
  },
  {
    id: 'agents-go-back-confirm-code',
    title: 'Agents — Rewind to here?, with the code option for a copy',
    looksRightWhen:
      'The “Rewind to here?” dialog for Acme Site, bound to acme-site. The body still says files aren’t undone and “Its copy of acme-site keeps its changes too: use Discard on its changes card to drop them.” Under it, an unticked checkbox “Also undo the code changes since then” and, muted beneath, “Its copy of acme-site goes back to how it was before this message (2 saved changes). What’s undone is kept in git, not deleted. Anything it sent isn’t undone.” Then Cancel and a neutral Rewind; nothing in accent.',
    openSelector: AGENTS_TAB,
    requires: '.agent-go-back__code',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__row--user [aria-label="Go back to here"]' },
      { click: '[role="menuitem"]', text: 'Rewind to here' },
    ],
    commands: GO_BACK_CODE,
  },
  {
    id: 'agents-go-back-confirm-code-picked',
    title: 'Agents — Rewind to here?, also undoing the code',
    looksRightWhen:
      'As the code option scenario, with “Also undo the code changes since then” ticked. The body now ends after “…folded, not deleted.”: it no longer says files aren’t undone or that the copy keeps its changes, since the line under the checkbox says what happens to the code. Cancel and a neutral Rewind.',
    openSelector: AGENTS_TAB,
    requires: '.agent-go-back__code input:checked',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__row--user [aria-label="Go back to here"]' },
      { click: '[role="menuitem"]', text: 'Rewind to here' },
      { click: '.agent-go-back__code' },
    ],
    commands: GO_BACK_CODE,
  },
  {
    id: 'agents-go-back-editing-code',
    title: 'Agents — editing a sent message, with the code option for a copy',
    looksRightWhen:
      'Over the composer, the “Editing your message…” bar, and under it an unticked checkbox “Also undo the code changes since then” with its muted line “Its copy of acme-site goes back to how it was before this message (2 saved changes)…”. The composer holds the message’s words.',
    openSelector: AGENTS_TAB,
    requires: '.agent-go-back__editing .agent-go-back__code',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__row--user [aria-label="Go back to here"]' },
      { click: '[role="menuitem"]', text: 'Edit and resend' },
    ],
    commands: GO_BACK_CODE,
  },
  {
    id: 'agents-go-back-editing',
    title: 'Agents — editing a sent message before resending it',
    looksRightWhen:
      'The launch email conversation. Over the composer, a quiet bar with a pencil: “Editing your message. Sending goes back to just before it. “Plan the November launch email: who it…”” and an × to stop editing. The composer holds the message’s words, ready to change and send. The chat above is unchanged.',
    openSelector: AGENTS_TAB,
    requires: '.agent-go-back__editing',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__row--user [aria-label="Go back to here"]' },
      { click: '[role="menuitem"]', text: 'Edit and resend' },
    ],
    commands: GO_BACK,
  },
  {
    id: 'agents-go-back-rewound',
    title: 'Agents — what a rewind passed over, folded',
    looksRightWhen:
      'The launch email conversation: your ask and the three-section outline, then one quiet centred line, a rewind glyph, “Rewound · 2 messages” and a chevron (the two-sections ask and its reply are not shown), then the note “Went back to before …”, then your pricing-table ask and its reply. Nothing deleted, nothing in accent.',
    openSelector: AGENTS_TAB,
    requires: '.agent-go-back__summary',
    steps: [{ click: '[data-agent-id="acme"]' }],
    commands: REWOUND,
  },
  {
    id: 'agents-go-back-rewound-open',
    title: 'Agents — a rewound fold, opened',
    looksRightWhen:
      'As the folded one, but opened it reads as past: one band with a grey rule down its left, from the “Rewound · 2 messages” line (now left-aligned, chevron down) to “End of what was rewound”. Between them the two lines it held, muted: “Make it two sections, drop the customer story.” and its reply. Then the “Went back to before …” note and the live conversation at full ink.',
    openSelector: AGENTS_TAB,
    requires: '.agent-go-back__summary[data-open]',
    steps: [{ click: '[data-agent-id="acme"]' }, { click: '.agent-go-back__summary button' }],
    commands: REWOUND,
  },
  {
    id: 'agents-go-back-fork',
    title: 'Agents — a fork of a conversation, opened',
    looksRightWhen:
      'Acme Site’s chat, the header’s conversation button reading “Fork of Plan the November launch email”. The chat holds the launch email’s history (your ask and the outline), then the quiet line “Forked from “Plan the November launch email” before …. That one is unchanged. Files it changed and anything it sent since aren’t undone.”',
    openSelector: AGENTS_TAB,
    requires: '.agent-chat__name-button',
    steps: [{ click: '[data-agent-id="acme"]' }],
    commands: FORK,
  },
  {
    id: 'agents-conversations-search-hit',
    title: 'Agents — a search hit in another conversation, opened',
    looksRightWhen:
      'Acme Site’s chat, now on its first conversation: the header’s conversation button reads “Set up the weekly metrics report” (no longer the launch email). The chat holds the pricing-cards conversation, scrolled so “Read both. The guidelines want 24px gutters on mobile…” sits mid-pane, ringed briefly. Nothing from the launch email conversation is in it.',
    openSelector: AGENTS_TAB,
    requires: '.agent-chat__name-button',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { fill: '.agents-top-search input', value: 'gutters' },
      { click: '.agents-search__hit:not(.agents-search__name-hit)' },
    ],
    commands: { ...CONVERSATIONS, agents_search: searchAcme },
  },
  {
    id: 'agents-conversations-routines',
    title: 'Agents — which conversation a routine runs in, and moving it',
    looksRightWhen:
      'Acme Site’s routines popover. The routine “Send me the weekly metrics report.” reads “Every Monday at 9:00 AM”, “Next: …”, then a quieter one-line “In “Set up the weekly metrics report””. Its … menu is open: Run now, Edit, a divider, the small heading “Run it in” over “Plan the November launch email”, “Chase the two overdue invoices” and “Draft the job post for a designer” (not the one it is in), a divider, then Delete….',
    openSelector: AGENTS_TAB,
    requires: '.agent-schedule__place',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__scheduled' },
      { click: '.agent-schedule__controls button[aria-label^="More for"]' },
    ],
    commands: {
      ...CONVERSATIONS,
      agents_overview: acmeWith({
        status: status('idle'),
        conversations: { loaded: 'c-launch' },
        checkIns: [WEEKLY_METRICS],
      }),
      agents_schedule_preview: schedulePreview,
      agents_usage: null,
      agents_conversation_routine: (args: Record<string, unknown>) => ({
        ...several('acme', now),
        routines: { 'ci-weekly': String(args.conversationId) },
      }),
    },
  },
  {
    id: 'agents-conversations-one',
    title: 'Agents — an agent with only its first conversation',
    looksRightWhen:
      'Acme Site’s chat with the quiet header: key, name and ⌄ as one button; with only its first conversation there is nothing more to tell apart. Clicking it lists that one conversation and New conversation.',
    openSelector: AGENTS_TAB,
    requires: '.agent-chat__name-button',
    steps: [{ click: '[data-agent-id="acme"]' }],
    commands: {
      agents_overview: acmeWith(ACME_FULL),
      agents_messages: messagesFor,
    },
  },
  {
    id: 'agents-fresh-divider',
    title: 'Agents — the chat after starting fresh',
    looksRightWhen:
      'Acme Site’s earlier conversation is all still there. Below it, a calm full-width divider: a hairline either side of “Started fresh · memory kept”. Under it the new conversation (the dark mode request and its reply). No “% full” nudge: the new conversation is small.',
    openSelector: AGENTS_TAB,
    requires: '.agent-fresh',
    steps: [{ click: '[data-agent-id="acme"]' }],
    commands: {
      agents_overview: acmeWith(ACME_FRESH),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? FRESH_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-inline-images',
    title: 'Agents — pictures in the middle of what you said',
    looksRightWhen:
      'Your last message to Acme Site reads in order: “Two more from the client. On mobile the pricing cards”, then the pricing screenshot inside the bubble on a line of its own, “still touch the edges, and the footer”, the footer screenshot, then the rest of the sentence. The brand guide PDF chip sits above the bubble; neither picture is repeated in a row above it.',
    openSelector: AGENTS_TAB,
    requires: '.agent-bubble__image',
    steps: [{ click: '[data-agent-id="acme"]' }],
    commands: {
      agents_overview: acmeWith(ACME_FRESH),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? INLINE_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-fresh-meter',
    title: 'Agents — how full the conversation is, in the editor',
    looksRightWhen:
      'Editing Acme Site, on its Usage tab: under the Usage card (This week, All time), a “This conversation” card with one row, Conversation · 11% full · 21k of 200k tokens. It is there only because the engine reported both numbers.',
    openSelector: AGENTS_TAB,
    requires: '[aria-labelledby="settings-group-agent-context"]',
    clipSelector: '.agent-sheet__groups',
    steps: [
      { click: '[data-agent-id="acme"]' },
      { click: '.agent-chat__menu [aria-label^="Menu for"]' },
      { click: '[role="menuitem"]', text: 'Instructions and memory' },
      { click: '.agent-sheet__tabs [data-tab-value="usage"]' },
    ],
    commands: {
      agents_overview: acmeWith(ACME_FRESH),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? FRESH_CHAT : messagesFor(args),
      agents_instructions: 'Own the Acme marketing site. Ask before anything ships.',
      agents_usage: { week: totals(6, 120_000, 1.2, 9), allTime: totals(40, 900_000, 9.4, 70) },
    },
  },
  {
    id: 'agents-no-engine',
    title: 'Agents — the Chief’s engine (Claude Code) isn’t installed',
    looksRightWhen:
      'Codex is here but Claude Code isn’t, and this Chief has a conversation on Claude Code. The composer’s slot says “Chief of Staff runs on Claude Code, which isn’t installed on this Mac yet.” with “Set up Claude Code”; the header band is undisturbed and there is no send button.',
    command: 'agents.open',
    requires: '.agent-composer--blocked',
    commands: {
      agents_overview: {
        ...overview([{ ...TEAM[0], preview: null }]),
        engineReady: false,
        engines: ENGINES.map((e) =>
          e.id === 'claude' ? { ...e, installed: false, signedIn: false } : e
        ),
      },
    },
  },
  {
    id: 'agents-claude-signed-out',
    title: 'Agents — Claude Code signed out',
    looksRightWhen:
      'Claude Code is installed but its sign-in lapsed: before anything is typed, the composer’s slot says “Chief of Staff runs on Claude Code, which is signed out on this Mac.” with a “Sign in” button. No send button.',
    command: 'agents.open',
    requires: '.agent-composer--blocked',
    commands: {
      agents_overview: {
        ...overview([{ ...TEAM[0], preview: null }]),
        engines: ENGINES.map((e) => (e.id === 'claude' ? { ...e, signedIn: false } : e)),
      },
    },
  },
  {
    id: 'agents-no-engine-at-all',
    title: 'Agents — set up on another agent CLI (no Claude Code or Codex)',
    looksRightWhen:
      'Someone set up on Opencode, Cursor or their own agent: Agents explains in one panel that agents run on Claude Code or Codex, with “Set up Claude Code” (primary) and “Set up Codex”, and a quiet link back to their projects. No chat, no composer.',
    command: 'agents.open',
    requires: '.agents-no-engine',
    commands: {
      agents_overview: {
        ...overview([{ ...TEAM[0], preview: null }]),
        engineReady: false,
        engines: ENGINES.map((e) => ({ ...e, installed: false, signedIn: false })),
      },
    },
  },

  // ---------------------------------------------------- the mode toggle
  {
    id: 'mode-toggle-home',
    startOn: 'projects',
    title: 'Mode toggle — on the dashboard, an agent waiting',
    looksRightWhen:
      'A text-only “Projects | Agents” segmented control directly above Search, 30px tall like it, with exactly Search’s left and right edges. Projects is selected. The Agents segment reads “Agents 1”: a small rounded amber-washed count in ordinary ink right after the label, centred on it, the pair centred in its half; Projects is centred in its own. No floating dot between the segments. No Agents row under Search and no + beside the toggle.',
    requires: '.mode-toggle .mode-toggle__count--waiting',
    commands: { agents_overview: overview() },
  },
  {
    id: 'mode-toggle-home-three',
    startOn: 'projects',
    title: 'Mode toggle — on the dashboard, three agents waiting',
    looksRightWhen:
      'As with one waiting, but the count reads 3, the same height and shape, the pill a touch wider only if the figure needs it. The control’s edges and the Projects label haven’t moved.',
    requires: '.mode-toggle .mode-toggle__count--waiting',
    commands: {
      agents_overview: overview(
        TEAM.map((a) =>
          a.id === 'finance' || a.id === 'hiring'
            ? { ...a, status: status('waiting', 'Waiting for your OK') }
            : a
        )
      ),
    },
  },
  {
    id: 'mode-toggle-home-unread',
    startOn: 'projects',
    title: 'Mode toggle — on the dashboard, nobody waiting, something unread',
    looksRightWhen:
      'The Agents segment carries a neutral grey count (no amber: nobody needs your OK), the number of agents with something new.',
    requires: '.mode-toggle .mode-toggle__count--unread',
    commands: {
      agents_overview: overview(
        TEAM.map((a) => (a.id === 'leadgen' ? { ...a, status: status('idle') } : a))
      ),
    },
  },
  {
    id: 'mode-toggle-tooltip',
    startOn: 'projects',
    title: 'Mode toggle — the Agents tooltip names who wants you',
    looksRightWhen: 'Hovering Agents shows “Lead Gen needs your OK · 1 unread (⌘⇧A)”.',
    requires: '.mode-toggle .mode-toggle__count',
    steps: [{ hover: AGENTS_TAB }],
    commands: { agents_overview: overview() },
  },
  {
    id: 'mode-toggle-workspace',
    title: 'Mode toggle — inside a project',
    looksRightWhen:
      'The toggle sits above Search in the project sidebar, Projects selected, the amber “1” count after the Agents label. The titlebar has no Agents button. The hairline under Search continues the preview toolbar’s bottom hairline in one straight line.',
    project: WORKSPACE_PROJECT,
    requires: '.workspace-body .mode-toggle .mode-toggle__count',
    storage: {
      elementTreeVisible: '0',
      [`shipstudio.layout.project:${WORKSPACE_PROJECT}`]: JSON.stringify({
        order: ['agent', 'preview'],
        floating: [],
        widths: {},
      }),
    },
    commands: {
      ...workspaceCommands,
      // A feature branch, so the "editing main" banner doesn't sit between
      // the header and the toolbar whose hairline the sidebar's must meet.
      get_current_branch: 'feat/pricing-page',
      get_hide_main_branch_warning: true,
      agents_overview: overview(),
    },
  },
  {
    id: 'mode-toggle-agents',
    title: 'Mode toggle — Agents mode, reached by the toggle',
    looksRightWhen:
      'Agents is selected and carries no badge (the list shows who wants you). Conversation search sits where Search was, at the same edges. The list ends in a “New agent” row like the project list’s “Open project”.',
    openSelector: AGENTS_TAB,
    requires: '.agents-list [data-agent-id="chief"]',
    commands: { agents_overview: overview(), agents_messages: messagesFor },
  },
  {
    id: 'mode-toggle-collapsed',
    startOn: 'projects',
    title: 'Mode toggle — collapsed sidebar',
    looksRightWhen:
      'In the rail the toggle is two stacked icons (folder, agents) in one 30px-wide segmented column, Projects selected, a small amber “1” count straddling the agents icon’s top-right corner. Search sits under it as an icon.',
    requires: '.workspace-sidebar.is-hidden .mode-toggle--stacked .mode-toggle__count',
    steps: [{ click: '.workspace-sidebar-toggle' }],
    commands: { agents_overview: overview() },
  },
  {
    id: 'mode-toggle-agents-collapsed',
    title: 'Mode toggle — collapsed sidebar in Agents mode',
    looksRightWhen:
      'The stacked icon toggle has Agents selected and no badge; the agent badges follow below.',
    openSelector: AGENTS_TAB,
    requires:
      '.workspace-sidebar.is-hidden .mode-toggle--stacked [data-tab-value="agents"].is-active',
    steps: [{ click: '.workspace-sidebar-toggle' }],
    commands: { agents_overview: overview(), agents_messages: messagesFor },
  },
  {
    id: 'mode-toggle-compact-home',
    startOn: 'projects',
    title: 'Mode toggle — compact window, dashboard',
    looksRightWhen:
      'No sidebar below 750px, so the toggle is a folder | agents icon pair at the top-left, clear of the traffic lights, 24px tall like the compact top bar’s controls. Projects is selected; the amber badge straddles the agents segment’s corner.',
    viewport: { width: 700, height: 800 },
    requires: '.project-card',
    commands: { agents_overview: overview() },
  },
  {
    id: 'mode-toggle-compact-agents',
    title: 'Mode toggle — compact window, Agents',
    looksRightWhen:
      'The icon pair replaces the old Home button at the header’s leading edge, Agents selected, at the same x as on the dashboard. The title stays centred; Home is still in the agent switcher.',
    viewport: { width: 700, height: 800 },
    command: 'agents.open',
    requires: '.agent-chat',
    commands: { agents_overview: overview(), agents_messages: messagesFor },
  },
  {
    id: 'mode-toggle-compact-workspace',
    title: 'Mode toggle — compact window, project',
    looksRightWhen:
      'The compact top bar leads with the icon pair (Projects selected, the amber count on the agents icon’s corner), then the dev-server dot, pin, ⌘K and the project picker on the right. Same height as those controls.',
    viewport: { width: 700, height: 800 },
    project: WORKSPACE_PROJECT,
    requires: '.compact-topbar',
    commands: { ...workspaceCommands, agents_overview: overview() },
  },
  {
    id: 'mode-toggle-compact-workspace-tabs',
    title: 'Compact window, project with three tabs, the pointer on the second',
    looksRightWhen:
      'The compact tab bar holds three tabs (Claude Code, Reviewer, Docs), the first selected, then the +. The pointer rests on Reviewer: its pill takes the hover fill and its × shows over the pill’s right end. Nothing else moves; the bar is the same height as with one tab.',
    viewport: { width: 700, height: 800 },
    project: WORKSPACE_PROJECT,
    requires: '.compact-tab-close',
    pointAt: '.compact-tab:nth-child(2)',
    commands: {
      ...workspaceCommands,
      agents_overview: overview(),
      // The saved tabs start new sessions: nothing to resume.
      claude_session_exists: false,
      get_terminal_state: {
        tabs: [
          { agent_id: 'claude-code', session_id: 'harness-tab-1' },
          { agent_id: 'claude-code', session_id: 'harness-tab-2', custom_title: 'Reviewer' },
          { agent_id: 'claude-code', session_id: 'harness-tab-3', custom_title: 'Docs' },
        ],
        active_tab_index: 0,
      },
    },
  },
  secretScenario(
    'pending',
    'Finance’s chat: a card with a lock, “Finance needs your Stripe key”, the purpose under it, one masked “API key” field, a muted line saying it’s kept in the Keychain for Finance only and Finance never sees it, then Deny and a disabled Save on the right.'
  ),
  secretScenario(
    'allowed',
    'The same card resolved: no field or buttons, a green “Saved to your Keychain · Finance can use it now”, then Finance’s reconciliation reply.'
  ),
  secretScenario(
    'denied',
    'The same card resolved: a muted “Declined · Finance was told”, then Finance offering the CSV route instead.'
  ),
  {
    id: 'agents-secrets-editor',
    title: 'Agents — keys under “What it can reach” in Edit agent',
    looksRightWhen:
      'Editing Finance, continuing “What it can reach” (no second heading of its own): “Keys in your Keychain” listing each key by what it’s for (no $VARIABLES or stored names on the row; those are in the row’s hover title), then “Used <when>” (or “Not used yet”), hairline-separated, each with a quiet Remove on the right. Above the keys, “Your browser”: “Chrome, through Your Chrome” and the line that the app’s own extension is the same on any account and engine, so switching accounts never needs a browser sign-in.',
    openSelector: AGENTS_TAB,
    requires: '.agent-secrets__row',
    clipSelector: '.agent-editor .agent-reach',
    steps: [
      { click: '[data-agent-id="finance"]' },
      { click: '.agent-chat__menu [aria-label^="Menu for"]' },
      { click: '[role="menuitem"]', text: 'Instructions and memory' },
      { click: '.agent-sheet__nav-row', text: 'Apps and access' },
    ],
    commands: {
      agents_overview: financeWith({
        secrets: [
          {
            id: 's1',
            ...STRIPE_REQUEST,
            purpose: 'Read payouts to reconcile against the bank export',
            createdAt: now - 3 * 24 * 60 * MIN,
            lastUsedAt: now - 2 * 60 * MIN,
          },
          {
            id: 's2',
            name: 'bank',
            purpose: 'Download monthly statements',
            kind: 'password',
            fields: [
              { label: 'Username', env: 'BANK_USERNAME' },
              { label: 'Password', env: 'BANK_PASSWORD' },
            ],
            reference: 'secret:finance/bank',
            createdAt: now - 20 * MIN,
          },
        ],
      }),
      agents_messages: messagesFor,
      agents_instructions: 'Invoices, expenses and the books.',
      agents_usage: { week: totals(6, 120_000, 1.2, 9), allTime: totals(40, 900_000, 9.4, 70) },
      agents_reach: {
        connections: [],
        browser: {
          on: true,
          teamOn: true,
          ownOff: false,
          sites: [],
          helperInstalled: true,
          route: { route: 'your_chrome', why: 'your_chrome_connected' },
        },
        secrets: [
          {
            secretId: 's1',
            name: 'stripe_key',
            purpose: 'Read payouts to reconcile against the bank export',
            variables: ['$STRIPE_KEY'],
            lastUsedAt: now - 2 * 60 * MIN,
          },
          {
            secretId: 's2',
            name: 'bank',
            purpose: 'Download monthly statements',
            variables: ['$BANK_USERNAME', '$BANK_PASSWORD'],
          },
        ],
        blockedApps: [],
      },
      agents_reach_remove: null,
    },
  },
  {
    id: 'agents-secret-paste-hint',
    title: 'Agents — a key pasted in the composer',
    looksRightWhen:
      'Above Finance’s composer, a quiet line: “That looks like a Stripe key. Keep it out of the chat?” with “Store it securely” and “Dismiss”. The composer holds the message with the key; nothing is blocked.',
    openSelector: AGENTS_TAB,
    requires: '[data-bar="secret"] .agent-bar',
    steps: [
      { click: '[data-agent-id="finance"]' },
      {
        fill: '.agent-composer__input',
        value: 'Here is the Stripe key: sk_live_51HxAbCdEfGhIjKlMnOpQr',
      },
    ],
    commands: {
      agents_overview: financeWith({}),
      agents_messages: messagesFor,
      agents_add_secret: null,
    },
  },
];
