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
    id: 'agents-desk-status',
    title: 'Agents — status row: Auto · At my desk',
    looksRightWhen:
      'At the top of the sidebar, above Catch up, one compact row: a small filled grey dot, “Auto · At my desk”, and a quiet chevron at the right edge. It sits on the rows’ gutter, lines up with Catch up’s tile, and uses no accent colour.',
    requires: '.desk-status__row',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-desk-status-menu',
    title: 'Agents — status menu open: At my desk, Away, Auto, Rules…',
    looksRightWhen:
      'The row reads “Auto · At my desk”. A menu under it: “At my desk”, “Away”, then “Auto” with “Away when locked or idle 10 min · now At my desk” in small grey under it and a tick on the right (Auto is the pick), a divider, then “Rules…”. Neutral, no accent fill.',
    requires: '.desk-status__row',
    openSelector: AGENTS_TAB,
    steps: [{ click: '.desk-status__row' }],
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-desk-status-auto-away-menu',
    title: 'Agents — status menu: Auto picked, Away for now',
    looksRightWhen:
      'The row reads “Auto · Away” with a hollow ring. The menu ticks Auto, its grey line ending “· now Away”; Rules… last.',
    requires: '.desk-status__row',
    openSelector: AGENTS_TAB,
    steps: [{ click: '.desk-status__row' }],
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: AUTO_AWAY },
  },
  {
    id: 'agents-desk-status-away',
    title: 'Agents — status row: Away until 18:30, picked by hand',
    looksRightWhen:
      'The status row reads a hollow grey ring, “Away”, then “Until 18:30” in grey, then the chevron. Nothing else in the sidebar moves.',
    requires: '.desk-status__row',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: AWAY_PICKED },
  },
  {
    id: 'agents-desk-status-away-menu',
    title: 'Agents — status menu with Away picked',
    looksRightWhen: 'The menu ticks “Away”; Auto keeps its grey line; Rules… last.',
    requires: '.desk-status__row',
    openSelector: AGENTS_TAB,
    steps: [{ click: '.desk-status__row' }],
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: AWAY_PICKED },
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
