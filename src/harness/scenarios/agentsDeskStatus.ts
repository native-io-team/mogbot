/**
 * At my desk / Away (`agents::presence`, direction B): the status row at the
 * top of the Agents sidebar, its menu, and Settings → Status.
 */
import type { Scenario } from '../types';
import { AGENTS_TAB, agent, overview, status, TEAM } from './agents';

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

const setDesk = (args: Record<string, unknown>) => {
  const change = (args.change ?? {}) as Record<string, unknown>;
  const mode = (change.mode as string) ?? 'auto';
  return { ...DESK_AUTO, ...change, mode, status: mode === 'away' ? 'away' : 'desk' };
};

const waitingAgents = (count: number) =>
  Array.from({ length: Math.max(count, TEAM.length) }, (_, index) => {
    const member = TEAM[index];
    if (member) {
      return {
        ...member,
        status: index < count ? status('waiting', 'Waiting for your OK') : status('idle'),
      };
    }
    return agent(`waiting-${index}`, `Agent ${index + 1}`, {
      status: status('waiting', 'Waiting for your OK'),
    });
  });

const LONG_DESK = (() => {
  const until = new Date();
  until.setHours(11, 30, 0, 0);
  return { ...DESK_PICKED, until: until.getTime() };
})();

const base = {
  agents_overview: overview(waitingAgents(5)),
  agents_set_desk_status: setDesk,
};

export const agentsDeskStatusScenarios: Scenario[] = [
  {
    id: 'agents-sidebar-top-default',
    title: 'Agents — refined top group: 5 need you, Auto',
    looksRightWhen:
      'At 260px, Agents/Projects, Search and the borderless filled group share one 8px gutter and two exact 12px vertical gaps. The group has a 12px outer radius, 4px inset and two equal 30px rows. Labels and values use the same quiet 11px medium style; the 22px amber count and 14px chevron share one right edge. Auto has a blue dot.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    sameColumn: ['.mode-toggle-row', '.agents-top-search', '.top-group'],
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-sidebar-top-hover-catch-up',
    title: 'Agents — refined top group: Catch up hover',
    looksRightWhen:
      'Only the Catch up row gains a quiet 8px-radius hover fill inside the group’s even 4px inset. Status remains transparent on the shared surface.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    pointAt: '.top-group > .top-group__row',
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-sidebar-top-hover-status',
    title: 'Agents — refined top group: Status hover',
    looksRightWhen:
      'Only the Status row gains a quiet 8px-radius hover fill. The blue Auto dot, status copy and chevron stay aligned on one baseline.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    pointAt: '.top-group .desk-status .top-group__row',
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-sidebar-top-current',
    title: 'Agents — refined top group: Catch up current',
    looksRightWhen:
      'Catch up keeps the same quiet 8px-radius row fill while its page is current. Status stays transparent; there is no divider or group outline.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    steps: [{ click: '.top-group > .top-group__row' }],
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-sidebar-top-clear',
    title: 'Agents — refined top group: All clear',
    looksRightWhen:
      'Catch up reads “All clear” at the shared right edge in quiet secondary text. No amber remains and the group geometry does not move.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: {
      ...base,
      agents_overview: overview(waitingAgents(0)),
      agents_desk_status: DESK_AUTO,
    },
  },
  {
    id: 'agents-sidebar-top-12',
    title: 'Agents — refined top group: 12 need you',
    looksRightWhen:
      'The 22px borderless amber tag reads “12 need you” without shifting the group or clipping at the 260px default.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: {
      ...base,
      agents_overview: overview(waitingAgents(12)),
      agents_desk_status: DESK_AUTO,
    },
  },
  {
    id: 'agents-sidebar-top-99',
    title: 'Agents — refined top group: 99+ need you',
    looksRightWhen:
      'The compact amber tag reads “99+ need you” without clipping or moving the shared right edge.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: {
      ...base,
      agents_overview: overview(waitingAgents(100)),
      agents_desk_status: DESK_AUTO,
    },
  },
  {
    id: 'agents-sidebar-top-away',
    title: 'Agents — refined top group: Away',
    looksRightWhen:
      'Status reads “Away · Until 18:30” with the real amber presence dot. Copy ellipsizes before the unchanged 14px chevron if needed.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: AWAY_PICKED },
  },
  {
    id: 'agents-sidebar-top-desk',
    title: 'Agents — refined top group: At my desk',
    looksRightWhen:
      'Status reads “At my desk” with the real green presence dot. The value and label share a baseline and the chevron keeps the count’s right edge.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_PICKED },
  },
  {
    id: 'agents-sidebar-top-auto',
    title: 'Agents — refined top group: Auto',
    looksRightWhen:
      'Status reads “Auto · At my desk” with the real blue Auto dot; no grey or agent-accent presence mark remains.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-sidebar-top-long',
    title: 'Agents — refined top group: long status value',
    looksRightWhen:
      'At a narrower expanded sidebar, the green dot and “At my desk Until 11:30” stay on one baseline. The status copy truncates before the 14px chevron rather than moving it.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    steps: [
      { focus: '[aria-label="Resize Project Sidebar"]' },
      ...Array.from({ length: 5 }, () => ({ key: 'ArrowLeft' })),
    ],
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: LONG_DESK },
  },
  {
    id: 'agents-sidebar-top-minimum',
    title: 'Agents — refined top group: 150px minimum',
    looksRightWhen:
      'At the 150px resizer floor the amber tag draws only “5” while retaining its full accessible label. Status copy ellipsizes before the chevron; all three controls keep the 8px gutter and 12px vertical rhythm.',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    steps: [
      { focus: '[aria-label="Resize Project Sidebar"]' },
      ...Array.from({ length: 11 }, () => ({ key: 'ArrowLeft' })),
    ],
    clipSelector: '.workspace-sidebar',
    sameColumn: ['.mode-toggle-row', '.agents-top-search', '.top-group'],
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-sidebar-top-menu',
    title: 'Agents — refined top group: Status menu open',
    looksRightWhen:
      'Status has its interaction fill and the unchanged menu opens beneath it: At my desk, Away, Auto with its detail and tick, divider, then Rules….',
    requires: '.top-group',
    openSelector: AGENTS_TAB,
    steps: [{ click: '.top-group [aria-label^="Status: "]' }],
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
  },
  {
    id: 'agents-sidebar-top-collapsed',
    title: 'Agents — refined top group: collapsed rail unchanged',
    looksRightWhen:
      'The collapsed rail keeps its existing stacked Agents/Projects icons, Search icon, neutral status control and Catch up tile. No expanded-group styling leaks into it.',
    requires: '.workspace-sidebar.is-hidden',
    openSelector: AGENTS_TAB,
    steps: [{ click: '[aria-label="Hide sidebar"]' }],
    clipSelector: '.workspace-sidebar',
    commands: { ...base, agents_desk_status: DESK_AUTO },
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
