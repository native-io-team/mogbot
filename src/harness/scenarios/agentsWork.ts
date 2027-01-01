/**
 * What a turn did (`agents::work`): the folded line under a reply, the steps
 * it opens into (with a screenshot), and the live timeline above the working
 * line. Built on the Agents team fixture (`./agents`).
 */

import type { Scenario } from '../types';
import { HARNESS_ROOT } from './base';
import { AGENTS_TAB, MIN, TEAM, messagesFor, msg, now, overview, status } from './agents';

const ACME_PATH = `${HARNESS_ROOT}/acme-marketing`;
const SEC = 1000;

/** A step `s` seconds into a turn that started `startMin` minutes ago. */
const at = (startMin: number, s: number) => now - startMin * MIN + s * SEC;

const step = (startMin: number, s: number, kind: string, label: string, extra = {}) => ({
  at: at(startMin, s),
  kind,
  label,
  ...extra,
});

const SHOT = {
  name: 'acme-marketing-phone.jpg',
  path: 'attachments/m-att1/Pricing on mobile.jpg',
  mime: 'image/jpeg',
  size: 31_020,
};

/**
 * Fix the pricing cards: 30 minutes ago, for 6 minutes. Every label is one
 * `agents::work` can produce: a command is its program and subcommand, a
 * page its host, a connector a verb and the service. One edit failed (it
 * doesn't count toward the files) and one command was declined.
 */
const PRICING_TURN = {
  startedAt: at(30, 0),
  endedAt: at(30, 6 * 60 + 4),
  stepCount: 14,
  fileCount: 2,
  files: ['PricingTable.tsx', 'pricing.css'],
  steps: [
    step(30, 3, 'plan', 'Updated its plan'),
    step(30, 9, 'search', 'Searched for “PricingTable”'),
    step(30, 14, 'read', 'Read PricingTable.tsx'),
    step(30, 22, 'read', 'Read pricing.css'),
    step(30, 51, 'web', 'Searched the web for “css grid auto-fit minmax cards”'),
    step(30, 98, 'edit', 'Edited pricing.css'),
    step(30, 120, 'edit', 'Tried to edit PricingTable.tsx', { outcome: 'failed' }),
    step(30, 131, 'edit', 'Edited PricingTable.tsx'),
    step(30, 150, 'approval', 'You declined: Run a command', { outcome: 'declined' }),
    step(30, 151, 'command', 'Asked to run rm — you declined', { outcome: 'declined' }),
    step(30, 160, 'approval', 'You allowed: Run a command'),
    step(30, 214, 'command', 'Ran npm test'),
    step(30, 290, 'screenshot', 'Took a screenshot of acme-marketing', { image: SHOT }),
    step(30, 331, 'message', 'Messaged Chief of Staff'),
    step(30, 360, 'command', 'Ran npm run lint'),
  ],
};

/** The footer year: a quick one. */
const FOOTER_TURN = {
  startedAt: at(6, 0),
  endedAt: at(6, 41),
  stepCount: 3,
  fileCount: 1,
  files: ['Footer.tsx'],
  steps: [
    step(6, 4, 'search', 'Searched for “2024”'),
    step(6, 11, 'read', 'Read Footer.tsx'),
    step(6, 30, 'edit', 'Edited Footer.tsx'),
  ],
};

/** Something Acme said on the way, `s` seconds into a turn that started `startMin` ago. */
const onTheWay = (startMin: number, s: number, text: string) =>
  msg('agent', text, 0, { agentId: 'acme', ts: at(startMin, s) });

const ACME_CHAT = [
  msg('user', 'The pricing cards overlap on mobile. Can you fix it and show me?', 31, {
    agentId: 'acme',
  }),
  // Said on the way (each followed by more work): in its steps, not the chat.
  onTheWay(30, 2, 'I’ll find the pricing component first.'),
  onTheWay(30, 45, 'The grid uses fixed widths. Switching it to `auto-fit` so the cards wrap.'),
  onTheWay(30, 200, 'Edits are in. Running the tests now.'),
  {
    ...msg(
      'agent',
      'Fixed. The cards now stack below 640px and the “Most popular” badge no longer covers the price. The tests and lint pass; the screenshot is from the phone preview.',
      24,
      { agentId: 'acme' }
    ),
    id: 'work-pricing',
    work: PRICING_TURN,
  },
  msg('user', 'And the footer year is still 2024.', 7, { agentId: 'acme' }),
  {
    ...msg('agent', 'Updated to 2026.', 5, { agentId: 'acme' }),
    id: 'work-footer',
    work: FOOTER_TURN,
  },
];

