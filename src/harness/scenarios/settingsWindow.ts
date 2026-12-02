/**
 * The Settings window: a section list on the left, one page at a time on the
 * right (`dashboard/SettingsModal.tsx`, `lib/settingsPages.ts`). One scenario
 * per page, opened the way a user would from ⌘K ("Settings → Phone"), plus
 * the list driven from the keyboard. Capture with `--theme light` and
 * `--theme dark` for both themes.
 */

import type { Scenario } from '../types';
import { DEFAULTS, ENGINES, overview, TEAM } from './agents';
import { SETTINGS_PAGES, visibleSettingsPages, type SettingsPage } from '../../lib/settingsPages';

/** A laptop's window: the sheet fills it with a margin, the page scrolls inside. */
const VIEWPORT = { width: 1280, height: 860 };

const WHAT_EACH_SHOWS: Record<SettingsPage, string> = {
  // Only in a build with the relay: its scenarios are `settings-account-*` (account.ts).
  account: 'Your account: signed in with Sign out…, or Sign in.',
  connected:
    'One row per way in (Mogbot for Chrome, Your AI, Apps, Your phone, Other assistants), each saying Connected or Not set up with a button to its page.',
  agents:
    'What agents run on first (New agents start on, a model per engine, the Routines line), then On this Mac (menu bar, quick message, keep awake, keep running when closed, open at login, stopped previews, battery), Disk space when it shows, and Bring agents in with Import….',
  independence:
    'Your team: one line, then the four-stop slider (no title of its own, the page says Independence) on Steady with a neutral thumb, its line and the always-asks line. Then What agents can reach: the lead, the team’s lines with no Independence line, the enforced note, and no presets anywhere. Then Each agent’s independence with no level box (the slider above is it), then Admins.',
  status:
    'When you’re at your desk (two Locked rows, two switches), Auto switch with Idle time, When you’re away (three switches, one Locked row).',
  accounts:
    'The usage and accounts groups exactly as they are elsewhere: this page only places them.',
  phone:
    'Your phone: the phone panel itself (get the app, or turn on phone access, pair and the paired phones) right on the page; then Other assistants: Remote access’s own setup or live view. No Open buttons and no dialog on top.',
  notifications:
    'Quiet hours and daily check-ins first (Quiet hours, Morning brief, Post even when there’s nothing new: the switches and times), a hairline, then What notifies you as lines with no controls: Replies, Requests for your OK, Your phone, Dock badge and Mute an agent.',
  chrome: 'Mogbot for Chrome with its switch, the way agents use it now, and its setup steps.',
  apps: 'Slack, then apps you said no to when there are any.',
  projects:
    'Three groups, a hairline between each: Where projects live (Projects folder with its path field, Shared libraries with Manage…), Commits (the commit-message and credit switches), Previews and terminals (keep dev servers running, thumbnails, terminal GPU). Rows at the agents’ pages’ rhythm.',
  appearance:
    'Look (Theme, accent colour), then Project workspace (Compact toolbar, Element breadcrumb), then a quiet More link, folded: Chat width is not on the page until it is opened.',
  advanced:
    'Reports (Usage analytics & error reports), then Extras (Spotify controls), a hairline between.',
};

const pageScenario = (page: (typeof SETTINGS_PAGES)[number]): Scenario => ({
  id: `settings-page-${page.id}`,
  title: `Settings — ${page.title}`,
  looksRightWhen: `A sheet filling the window with a margin. Down the left, a recessed list: Agents, Independence, Accounts & usage, Phone, Notifications, Chrome, Apps, a hairline, then Projects, Appearance, Advanced; “${page.title}” held with the neutral pressed surface (never the accent). On the right, “${page.title}” as the page title, one muted lead line (“${page.lead}”), then: ${WHAT_EACH_SHOWS[page.id]} Each section in the list has a small icon tile. The page is one centred 560px column on a recessed surface: every group a small muted label over one rounded card, rows inside with hairlines between them (from the words’ edge), a footnote under a group where it has one, no rule between groups. Nothing runs under the list; only the page scrolls.`,
  command: `settings.page.${page.id}`,
  requires: `[data-settings-page="${page.id}"] .settings-window__page-title`,
  clipSelector: '.settings-window',
  viewport: VIEWPORT,
  commands: {
    agents_overview: { ...overview(TEAM), engines: ENGINES, defaults: DEFAULTS },
  },
});

const appearanceAdvancedScenario: Scenario = {
  ...pageScenario(SETTINGS_PAGES.find((p) => p.id === 'appearance')!),
  id: 'settings-page-appearance-advanced',
  title: 'Settings — Appearance, More opened',
  looksRightWhen:
    'The Appearance page with More opened: its link now reads Hide, and one row, Chat width (Narrow, Medium, Wide, Narrow chosen), sits under it. No other row moved.',
  afterCommand: [{ click: '[aria-controls="appearance-advanced-body"]' }],
};

export const settingsWindowScenarios: Scenario[] = [
  // No relay in this repo's brand: Account has scenarios of its own (account.ts).
  ...visibleSettingsPages(false).map(pageScenario),
  appearanceAdvancedScenario,
  {
    id: 'settings-page-keyboard',
    title: 'Settings — moving down the section list with the keyboard',
    looksRightWhen:
      'Opened on Agents, then ↓ twice from the list: Accounts & usage is the page shown, held in the list and focused (a neutral ring), with its title on the right.',
    command: 'settings.page.agents',
    requires: '[data-settings-page="accounts"] .settings-window__page-title',
    clipSelector: '.settings-window',
    viewport: VIEWPORT,
    afterCommand: [
      { focus: '[data-settings-nav="agents"]' },
      { key: 'ArrowDown' },
      { key: 'ArrowDown' },
    ],
    commands: {
      agents_overview: { ...overview(TEAM), engines: ENGINES, defaults: DEFAULTS },
    },
  },
  {
    id: 'settings-page-accounts-opencode',
    title: 'Settings — Accounts & usage with OpenCode installed too',
    looksRightWhen:
      'Add a Claude Code account and Add a Codex account, and no Add an OpenCode account: OpenCode keeps no accounts here (its providers are set up in OpenCode).',
    command: 'settings.page.accounts',
    requires: '[data-settings-page="accounts"] [data-add-account]',
    clipSelector: '.settings-window',
    viewport: VIEWPORT,
    commands: {
      agents_overview: {
        ...overview(TEAM),
        engines: [
          ...ENGINES,
          { id: 'opencode', label: 'OpenCode', installed: true, signedIn: true, models: [] },
        ],
        defaults: DEFAULTS,
      },
    },
  },
  {
    id: 'settings-page-narrow',
    title: 'Settings — a narrow window',
    looksRightWhen:
      'At 640 wide the list runs across the top as one row that scrolls sideways, with Independence held; the page fills the width under it. No text clipped, nothing overlapping.',
    command: 'settings.page.independence',
    requires: '[data-settings-page="independence"] .settings-window__page-title',
    clipSelector: '.settings-window',
    viewport: { width: 640, height: 820 },
    commands: {
      agents_overview: { ...overview(TEAM), engines: ENGINES, defaults: DEFAULTS },
    },
  },
];
