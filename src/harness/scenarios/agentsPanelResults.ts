/**
 * A finished result in the panel beside a chat
 * (`components/agents/ActivityResult.tsx`): the work at a glance for each
 * shape a result comes in (screenshots, a before and after, links only, files
 * only, words only), its details open in place, and results as one-line rows
 * under Needs you and Done. Fictional (Northwind). Capture each with
 * `--theme light` and `--theme dark`.
 */

import { emit } from '@tauri-apps/api/event';
import type { Scenario } from '../types';
import { HARNESS_ROOT } from './base';
import { AGENTS_TAB, MIN, agent, msg, now, overview, status } from './agents';

type Line = ReturnType<typeof msg> & Record<string, unknown>;

/** A picture the harness serves from `harness/agents-demo/attachments/`. */
const picture = (dir: string, name: string) => ({
  name,
  path: `attachments/${dir}/${name}`,
  mime: 'image/jpeg',
  size: 20_000,
});
const doc = (name: string, mime: string, size: number) => ({
  name,
  path: `attachments/m-panel/${name}`,
  mime,
  size,
});

/** A turn that ended `minutesAgo` ago on `result`. */
const made = (
  agentId: string,
  id: string,
  minutesAgo: number,
  result: Record<string, unknown> & { summary: string }
) =>
  msg('agent', result.summary, minutesAgo, {
    id,
    agentId,
    work: {
      startedAt: now - (minutesAgo + 6) * MIN,
      endedAt: now - minutesAgo * MIN,
      stepCount: 14,
      fileCount: 0,
      files: [],
      steps: [{ at: now - (minutesAgo + 5) * MIN, kind: 'read', label: 'Read the brief' }],
    },
    result: { version: 1, ...result },
  }) as Line;

const CHIEF = agent('chief', 'Chief of Staff', {
  isMain: true,
  pinned: true,
  color: 'white',
});
const NATIVE = agent('native', 'Native App', { color: 'blue', colorway: 'sky', icon: 'phone' });
const SITES = agent('sites', 'Client Sites', { color: 'green', colorway: 'sage', icon: 'globe' });
const QA = agent('qa', 'QA', { color: 'purple', colorway: 'plum', icon: 'check' });
const FINANCE = agent('finance', 'Finance', { color: 'orange', colorway: 'orange', icon: 'money' });
const SOCIAL = agent('social', 'Social Posts', { color: 'pink', colorway: 'pink', icon: 'people' });
const RESEARCH = agent('research', 'Research', { color: 'blue', colorway: 'navy', icon: 'search' });

/** Three screenshots: the first is the thumbnail, the other two are "+2". */
const SHOTS = made('native', 'native-controls', 2, {
  id: 'res-controls',
  title: 'Sremski GTA · Mobile controls',
  summary:
    'The joystick and the two action buttons now fit a phone held sideways, and the map no longer sits under the notch.\n\nI tried it at three sizes in the simulator. **Haptics** are wired but only a real phone can say how they feel.',
  items: [
    {
      kind: 'file',
      file: picture('m-att1', 'Pricing on mobile.jpg'),
      label: 'Controls on a phone',
    },
    {
      kind: 'file',
      file: picture('m-att1', 'Hero crop.jpg'),
      label: 'The map, clear of the notch',
    },
    { kind: 'file', file: picture('m-att1', 'Footer links.jpg'), label: 'Pause menu' },
  ],
  checked: ['Builds for iOS and Android', 'Three screen sizes in the simulator'],
  notVerified: ['Haptics on a real phone'],
});

const COMPARE = made('sites', 'sites-pricing', 9, {
  id: 'res-pricing-fix',
  title: 'Pricing cards on mobile',
  summary:
    'The three plans now stack below 640px, and the “Most popular” badge sits beside the plan name instead of over the price.',
  items: [
    { kind: 'file', file: picture('m-res1', 'before.jpg'), role: 'before' },
    { kind: 'file', file: picture('m-res1', 'after.jpg'), role: 'after' },
    { kind: 'link', url: 'http://localhost:3104/pricing', label: 'Pricing page in the preview' },
  ],
  checked: ['pnpm build passes', '375px, 768px and 1280px in the preview'],
  notVerified: ['Safari on a real iPhone'],
});