/**
 * Acme Site, eight steps into checking the footer links; its npm test is
 * still running, so the working line is that step. Live, the status carries
 * counts and the newest steps, never the file names.
 */
const LIVE_TURN = {
  startedAt: at(3, 0),
  stepCount: 8,
  fileCount: 1,
  doing: 'Running npm test',
  steps: [
    step(3, 2, 'read', 'Read Footer.tsx'),
    step(3, 9, 'search', 'Searched for “href=”'),
    step(3, 21, 'web', 'Browsed acme.com'),
    step(3, 40, 'web', 'Browsed staging.acme.com'),
    step(3, 58, 'web', 'Worked in Chrome'),
    step(3, 96, 'edit', 'Edited Footer.tsx'),
    step(3, 131, 'screenshot', 'Took a screenshot of acme-marketing', {
      image: { ...SHOT, path: 'attachments/m-att1/Footer links.jpg', name: 'footer.jpg' },
    }),
    step(3, 170, 'command', 'Running npm test'),
  ],
  current: {
    kind: 'command',
    label: 'Running npm test',
    startedAt: at(3, 170),
    streams: true,
    canStop: true,
  },
  lastSignAt: now,
};

const LIVE_CHAT = [
  ...ACME_CHAT,
  msg('user', 'Now check every footer link on staging and fix what’s broken.', 3, {
    agentId: 'acme',
  }),
  onTheWay(3, 1, 'Starting with the footer component.'),
  onTheWay(3, 50, 'Two links point at the old domain. Fixing them in Footer.tsx.'),
  onTheWay(3, 165, 'Footer is fixed; running the tests before I check staging again.'),
];

/**
 * The same turn at the end of a long chat, read from further up: the row
 * stays in sight. Mid-turn it also told the Chief what it found, which is a
 * step in the panel, not a "Messaged Chief of Staff" line here.
 */
const LONG_LIVE_CHAT = [
  ...Array.from({ length: 8 }, (_, i) => [
    {
      ...msg('user', `Check page ${i + 1} of the redesign.`, 90 - i * 2, { agentId: 'acme' }),
      id: `long-ask-${i}`,
    },
    {
      ...msg(
        'agent',
        `Page ${i + 1} matches the design at every width. Nothing to fix there; the header spacing is the same as on the home page.`,
        89 - i * 2,
        { agentId: 'acme' }
      ),
      id: `long-${i}`,
    },
  ]).flat(),
  ...LIVE_CHAT,
  msg(
    'sent_to_agent',
    'Two footer links pointed at the old domain. Fixed in Footer.tsx; tests are running.',
    0,
    {
      agentId: 'acme',
      ts: at(3, 100),
      peer: { id: 'chief', name: 'Chief of Staff' },
    }
  ),
].sort((a, b) => a.ts - b.ts);

const team = (working: boolean) =>
  overview(
    TEAM.map((a) =>
      a.id === 'acme'
        ? {
            ...a,
            project: ACME_PATH,
            status: working
              ? { ...status('working', 'Running npm test'), since: now - 3 * MIN, work: LIVE_TURN }
              : status('idle'),
          }
        : a
    )
  );

export const workCommands = (working: boolean) => ({
  agents_overview: team(working),
  agents_messages: (args: Record<string, unknown>) =>
    args.agentId === 'acme' ? (working ? LIVE_CHAT : ACME_CHAT) : messagesFor(args),
});

const openAcme = { click: '[data-agent-id="acme"]' };

/** The user closed the panel once: it stays closed until they open it (`ACTIVITY_AUTO_KEY`). */
const CLOSED_BEFORE = { 'shipstudio.agents.activityAuto': '0' };

/** Acme Site's live turn, changed. */
const acmeTurn = (
  state: 'working' | 'waiting',
  activity: string | null,
  work: { startedAt: number }
) => ({
  ...workCommands(true),
  agents_overview: overview(
    TEAM.map((a) =>
      a.id === 'acme'
        ? {
            ...a,
            project: ACME_PATH,
            status: { ...status(state, activity), since: work.startedAt, work },
          }
        : a
    )
  ),
});

