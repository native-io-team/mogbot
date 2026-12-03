/**
 * At my desk / Away (`agents::presence`, direction B): the status row at the
 * top of the Agents sidebar, its menu, and Settings → Status.
 */
import type { Scenario } from '../types';
import { AGENTS_TAB, overview, TEAM } from './agents';

const RULES = {
  desk: { screen: false, holdBanners: true, welcomeBack: true, runQueue: true, keepBatch: true },
  away: { screen: true, holdBanners: true, welcomeBack: true, runQueue: true, keepBatch: true },
};

export const DESK_AUTO = {
  mode: 'auto',
  idleMinutes: 10,
  ...RULES,
  setAt: 0,
  status: 'desk',
  since: Date.now() - 40 * 60 * 1000,
};

/** Away until 18:30 today, picked by hand. */
const AWAY_UNTIL = (() => {
  const t = new Date();
  t.setHours(18, 30, 0, 0);
  return t.getTime();
})();

const AWAY_PICKED = {
  ...DESK_AUTO,
  mode: 'away',
  until: AWAY_UNTIL,
  status: 'away',
};

/** At my desk, picked by hand: Auto off, held until changed. */
const DESK_PICKED = { ...DESK_AUTO, mode: 'desk', status: 'desk' };

/** Auto picked, and the screen locked or idle: Away for now. */
const AUTO_AWAY = { ...DESK_AUTO, status: 'away' };

const setDesk = (args: Record<string, unknown>) => {
  const change = (args.change ?? {}) as Record<string, unknown>;
  const mode = (change.mode as string) ?? 'auto';
  return { ...DESK_AUTO, ...change, mode, status: mode === 'away' ? 'away' : 'desk' };
};

const base = {
  agents_overview: overview(TEAM),
  agents_set_desk_status: setDesk,
};

export const agentsDeskStatusScenarios: Scenario[] = [
  {
    id: 'agents-top-group',
    title: 'Agents — top group at rest: Catch up and Status in one box',
    looksRightWhen:
      'Under the search, one box with a hairline border and rounded corners holding two rows: “Catch up” with a small outlined “1 needs you” chip at the right, then “Status” with a grey dot, “Auto · At my desk” and a chevron at the right. No fill at rest.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-top-group-hover',
    title: 'Agents — top group, pointer on Catch up',
    looksRightWhen:
      'The Catch up row has a soft fill that sits 4px inside the box on every side; it never touches the box’s border. Status stays unfilled.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    pointAt: '.top-group > .top-group__row',
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-top-group-hover-zoom',
    title: 'Agents — top group hover, close up',
    looksRightWhen:
      'Close up: a clear gap between the hover fill and the box’s border on all sides.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    pointAt: '.top-group > .top-group__row',
    clipSelector: '.top-group',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-desk-status',
    title: 'Agents — status row: Auto · At my desk',
    looksRightWhen:
      'At the top of the sidebar, above Catch up, one compact row: a small filled grey dot, “Auto · At my desk”, and a quiet chevron at the right edge. It sits on the rows’ gutter, lines up with Catch up’s tile, and uses no accent colour.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-desk-status-menu',
    title: 'Agents — status menu open: At my desk, Away, Auto, Rules…',
    looksRightWhen:
      'The row reads “Auto · At my desk”. A menu under it: “At my desk”, “Away”, then “Auto” with “Away when locked or idle 10 min · now At my desk” in small grey under it and a tick on the right (Auto is the pick), a divider, then “Rules…”. Neutral, no accent fill.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    steps: [{ click: '.top-group [aria-label^="Status: "]' }],
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-desk-status-auto-away-menu',
    title: 'Agents — status menu: Auto picked, Away for now',
    looksRightWhen:
      'The row reads “Auto · Away” with a hollow ring. The menu ticks Auto, its grey line ending “· now Away”; Rules… last.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    steps: [{ click: '.top-group [aria-label^="Status: "]' }],
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: AUTO_AWAY },
  },
  {
    id: 'agents-desk-status-away',
    title: 'Agents — status row: Away until 18:30, picked by hand',
    looksRightWhen:
      'The status row reads a hollow grey ring, “Away”, then “Until 18:30” in grey, then the chevron. Nothing else in the sidebar moves.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: AWAY_PICKED },
  },
  {
    id: 'agents-desk-status-away-menu',
    title: 'Agents — status menu with Away picked',
    looksRightWhen: 'The menu ticks “Away”; Auto keeps its grey line; Rules… last.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    steps: [{ click: '.top-group [aria-label^="Status: "]' }],
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: AWAY_PICKED },
  },
  {
    id: 'agents-desk-status-desk',
    title: 'Agents — status row: At my desk, picked by hand (Auto off)',
    looksRightWhen:
      'The status row reads the same at-desk dot as Auto · At my desk and “At my desk”, with no “Auto ·” before it and no grey line after, then the chevron.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_PICKED },
  },
  {
    id: 'agents-desk-status-desk-menu',
    title: 'Agents — status menu with At my desk picked',
    looksRightWhen: 'The menu ticks “At my desk”; Away and Auto unticked; Rules… last.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    steps: [{ click: '.top-group [aria-label^="Status: "]' }],
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_PICKED },
  },
  {
    id: 'settings-desk-status',
    title: 'Settings — Status: the rules at the desk and away',
    looksRightWhen:
      'Settings → Status. “At my desk”: Open visible windows and Take focus each say Locked in grey; Welcome me back with a review queue on (“Chief serves one item at a time.”); Ping me for messages OFF (“Off holds them for your return.”). “Auto switch”: Auto switch on, its line saying idle 10 min; Idle time “10 min ›” with a chevron. “When you’re away”: Use my screen and Chrome on, Hold messages to me, no pings on, Run queued screen work on, Keep the batch for my return on, Ask before spending or sending Locked (“Always on. The floor.”).',
    command: 'settings.page.status',
    requires: '.desk-rules',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
];