const LINKS = made('qa', 'qa-report', 24, {
  id: 'res-checkout',
  title: 'Checkout report',
  summary: 'All 42 checkout tests pass on staging. The card form takes 2.1s to appear.',
  items: [
    { kind: 'link', url: 'https://staging.northwind.example/checkout', label: 'Staging checkout' },
    { kind: 'link', url: 'https://github.com/northwind/site/pull/212' },
    { kind: 'link', url: 'https://docs.google.com/document/d/1checkout', label: 'The report' },
    { kind: 'link', url: 'https://staging.northwind.example/report/timings' },
  ],
  checked: ['42 tests pass', 'Paid with a test card', 'Phone and desktop widths'],
  notVerified: ['Real cards', 'Safari'],
});

const FILES = made('finance', 'fin-october', 38, {
  id: 'res-october',
  title: 'October invoice summary',
  summary: 'Eleven invoices, $18,420 billed, two still unpaid after 30 days.',
  items: [
    { kind: 'file', file: doc('october-invoices.pdf', 'application/pdf', 48_211) },
    { kind: 'file', file: doc('october-invoices.csv', 'text/csv', 6_120) },
    { kind: 'file', file: doc('unpaid-reminders.md', 'text/markdown', 1_840) },
    { kind: 'file', file: doc('harbor-and-pine-0031.pdf', 'application/pdf', 30_400) },
    { kind: 'file', file: doc('archive.zip', 'application/zip', 310_000) },
  ],
  checked: ['Totals match the bank export'],
});

const WORDS = made('research', 'research-pricing', 51, {
  id: 'res-pricing-pages',
  title: 'Pricing pages compared',
  summary:
    'Four of five competitors show one fixed price and hide the enterprise tier behind a call. Only one lists per-seat pricing, and it is the cheapest of the five by a wide margin once a team passes ten people.',
});

/** Work in a project: a site to look at, in the preview or in a browser. */
const SITE = made('sites', 'sites-redesign', 6, {
  id: 'res-redesign',
  title: 'Redesign: pricing first',
  summary: 'Pricing leads the home page now, and the plans read in one row on a laptop.',
  project: `${HARNESS_ROOT}/acme-marketing`,
  items: [
    { kind: 'file', file: picture('m-res1', 'before.jpg'), role: 'before' },
    { kind: 'file', file: picture('m-res1', 'after.jpg'), role: 'after' },
  ],
  checked: ['pnpm build passes'],
  notVerified: ['Safari on a real iPhone'],
});

/** Looked at already: it is under Done, with its picture. */
const SEEN = made('social', 'social-hero', 70, {
  id: 'res-hero',
  title: 'Homepage hero, tightened',
  summary: 'The headline is one line on a laptop and the picture loads first.',
  items: [{ kind: 'file', file: picture('m-att1', 'Hero crop.jpg'), label: 'The new hero' }],
  reviewed: true,
});

interface State {
  agents: ReturnType<typeof agent>[];
  lines: Record<string, Line[]>;
}

/** The team's commands for a state: "Looks good" and asking for changes update what the next read says. */
function team({ agents, lines: seed }: State) {
  const lines: Record<string, Line[]> = Object.fromEntries(
    Object.entries(seed).map(([id, list]) => [id, [...list].sort((a, b) => a.ts - b.ts)])
  );
  return {
    agents_overview: () => overview(agents as never),
    agents_messages: (args: Record<string, unknown>) => lines[String(args.agentId)] ?? [],
    agents_open_cards: () => [],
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
    agents_send: (args: Record<string, unknown>) => {
      const id = String(args.agentId);
      const card = (lines[id] ?? [])
        .map((m) => m.result as { id: string; version: number; title: string } | undefined)
        .find((r) => r?.id === args.revises);
      const sent = msg('user', String(args.text), 0, {
        agentId: id,
        ...(card ? { revises: { id: card.id, version: card.version, title: card.title } } : {}),
      }) as Line;
      lines[id] = [...(lines[id] ?? []), sent];
      return sent;
    },
  };
}

/** One teammate mid-turn: the Chief's panel opens by itself, as it does on a working day. */
const LEADGEN = {
  ...agent('leadgen', 'Lead Gen', { color: 'teal', colorway: 'teal', icon: 'send' }),
  lastActivityAt: now - MIN,
  status: {
    ...status('working', 'Drafting four intros'),
    since: now - 2 * MIN,
    work: {
      startedAt: now - 2 * MIN,
      stepCount: 2,
      fileCount: 0,
      doing: 'Drafting four intros',
      steps: [{ at: now - 2 * MIN + 3000, kind: 'read', label: 'Read the brief' }],
      current: {
        kind: 'tool',
        label: 'Drafting four intros',
        startedAt: now - 2 * MIN + 6000,
        streams: false,
        canStop: true,
      },
      lastSignAt: now,
    },
  },
};