/** The tests failed and it is trying a fix: a failed step among calm ones. */
const FAILED_TURN = {
  ...LIVE_TURN,
  stepCount: 11,
  doing: 'Running npm test',
  steps: [
    ...LIVE_TURN.steps.slice(0, 7),
    step(3, 140, 'command', 'Tried to run npm test', {
      outcome: 'failed',
      endedAt: at(3, 162),
      summary: '41 passed, 1 failed',
    }),
    step(3, 165, 'read', 'Read Footer.test.tsx'),
    step(3, 170, 'edit', 'Edited Footer.tsx'),
    step(3, 174, 'command', 'Running npm test'),
  ],
  current: {
    kind: 'command',
    label: 'Running npm test',
    startedAt: at(3, 174),
    streams: true,
    canStop: true,
  },
};

/** It asked to run a command and is held until the user answers the card. */
const WAITING_TURN = {
  ...LIVE_TURN,
  stepCount: 7,
  doing: undefined,
  current: undefined,
  steps: LIVE_TURN.steps.slice(0, 7),
};

const WAITING_CHAT = [
  ...LIVE_CHAT,
  msg('approval', '', 0, {
    agentId: 'acme',
    approval: {
      requestId: 'req-work',
      title: 'Run a command',
      detail: 'npm run deploy:staging',
      status: 'pending',
      tool: 'Bash',
      input: { command: 'npm run deploy:staging' },
    },
  }),
];

/** Twelve seconds in: one step, nothing said yet. */
const STARTED_TURN = {
  startedAt: now - 12 * SEC,
  stepCount: 1,
  fileCount: 0,
  doing: 'Running git status',
  steps: [{ at: now - 4 * SEC, kind: 'command', label: 'Running git status' }],
  current: {
    kind: 'command',
    label: 'Running git status',
    startedAt: now - 4 * SEC,
    streams: true,
    canStop: true,
  },
  lastSignAt: now,
};

/** The message just sent; the engine hasn't reported a step. */
const THINKING_TURN = { startedAt: now - 3 * SEC, stepCount: 0, fileCount: 0, steps: [] };

const STARTED_CHAT = [
  ...ACME_CHAT,
  msg('user', 'Now check every footer link on staging and fix what’s broken.', 0, {
    agentId: 'acme',
    ts: now - 13 * SEC,
  }),
];

/**
 * The Chief handed the TestFlight build to Native App 1m 50s ago and is
 * waiting on it (`message_agent`, call-and-wait): its running call names
 * Native App, whose own turn is six steps in and running the tests.
 */
const ASKED = {
  startedAt: at(2, 0),
  stepCount: 3,
  fileCount: 0,
  doing: 'Messaging Native App',
  steps: [
    step(2, 3, 'read', 'Looked at what the team is asking for'),
    step(2, 6, 'read', 'Checked the team'),
    step(2, 10, 'message', 'Messaged Native App', { agentId: 'native' }),
  ],
  current: {
    kind: 'message',
    label: 'Messaging Native App',
    startedAt: at(2, 10),
    streams: false,
    canStop: false,
    agentId: 'native',
  },
  lastSignAt: now,
};

const HELPER = {
  startedAt: at(1.8, 0),
  stepCount: 6,
  fileCount: 1,
  doing: 'Running the tests',
  steps: [
    step(1.8, 2, 'read', 'Read app.json'),
    step(1.8, 9, 'search', 'Searched for “buildNumber”'),
    step(1.8, 20, 'edit', 'Edited app.json'),
    step(1.8, 31, 'command', 'Installed packages'),
    step(1.8, 70, 'command', 'Ran the type check'),
    step(1.8, 90, 'command', 'Running the tests'),
  ],
  current: {
    kind: 'command',
    label: 'Running the tests',
    startedAt: at(1.8, 90),
    streams: true,
    canStop: true,
  },
  lastSignAt: now,
};

const CHIEF_ASKING = [
  msg('user', 'Get the new build onto TestFlight.', 2.1),
  msg('agent', 'Handing this to Native App; it owns the build.', 0, { ts: at(2, 8) }),
];

const delegating = (work: object = ASKED) => ({
  agents_overview: overview(
    TEAM.map((a) =>
      a.id === 'chief'
        ? { ...a, status: { ...status('working', 'Messaging Native App'), work } }
        : a.id === 'native'
          ? { ...a, status: { ...status('working', 'Running the tests'), work: HELPER } }
          : a
    )
  ),
  agents_messages: (args: Record<string, unknown>) =>
    args.agentId === 'chief' ? CHIEF_ASKING : messagesFor(args),
});