const quiet = (a: ReturnType<typeof agent>, minutesAgo: number) => ({
  ...a,
  lastActivityAt: now - minutesAgo * MIN,
});

const one = (who: ReturnType<typeof agent>, line: Line, minutesAgo: number): State => ({
  agents: [CHIEF, quiet(who, minutesAgo), LEADGEN] as never,
  lines: { [who.id]: [line] },
});

const ALL: State = {
  agents: [
    CHIEF,
    quiet(NATIVE, 2),
    quiet(SITES, 9),
    quiet(QA, 24),
    quiet(FINANCE, 38),
    quiet(RESEARCH, 51),
    quiet(SOCIAL, 70),
    LEADGEN,
  ] as never,
  lines: {
    native: [SHOTS],
    sites: [COMPARE],
    social: [SEEN],
    qa: [LINKS],
    finance: [FILES],
    research: [WORDS],
  },
};

const openChief = { click: '[data-agent-id="chief"]' };
const PANEL = '.agent-activity';
const CARD = `${PANEL} .activity-card[data-kind="result"]`;
const OPEN = `${CARD} [data-open]`;
const LOADED = `${CARD} .activity-shot[data-loaded]`;

export const agentsPanelResultScenarios: Scenario[] = [
  {
    id: 'agents-panel-result-shots',
    title: 'Agents — a result with screenshots, at a glance',
    looksRightWhen:
      'The team panel, “To review 1” (a result holds nobody up, so it isn’t “Needs you”, as the sidebar’s row says “Nothing right now”), one card. Native App’s key and name, an amber dot and “Waiting 2m”. The title “Sremski GTA · Mobile controls”. ONE summary sentence cut to two lines with an ellipsis (no markdown stars, no second paragraph). Under it one 16:10 picture the card’s full width, rounded, with a hairline edge and a small “+2” in its top-right corner. Then one quiet line: “Says it checked 2” and, with a small question-mark icon, “1 not verified”. The foot: “View details” and a neutral “Looks good” at the right, and no “1 of 1”. Nothing glows; no second border inside the card.',
    requires: LOADED,
    openSelector: AGENTS_TAB,
    steps: [openChief],
    commands: team(one(NATIVE, SHOTS, 2)),
  },
  {
    id: 'agents-panel-result-compare',
    title: 'Agents — a before and after, at a glance',
    looksRightWhen:
      'Client Sites’ result: title “Pricing cards on mobile”, a summary of at most two lines, then TWO 16:10 pictures side by side with equal widths and one gap, each over its own word, “Before” and “After”, under the picture and clear of the page. The link is not drawn here (it is in the details). Trust line: “Says it checked 2” and “1 not verified” with its icon.',
    requires: `${CARD} .activity-strip[data-kind="pair"] .activity-shot[data-loaded]`,
    openSelector: AGENTS_TAB,
    steps: [openChief],
    commands: team(one(SITES, COMPARE, 9)),
  },
  {
    id: 'agents-panel-result-links',
    title: 'Agents — a result that is only links, at a glance',
    looksRightWhen:
      'QA’s “Checkout report”: no picture and no empty picture box. One row of three compact chips, each a small icon and a name on a quiet fill with no border (“Staging checkout” with a globe, “github.com” with a code icon, “The report” with a document icon), then “+1”. A long name is cut with an ellipsis; the row never wraps. Trust line: “Says it checked 3” and “2 not verified”.',
    requires: `${CARD} .activity-strip[data-kind="chips"]`,
    openSelector: AGENTS_TAB,
    steps: [openChief],
    commands: team(one(QA, LINKS, 24)),
  },
  {
    id: 'agents-panel-result-files',
    title: 'Agents — a result that is only files, at a glance',
    looksRightWhen:
      'Finance’s “October invoice summary”: three file chips (a file icon and the file’s name each: october-invoices.pdf, october-invoices.csv, unpaid-reminders.md), then “+2”. One trust part only, “Says it checked 1”: nothing about “not verified”, because the agent listed none.',
    requires: `${CARD} .activity-chip[data-kind="file"]`,
    openSelector: AGENTS_TAB,
    steps: [openChief],
    commands: team(one(FINANCE, FILES, 38)),
  },
  {
    id: 'agents-panel-result-text',
    title: 'Agents — a result that is only words: the card stays short',
    looksRightWhen:
      'Research’s “Pricing pages compared”: the title, two lines of summary ending in an ellipsis, and the foot (View details, Looks good). No strip, no placeholder picture, no trust line: the result carries none of them.',
    requires: CARD,
    openSelector: AGENTS_TAB,
    steps: [openChief],
    commands: team(one(RESEARCH, WORDS, 51)),
  },
  {
    id: 'agents-panel-result-details',
    title: 'Agents — View details shows the whole result in the same card',
    looksRightWhen:
      '“View details” was clicked on the screenshots result. The same card, taller: “← Back” at the left and “Open in chat” at the right on one quiet line, then the title, then the WHOLE summary (both paragraphs, “Haptics” bold), the three pictures as a small gallery with their captions, and “It says it checked” over “Not verified” in one hairline block (stacked, not side by side). The foot: “Ask for changes” and “Looks good”. The glance’s thumbnail, clamped summary and trust line are gone (not repeated).',
    requires: `${CARD} .activity-result[data-details] .agent-result__gallery img`,
    openSelector: AGENTS_TAB,
    steps: [openChief, { click: OPEN }, { wait: 500 }],
    commands: team(one(NATIVE, SHOTS, 2)),
  },
  {
    id: 'agents-panel-result-details-compare',
    title: 'Agents — the details of a before and after, with its link',
    looksRightWhen:
      'The before/after result, opened: Back and “Open in chat”, the title, the summary, the chat card’s own compare (“Before and after”, Side by side / Slider, the two pictures), then the link as a row with Open and a copy button, then the checks block. Foot: “Ask for changes” and “Looks good”.',
    requires: `${CARD} .activity-result[data-details] .agent-compare img`,
    openSelector: AGENTS_TAB,
    steps: [openChief, { click: OPEN }, { wait: 500 }],
    commands: team(one(SITES, COMPARE, 9)),
  },
  {
    id: 'agents-panel-result-ask',
    title: 'Agents — Ask for changes, in the card',
    looksRightWhen:
      'Details open and “Ask for changes” clicked: under the checks, the chat card’s own field (“Changes to October invoice summary · v1”, a text area with “What should v2 change?”, Cancel and a disabled Send). The foot keeps “Looks good”; “Ask for changes” is gone while the field is open. The five files are rows above it, each with Open.',
    requires: `${CARD} .agent-result-ask`,
    openSelector: AGENTS_TAB,
    steps: [
      openChief,
      { click: OPEN },
      { wait: 400 },
      { click: `${CARD} .activity-card__actions .button--secondary` },
    ],
    commands: team(one(FINANCE, FILES, 38)),
  },
  {
    id: 'agents-panel-result-site',
    title: 'Agents — a result with a site: Open preview and Open in browser',
    looksRightWhen:
      'Client Sites’ “Redesign: pricing first”: the before and after pair, then ONE quiet line: “Open preview” and “Open in browser” as two text actions side by side on the card’s left edge, with no legend beside them. Then the trust line, then the foot. No extra box around the preview line.',
    requires: `${CARD} .activity-preview`,
    openSelector: AGENTS_TAB,
    steps: [openChief],
    commands: team(one(SITES, SITE, 6)),
  },
  {
    id: 'agents-panel-result-site-details',
    title: 'Agents — the details of a result with a site',
    looksRightWhen:
      'The same result, opened: after the compare, the chat card’s “Live preview” row (acme-marketing · runs on this Mac) with “Open in browser” and “Open preview” on their own line at the right, inside the panel’s width without clipping.',
    requires: `${CARD} .activity-result[data-details] .agent-result__preview`,
    openSelector: AGENTS_TAB,
    steps: [openChief, { click: OPEN }, { wait: 500 }],
    commands: team(one(SITES, SITE, 6)),
  },
  {
    id: 'agents-panel-result-rows',
    title: 'Agents — results as rows: a tiny picture where there is one',
    looksRightWhen:
      '“To review 5” (all results). The open card is Research’s words-only result (the oldest). “Show 2 more” was clicked, so under it are four rows, each key · “<title>, ready to review” over the agent’s name · how long it has waited: Finance (no picture), QA (no picture), Client Sites with a SMALL 16:10 picture, two lines tall, before its age, and Native App with one too. Under Done, Social Posts’ “Homepage hero, tightened” has a small picture too, and the time it ended. Rows with and without a picture are the same height and their times line up on the right.',
    requires: `${PANEL} .activity-row .activity-shot[data-loaded]`,
    openSelector: AGENTS_TAB,
    steps: [openChief, { click: `${PANEL} .activity-needs .activity-more` }],
    commands: team(ALL),
  },
];