/**
 * Two teammates in one turn: Acme Site was asked first and has answered
 * (12s), Native App is on it now.
 */
const ASKED_TWO = {
  ...ASKED,
  startedAt: at(2.5, 0),
  stepCount: 5,
  steps: [
    step(2.5, 3, 'read', 'Looked at what the team is asking for'),
    step(2.5, 6, 'read', 'Checked the team'),
    step(2.5, 9, 'message', 'Messaged Acme Site', { agentId: 'acme', endedAt: at(2.5, 21) }),
    step(2.5, 24, 'read', 'Read the release checklist'),
    step(2, 10, 'message', 'Messaged Native App', { agentId: 'native' }),
  ],
};

export const agentsWorkScenarios: Scenario[] = [
  {
    id: 'agents-work-asked',
    title: 'Agents — waiting on a teammate: the line says what the teammate is doing',
    looksRightWhen:
      'The Chief’s chat, the panel closed earlier by the user (so it did not open by itself). Your message, then no bubble for “Handing this to Native App…”. Just above the composer, one bordered row that reads as a button: the Chief’s key, “Native App: Running the tests” in body text, muted “6 steps · 1m 48s” (Native App’s own step, count and time, not the Chief’s), and “View ›” at its right end. No panel is open and nothing hangs under the row.',
    requires: '.agent-chat__row--working .agent-working__toggle',
    openSelector: AGENTS_TAB,
    storage: CLOSED_BEFORE,
    steps: [{ click: '[data-agent-id="chief"]' }],
    commands: delegating(),
  },
  {
    id: 'agents-work-asked-open',
    title: 'Agents — waiting on a teammate, the steps open',
    looksRightWhen:
      'The Chief’s chat opened its panel on the team by itself; the Chief’s own row under Now was then clicked. The panel: a back arrow, the Chief’s key and name, “Working · …” under it, Stop and a close button. In it the Chief’s steps (Looked at what the team is asking for, Checked the team, its line “Handing this to Native App…” in brighter text with a speech icon), then the current row “Messaging Native App” with a blue dot, underlined as a link to Native App’s chat, with its timer. Under it, behind a hairline and one column in, a small header with Native App’s own key, “Native App” in bold and a muted “Working · 1m …”, then its steps (Read app.json … Ran the type check) ending on “Running the tests” in bold with a blue dot and its time. Whose step is whose is plain at a glance. The chat itself has not moved or grown.',
    requires: '.agent-work__nested .agent-work__step',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="chief"]' },
      { click: '.agent-activity .activity-row[data-tone="now"]', text: 'Messaging Native App' },
    ],
    commands: delegating(),
  },
  {
    id: 'agents-work-asked-two',
    title: 'Agents — two teammates in one turn: one answered, one on it now',
    looksRightWhen:
      'The Chief’s own row under Now in the team panel was clicked. “Messaged Acme Site · 12s” is a finished row with Acme Site’s own small green key in the icon column (not a speech icon), underlined as a link to its chat. Further down the current row “Messaging Native App” with its timer, and under it Native App’s header (its amber key, “Native App”, “Working · …”) and steps. Two teammates, two keys, two colours: nothing reads as the Chief’s own work that isn’t.',
    requires: '.agent-work__nested .agent-work__who',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="chief"]' },
      { click: '.agent-activity .activity-row[data-tone="now"]', text: 'Messaging Native App' },
    ],
    commands: delegating(ASKED_TWO),
  },
  {
    id: 'agents-work-folded',
    title: 'Agents — what a turn did, folded under each reply',
    looksRightWhen:
      'Acme Site’s chat. Under each reply, one quiet muted line with a small chevron: “Worked 6 min · 14 steps · edited 2 files” under the pricing reply and “Worked 41s · 3 steps · edited 1 file” under the footer one. It sits at the reply’s left edge, smaller than the prose, with no box or colour. What it said on the way is not in the chat as bubbles. No panel is open.',
    requires: '.agent-work__toggle',
    openSelector: AGENTS_TAB,
    steps: [openAcme],
    commands: workCommands(false),
  },
  {
    id: 'agents-work-expanded',
    title: 'Agents — a turn’s steps, opened',
    looksRightWhen:
      'The pricing reply’s line was clicked (chevron turned down) and the panel is open on the right: Acme Site’s key and name, “Finished · 6 min · 14 steps · edited 2 files”, a close button and no Stop. In it, fourteen rows in order, each a small monochrome icon, a plain-words past-tense label and a muted time into the turn on the right (0:03 … 6:00), declined and failed steps drawn quieter, the phone screenshot as a small thumbnail under “Took a screenshot”, three rows in Acme’s own words with a speech icon at their moments, then under a hairline “Edited PricingTable.tsx, pricing.css” and “What it was told”. Nothing unfolded inside the chat; the reply stays the one bubble.',
    requires: '.agent-activity .agent-work__step',
    openSelector: AGENTS_TAB,
    steps: [openAcme, { click: '[data-message-ids="work-pricing"] .agent-work__toggle' }],
    commands: workCommands(false),
  },
  {
    id: 'agents-work-live',
    title: 'Agents — it is working: the panel opens by itself beside the chat',
    looksRightWhen:
      'Acme Site’s chat was opened and nothing else clicked. The panel is already open on the right: Acme Site’s key (pressed) and name, “Working · 3m …”, Stop and a close button, and its steps, newest at the bottom; the last row, “Running npm test”, has a blue dot where the others have an icon, bold brighter words and its own ticking time. Focus is not in the panel. The chat beside it is at its bottom: just above the composer, one bordered row, Acme’s small key cap, “Running npm test” with a soft shimmer, muted “8 steps · 3m 1s”, and “Hide ›”. The three things it said this turn are not chat bubbles.',
    requires: '.agent-activity .agent-work__step[data-current]',
    openSelector: AGENTS_TAB,
    steps: [openAcme],
    commands: workCommands(true),
  },
  {
    id: 'agents-work-live-narrow',
    title: 'Agents — a narrow window: the panel never opens by itself',
    looksRightWhen:
      'The same working chat in a window too narrow for the panel to sit beside it. No panel: it would lie over the chat. The row above the composer says “Running npm test”, “8 steps · 3m 1s” and “View ›”, and is the way in.',
    requires: '.agent-chat__row--working .agent-working__toggle',
    openSelector: AGENTS_TAB,
    viewport: { width: 1000, height: 900 },
    steps: [openAcme],
    commands: workCommands(true),
  },
  {
    id: 'agents-work-live-closed',
    title: 'Agents — closed by the user: it stays closed',
    looksRightWhen:
      'The same working chat at full width, after the user closed the panel once. No panel; the row above the composer says “View ›”. It stays this way in every chat until the row or ⌘K opens it again.',
    requires: '.agent-chat__row--working .agent-working__toggle',
    openSelector: AGENTS_TAB,
    storage: CLOSED_BEFORE,
    steps: [openAcme],
    commands: workCommands(true),
  },
  {
    id: 'agents-work-live-failed',
    title: 'Agents — a failed step among the others',
    looksRightWhen:
      'The panel, opened by itself. “Tried to run npm test · 22s · 41 passed, 1 failed” has a red warning mark in the icon column (a mark as well as a colour) and quieter words; it wraps rather than cutting “1 failed” off, and its time stays on the first line. The steps around it are calm. The last row, “Running npm test”, is the current one: blue dot, bold words, ticking time.',
    requires: '.agent-activity .agent-work__icon[data-failed]',
    openSelector: AGENTS_TAB,
    steps: [openAcme],
    commands: acmeTurn('working', 'Running npm test', FAILED_TURN),
  },
  {
    id: 'agents-work-live-waiting',
    title: 'Agents — waiting on you: the panel says so and leads to the card',
    looksRightWhen:
      'The panel, opened by itself. Its header says “Waiting for you” beside the key at rest; no step is marked running. “Needs you 1” with the request open as a card (Deny / Allow), then “Now” with the finished steps and a last row in brighter text with an amber dot, “Needs your OK on 1 request” (no Review: the card is above). The chat shows one quiet line where the card would be.',
    requires: '.agent-activity .agent-work__step[data-waiting]',
    openSelector: AGENTS_TAB,
    steps: [openAcme],
    commands: {
      ...acmeTurn('waiting', null, WAITING_TURN),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? WAITING_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-work-live-started',
    title: 'Agents — just started: the first step opens the panel',
    looksRightWhen:
      'Twelve seconds into a turn. The panel opened by itself on the first step: “Working · 12s”, and one row, “Running git status”, with a blue dot and its time. Nothing else: no empty box, no placeholder rows.',
    requires: '.agent-activity .agent-work__step[data-current]',
    openSelector: AGENTS_TAB,
    steps: [openAcme],
    commands: {
      ...acmeTurn('working', 'Running git status', STARTED_TURN),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? STARTED_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-work-live-thinking',
    title: 'Agents — no step yet: the panel waits',
    looksRightWhen:
      'Three seconds after Send, nothing reported yet. No panel (a turn that only thinks or answers never opens it). The row above the composer says “Thinking”. Clicked, it would open the panel on “No steps yet. They appear here as it works.”',
    requires: '.agent-chat__row--working',
    openSelector: AGENTS_TAB,
    steps: [openAcme],
    commands: {
      ...acmeTurn('working', null, THINKING_TURN),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? STARTED_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-work-live-open',
    title: 'Agents — the live timeline, opened from the row after it was closed',
    looksRightWhen:
      'The user had closed the panel; the row was clicked (it says “Hide”) and the panel is open on the right: Acme Site’s key (pressed) and name, “Working · 3m …” ticking, Stop and a close button. In it the steps already done (Read Footer.tsx, Searched for “href=”, Browsed acme.com, Browsed staging.acme.com, Worked in Chrome, Edited Footer.tsx, Took a screenshot of acme-marketing with its thumbnail), each with its time, its three lines said on the way among them with a speech icon (0:01, 0:50, 2:45), newest at the bottom. The chat beside it is unchanged: nothing opened under the row.',
    requires: '.agent-activity .agent-work__step',
    openSelector: AGENTS_TAB,
    storage: CLOSED_BEFORE,
    steps: [openAcme, { click: '.agent-chat__row--working .agent-working__toggle' }],
    commands: workCommands(true),
  },
  {
    id: 'agents-work-live-command',
    title: 'Agents — “Show what it’s doing” from ⌘K opens the panel',
    looksRightWhen:
      'The same panel as agents-work-live-open, opened from the palette instead of the row: Acme Site’s steps on the right, the row above the composer saying “Hide”. The palette is closed.',
    requires: '.agent-activity .agent-work__step',
    openSelector: AGENTS_TAB,
    storage: CLOSED_BEFORE,
    steps: [
      openAcme,
      { key: 'mod+k' },
      { fill: '.command-palette-input', value: 'Show what it’s doing' },
      { click: '.command-palette [role="option"]', text: 'Show what it’s doing' },
    ],
    commands: workCommands(true),
  },
  {
    id: 'agents-work-live-scrolled',
    title: 'Agents — reading further up while it works: the row stays above the composer',
    looksRightWhen:
      'Acme Site’s long chat, scrolled up to earlier replies (“Page 5 matches the design…”). The live row is still in sight just above the composer, over the chat: “Running npm test”, “8 steps · 3m 1s”, “Hide ›”, opaque (no text shows through it). The round “Jump to latest” button sits above the row, not on it. The panel is open beside the chat (it opened by itself) and the chat kept its place. No “Messaged Chief of Staff” line anywhere in the chat.',
    // Not the row: the capture scrolls its subject into view, which would undo the scroll.
    requires: '.agent-chat__name',
    openSelector: AGENTS_TAB,
    // A scrolling key first, so the chat reads the scroll as the reader's and lets go of the bottom.
    steps: [
      openAcme,
      { focus: '.agent-chat__scroll' },
      { key: 'PageUp' },
      { scroll: '[data-message-ids="long-5"]' },
    ],
    commands: {
      ...workCommands(true),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? LONG_LIVE_CHAT : messagesFor(args),
    },
  },
  {
    id: 'agents-work-live-sent',
    title: 'Agents — what it told a teammate mid-turn is a step in the panel',
    looksRightWhen:
      'The same long chat with the panel open. Among the steps at 1:40, a row with a speech icon: muted “To Chief of Staff”, then “Two footer links pointed at the old domain. Fixed in Footer.tsx; tests are running.” The chat has no “Messaged Chief of Staff” line.',
    requires: '.agent-activity .agent-work__said-to',
    openSelector: AGENTS_TAB,
    steps: [openAcme],
    commands: {
      ...workCommands(true),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'acme' ? LONG_LIVE_CHAT : messagesFor(args),
    },
  },
];
