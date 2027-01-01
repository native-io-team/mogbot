/**
 * The panel beside a chat: what needs you, what is going on now, what was
 * done. One panel, three plain parts; a part with nothing in it isn't drawn.
 *
 *   [team] Team                                  [panel]
 *          3 working
 *   ----------------------------------------------------
 *   Needs you 5   one open card, two rows, "Show 2 more"
 *   Now 3         one line per agent mid-turn
 *   Done          each agent's latest finished turn today
 *
 * Its scope is the chat it sits beside. On the Chief of Staff's it is the
 * whole team, and a Now line opens that agent's own steps here with a way
 * back. On any other agent's it is that agent: its requests, its running
 * turn step by step, its earlier turns today. In a room it is the member's
 * turn, as before.
 *
 * It opens by itself (`useActivityPanel`) when the chat's running turn takes
 * its first step, and on the Chief's when something new needs the user or an
 * agent starts working; only where it fits beside the chat, never taking
 * focus, and never again once the user closes it, until they open it. While
 * it shows a chat's requests the chat says them in one quiet line
 * (`showsNeeds`). Nothing here is a new stream: a live turn is the agent's
 * own status in the store, a finished one the work kept under its reply, a
 * request the chat's own card.
 *
 * @module components/agents/AgentActivity
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ArrowLeftIcon, CollaboratorsIcon, SidebarIcon } from '@/components/icons';
import { Button } from '../primitives/Button';
import { IconButton } from '../primitives/IconButton';
import {
  plainActivity,
  stopAgent,
  type Agent,
  type AgentMessage,
  type TurnWork,
} from '../../lib/agents';
import { useAgentsSelector } from '../../lib/agentsStore';
import { asCommandError, formatCommandError } from '../../lib/errors';
import { formatDuration } from '../../../packages/companion-protocol/src/work';
import { workSummary } from '../../lib/agentWork';
import {
  agentDone,
  needsNote,
  needsYouCount,
  nowRows,
  teamArrivals,
  teamDone,
  teamLine,
  teamSigns,
  type PanelItem,
} from '../../lib/teamPanel';
import { useOptionalToast } from '../../contexts/ToastContext';
import { AgentKey } from './AgentKey';
import { useLiveStep } from './AgentLiveStep';
import { WorkMenu } from './AgentWorkMenu';
import { FinishedSteps, StepIcon, StepList, useHelper, useTurnChatter } from './AgentWork';
import { TextButton } from '../primitives/TextButton';
import { usePresence } from './useAgentMotion';
import { useLocalStorageFlag } from '../../hooks/useLocalStorageFlag';
import { ActivityNeeds } from './ActivityNeeds';
import { AgentDone, RanOnRecord, SectionHead, TeamDone, TeamNow } from './ActivityRows';
import { approvalKey } from './approvalKeys';
import { usePanelData } from './usePanelData';
import { usePanelSettle } from './usePanelSettle';
import { useTeamSetup } from '../../lib/teamSetup';

/** A finished turn, as the line it is kept under knows it. */
export interface KeptTurn {
  work: TurnWork;
  agent: Agent;
  messageId: string;
  ownerId: string;
}

/** What the panel shows: a turn (whose, and when it began), or its first page. */
export interface ActivityTarget {
  agentId: string;
  startedAt: number;
  /** Opened from under a reply: that turn, whatever runs now. */
  kept?: KeptTurn;
  /** It opened by itself: focus stays where the user was. */
  auto?: boolean;
  /** The panel's first page, no one turn: the team on the Chief's chat, the agent on its own. */
  home?: boolean;
}

/** The panel's first page. */
export const ACTIVITY_HOME: ActivityTarget = { agentId: '', startedAt: 0, home: true };

interface ActivityApi {
  target: ActivityTarget | null;
  /** Opens the panel on a turn (or its first page); the same again closes it. */
  toggle: (target: ActivityTarget) => void;
  /** Moves the open panel: into an agent's steps, and back. Never closes it. */
  show: (target: ActivityTarget) => void;
}

const ActivityContext = createContext<ActivityApi | null>(null);
export const ActivityProvider = ActivityContext.Provider;
/** Null where no panel can open (a card outside a chat). */
export const useActivity = () => useContext(ActivityContext);

export const showsTurn = (target: ActivityTarget | null, agentId: string, startedAt: number) =>
  !target?.home && target?.agentId === agentId && target.startedAt === startedAt;

const sameTarget = (a: ActivityTarget | null, b: ActivityTarget) =>
  b.home ? a?.home === true : showsTurn(a, b.agentId, b.startedAt);

/**
 * Whether the open panel is showing this chat's requests as cards: the team's
 * page on the Chief's chat, an agent's own page on its chat. The chat then
 * says them in one quiet line and puts its review bar away; with the panel
 * closed, or on another agent's steps or a finished turn, both are as ever.
 */
export const showsNeeds = (target: ActivityTarget | null, chat: Pick<Agent, 'isMain'>) =>
  target !== null && !target.kept && (chat.isMain ? target.home === true : true);

/** Whether the panel opens by itself: one choice, for every chat. */
export const ACTIVITY_AUTO_KEY = 'shipstudio.agents.activityAuto';

/** Wider than this the panel sits beside the chat (agents-work.css's container query). */
export const ACTIVITY_DOCK_MIN = 860;

/** The running turn a chat offers to show by itself, and whether there is room. */
export interface AutoActivity {
  /** The chat's running turn once it has a step; null while it only thinks. */
  turn: { agentId: string; startedAt: number } | null;
  /** The panel fits beside the chat (`useFitsBeside`); over it, it never opens itself. */
  fits: boolean;
  /**
   * The Chief's chat (`useTeamArrivals`): changes when something new needs
   * the user or an agent starts working, null while nothing does either. The
   * panel then opens on its first page rather than on one turn.
   */
  team?: string | null;
}

/** The Chief's chat's `team` offer; null in any other chat. */
export function useTeamArrivals(enabled: boolean): string | null {
  const agents = useAgentsSelector((s) => s.agents);
  const live = useMemo(() => (enabled ? teamSigns(agents) : null), [agents, enabled]);
  const [seen, setSeen] = useState<{ live: ReadonlyMap<string, string>; n: number } | null>(null);
  if (live && seen?.live !== live) {
    setSeen({ live, n: (seen?.n ?? 0) + teamArrivals(seen?.live ?? new Map(), live) });
  }
  return live && live.size > 0 ? `team:${seen?.n ?? 0}` : null;
}

/** The first running turn with a step, the longest-running first (a room has several). */
export function autoTurn(agents: Agent[]): AutoActivity['turn'] {
  let first: TurnWork | undefined;
  let whose = '';
  for (const a of agents) {
    const work = a.status.state === 'idle' ? undefined : a.status.work;
    if (!work || work.stepCount === 0) continue;
    if (!first || work.startedAt < first.startedAt) [first, whose] = [work, a.id];
  }
  return first ? { agentId: whose, startedAt: first.startedAt } : null;
}

/** A ref for the chat's dock, and whether the panel fits beside the chat in it. */
export function useFitsBeside(): [(el: HTMLElement | null) => void, boolean] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [fits, setFits] = useState(false);
  // Before paint: a chat opened mid-turn is first drawn with its panel.
  useLayoutEffect(() => {
    if (!el) return;
    const read = () => setFits(el.clientWidth > ACTIVITY_DOCK_MIN);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(read);
    sizes.observe(el);
    return () => sizes.disconnect();
  }, [el]);
  return [setEl, fits];
}

/**
 * The panel's state for one chat. `resetKey` is the conversation shown: a
 * different one closes the panel, or moves it to that chat's running turn.
 * Closing puts focus back where it was.
 *
 * With `auto`, the panel opens by itself when the chat's running turn takes
 * its first step, without taking focus, and only where it fits beside the
 * chat. It is the user's panel: closing it on a turn that opened this way (or
 * on the running one) keeps it closed everywhere, until they open a running
 * turn again from the row or the palette. A turn opened from under a reply is
 * theirs to read: it is never replaced, and closing it changes nothing.
 */
export function useActivityPanel(resetKey: string | null, auto?: AutoActivity) {
  const [wantsAuto, setWantsAuto] = useLocalStorageFlag(ACTIVITY_AUTO_KEY, true);
  const fits = auto?.fits ?? false;
  const team = auto?.team ?? null;
  const offer: ActivityTarget | null =
    fits && wantsAuto ? (team !== null ? ACTIVITY_HOME : (auto?.turn ?? null)) : null;
  const offerKey = offer ? (offer.home ? team : `${offer.agentId}:${offer.startedAt}`) : null;
  const [target, setTarget] = useState<ActivityTarget | null>(null);
  const [key, setKey] = useState(resetKey);
  const [offered, setOffered] = useState<string | null>(null);
  if (key !== resetKey) {
    setKey(resetKey);
    setOffered(offerKey);
    setTarget(offer ? { ...offer, auto: true } : null);
  } else if (offered !== offerKey) {
    setOffered(offerKey);
    if (offer?.home) {
      // Something new on the team: open on it, but never move a panel the
      // user is already reading (an agent's steps, a finished turn).
      if (!target) setTarget({ ...offer, auto: true });
    } else if (offer) {
      if (!target?.kept && !showsTurn(target, offer.agentId, offer.startedAt)) {
        setTarget({ ...offer, auto: true });
      }
    } else if (target?.auto && auto && !fits) {
      // The window narrowed: it would lie over the chat it opened beside.
      setTarget(null);
    }
  }
  const opener = useRef<HTMLElement | null>(null);
  const close = useCallback(() => {
    if (target && !target.kept) setWantsAuto(false);
    setTarget(null);
    if (opener.current?.isConnected) opener.current.focus();
    opener.current = null;
  }, [target, setWantsAuto]);
  const toggle = useCallback(
    (next: ActivityTarget) => {
      if (sameTarget(target, next)) {
        if (!target?.kept) setWantsAuto(false);
        setTarget(null);
        return;
      }
      opener.current = document.activeElement as HTMLElement | null;
      if (!next.kept) setWantsAuto(true);
      setTarget(next);
    },
    [target, setWantsAuto]
  );
  const show = useCallback((next: ActivityTarget) => setTarget(next), []);
  const api = useMemo(() => ({ target, toggle, show }), [target, toggle, show]);
  return { api, target, close };
}

interface ActivityPanelProps {
  target: ActivityTarget;
  /** The chat's lines: where a turn that just ended is found. */
  messages: AgentMessage[];
  /**
   * The chat it sits beside: the Chief's makes it the team's panel, any
   * other agent's its own. Absent (a room): the turn's agent, and no
   * "Needs you", since a room's requests are answered in the room.
   */
  chat?: Agent;
  /** The chat's own Stop, when it offers one for this turn. */
  onStop?: () => void;
  /** What this chat's agent waits on the user for, and the way to its card. */
  needsOk?: { line: string; onReview: () => void };
  /** Opens a chat at one of its lines: a result's card, a failed turn. */
  onOpenMessage?: (agentId: string, messageId: string, conversation?: string) => void;
  /** Opens an agent's chat. */
  onOpenAgent?: (agentId: string) => void;
  onClose: () => void;
  /** Closing: it fades out, then `onExited` takes it away. */
  leaving?: boolean;
  onExited?: () => void;
}

/**
 * The panel in the chat's dock: there while a turn is shown, and for the
 * moment it takes to leave after (`usePresence`; at once with reduced motion).
 */
export function ActivityDock({
  target,
  ...rest
}: Omit<ActivityPanelProps, 'target' | 'leaving' | 'onExited'> & {
  target: ActivityTarget | null;
}) {
  const presence = usePresence(target !== null);
  const [last, setLast] = useState(target);
  if (target && target !== last) setLast(target);
  const shown = target ?? last;
  if (!presence.mounted || !shown) return null;
  return (
    <ActivityPanel
      target={shown}
      leaving={presence.leaving}
      onExited={presence.onExited}
      {...rest}
    />
  );
}

/** How a turn that is over ended, from the line it is kept under (the phone's `turnEnd`). */
function endedWord(line: AgentMessage | undefined): string {
  if (line?.stopped) return 'Stopped';
  if (line?.kind === 'error' || line?.failure) return 'Didn’t finish';
  return 'Finished';
}

const STICK_PX = 24;
const NO_ITEMS: PanelItem[] = [];

export function ActivityPanel({
  target,
  messages,
  chat,
  onStop,
  needsOk,
  onOpenMessage,
  onOpenAgent,
  onClose,
  leaving,
  onExited,
}: ActivityPanelProps) {
  const move = useActivity()?.show;
  const { showToast } = useOptionalToast();
  // Which page: the team (the Chief's first page), one finished turn, or an agent.
  const team = chat?.isMain === true && target.home === true && !target.kept;
  const agentId = target.home && !target.kept ? (chat?.id ?? '') : target.agentId;
  const stored = useHelper(team ? undefined : agentId);
  const agent = team ? null : (stored ?? target.kept?.agent ?? null);
  const own = chat?.id === agentId;
  // Back: from an agent's steps to the team, from a finished turn to the first page.
  const back = chat && move && (target.kept || (chat.isMain && !target.home)) ? move : undefined;

  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const data = usePanelData(team ? null : agentId, own ? messages : undefined, gone);
  const needs = chat && !target.kept ? data.needs : NO_ITEMS;
  // A room's turn is kept in the room's thread, not the member's own chat.
  const lines = team || !chat ? undefined : data.lines[agentId];

  const running =
    !target.kept && stored && stored.status.state !== 'idle' ? stored.status.work : undefined;
  // On a turn: that turn while it runs. On the first page: whatever runs now.
  const live = target.home || running?.startedAt === target.startedAt ? running : undefined;
  // The turn as it last ran: shown until its reply (and kept steps) arrive.
  const [last, setLast] = useState(live);
  if (live && live !== last) setLast(live);
  const turnAt = target.home ? last?.startedAt : target.startedAt;
  const kept = useMemo<KeptTurn | null>(() => {
    if (target.kept) return target.kept;
    if (live || !agent || turnAt === undefined) return null;
    const line = (lines ?? messages).find(
      (m) => m.work?.startedAt === turnAt && m.work.endedAt !== undefined
    );
    return line?.work
      ? { work: line.work, agent, messageId: line.id, ownerId: line.agentId }
      : null;
  }, [target, live, agent, turnAt, lines, messages]);
  const step = useLiveStep({
    agent: agent ?? undefined,
    work: live,
    activity: live ? plainActivity(stored?.status.activity) : null,
  });
  // What it said on the way is the chat's own agent's; a teammate's isn't loaded here.
  const chatter = useTurnChatter().live;
  const said = own || !chat ? chatter : NO_SAID;

  const asideRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const nowEndRef = useRef<HTMLDivElement>(null);
  const atNow = useRef(true);
  const stepCount = live?.stepCount ?? 0;
  // The running step stays in view while the reader hasn't scrolled away from it.
  useLayoutEffect(() => {
    if (atNow.current) nowEndRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [stepCount, said.length]);
  const onScroll = () => {
    const box = scrollRef.current;
    const end = nowEndRef.current;
    if (!box || !end) return;
    const gap = end.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom;
    atNow.current = gap < STICK_PX;
  };
  // Opened by the user: focus is here, so Esc closes it and Tab starts at its
  // header. Opened by itself: focus stays where it was (the message box).
  const quiet = target.auto === true;
  useEffect(() => {
    atNow.current = true;
    if (!quiet) asideRef.current?.focus();
  }, [target.agentId, target.startedAt, target.home, quiet]);

  const everyone = useAgentsSelector((s) => s.agents);
  const working = useMemo(() => (team ? nowRows(everyone) : NO_ROWS), [team, everyone]);
  // How many agents wait on the user: the bell's and the sidebar's own count.
  const teamSetup = useTeamSetup();
  const note = needsNote(needs, team ? needsYouCount(everyone, teamSetup) : 0);
  const done = useMemo(
    () =>
      team ? teamDone(data.agents, data.lines, data.now, new Set(needs.map((i) => i.key))) : [],
    [team, data.agents, data.lines, data.now, needs]
  );
  const turns = useMemo(
    () => (team || target.kept || !lines ? [] : agentDone(lines, data.now)),
    [team, target.kept, lines, data.now]
  );

  // Held for the user's OK: nothing runs, and the last row says what it needs.
  const waiting = Boolean(live && stored?.status.state === 'waiting');
  // A card or a question of its own is open: whatever its last turn did, it
  // is waiting for you, as its sidebar row says. Never "Finished" above it.
  const held = !team && needs.some((i) => i.kind === 'card' || i.kind === 'asks');
  const endLine = kept ? (lines ?? messages).find((m) => m.id === kept.messageId) : undefined;
  const ended = endedWord(endLine);
  const shown = kept?.work ?? (live ? undefined : last);
  // The phone's five: Working, Waiting for you, Finished, Stopped, Didn't finish.
  const status = team
    ? teamLine(working.length)
    : waiting || held
      ? 'Waiting for you'
      : live
        ? `Working · ${formatDuration(step.now - live.startedAt)}`
        : shown
          ? // Said once: on its own page the header has the turn's size; at
            // home that turn is the first row of Done, which says it.
            turns.some((t) => t.work.startedAt === shown.startedAt)
            ? ended
            : `${ended} · ${workSummary(shown).replace(/^Worked /, '')}`
          : target.home
            ? 'Nothing running'
            : ended;
  const name = team ? 'Team' : (agent?.name ?? 'Agent');
  // What the turn on show ran on, only as recorded for that turn: never the
  // agent's settings, which may have changed since.
  const turn = team ? undefined : (live ?? shown);
  const ask = needsOk && (chat ? own : true) ? needsOk : undefined;
  const stop =
    live && agent
      ? own && onStop
        ? onStop
        : chat && !own
          ? () =>
              void stopAgent(agent.id).catch((e) =>
                showToast(formatCommandError(asCommandError(e)), 'error')
              )
          : undefined
      : undefined;
  const openItem = (item: PanelItem) => {
    if (item.kind === 'card' || item.kind === 'result') {
      onOpenMessage?.(item.agent.id, item.message.id, item.message.conversation);
    } else onOpenAgent?.(item.agent.id);
  };
  const canOpen = Boolean(onOpenMessage && onOpenAgent);

  // What is listed, in order: when it changes, what follows closes up once.
  const bodyRef = useRef<HTMLDivElement>(null);
  usePanelSettle(
    bodyRef,
    scrollRef,
    [
      needs.map((i) => i.key).join(','),
      working.map((r) => r.agent.id).join(','),
      done.map((r) => r.message.id).join(','),
      turns.length,
    ].join('|')
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    // A, D and O answer the open card from anywhere in the panel: the card's
    // own keys, sent to the card, so its guard decides as it does in a chat.
    const from = e.target as HTMLElement;
    const card = asideRef.current?.querySelector<HTMLElement>('[data-open-card]');
    if (!card || from.closest('[data-keys]')) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat) return;
    if (from.closest('input, textarea, select, [contenteditable="true"]')) return;
    const letter = e.key.toLowerCase();
    const button = card.querySelector<HTMLElement>(
      letter === 'o' ? '[data-open]' : letter === 'a' ? '[data-looks-good]' : '[data-none]'
    );
    if (button) {
      e.preventDefault();
      e.stopPropagation();
      button.click();
      return;
    }
    const row = card.querySelector<HTMLElement>('[data-keys]');
    if (!row || !approvalKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
    row.focus();
    row.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, bubbles: true }));
  };

  const timeline =
    live && agent ? (
      live.stepCount === 0 && !step.current && said.length === 0 && !waiting ? (
        <p className="agent-work__files">No steps yet. They appear here as it works.</p>
      ) : (
        <StepList
          key={`${agent.id}-${live.startedAt}`}
          work={live}
          agent={agent}
          // Every step so far: no line beside the list is saying the newest.
          live={{ activity: null, current: step.current, waiting }}
          said={said}
          after={
            waiting && (
              <li className="agent-work__step" data-waiting>
                <StepIcon kind="approval" waiting />
                <span className="agent-work__label" title={ask?.line}>
                  {ask?.line ?? 'Waiting for your OK'}
                </span>
                {/* With its card open above, there is nowhere else to send them. */}
                {ask && needs.length === 0 && (
                  <TextButton tabIndex={0} variant="strong" onClick={ask.onReview}>
                    Review
                  </TextButton>
                )}
              </li>
            )
          }
        />
      )
    ) : null;
  // One finished turn, on a page of its own: opened from under a reply, or a
  // room's turn that ended (a room has no first page to fold it into).
  const turnPage = Boolean(target.kept) || !chat;
  // A turn that ended a moment ago, before its reply arrived to keep it.
  const justEnded = !live && !kept && shown && agent ? shown : null;
  const empty =
    !team && !turnPage && needs.length === 0 && !timeline && !justEnded && turns.length === 0;

  return (
    <aside
      ref={asideRef}
      className="agent-activity"
      aria-label={team ? 'Team' : `What ${name} is doing`}
      tabIndex={-1}
      data-scope={team ? 'team' : 'agent'}
      data-leaving={leaving || undefined}
      aria-hidden={leaving || undefined}
      // Its exit is a transition, so one interrupted turns back from where it
      // is. Its end is a nicety: `usePresence` takes it away without it too.
      onTransitionEnd={(e) => {
        if (leaving && e.target === e.currentTarget && e.propertyName === 'opacity') onExited?.();
      }}
      onKeyDown={onKeyDown}
    >
      <header className="agent-activity__head">
        {back && (
          <IconButton
            tabIndex={0}
            variant="ghost"
            size="compact"
            className="agent-activity__back"
            icon={<ArrowLeftIcon size={14} />}
            onClick={() => back(ACTIVITY_HOME)}
            aria-label={chat?.isMain ? 'Back to the team' : `Back to ${chat?.name ?? 'the agent'}`}
            title="Back"
          />
        )}
        {team ? (
          <span className="agent-activity__scope" aria-hidden>
            <CollaboratorsIcon size={14} />
          </span>
        ) : (
          agent && <AgentKey id={agent.id} name={agent.name} color={agent.color} size="sm" />
        )}
        <div className="agent-activity__title">
          <h3>{name}</h3>
          {/* The clock ticks every second: read when asked, never announced. */}
          <p aria-live="off">
            {(live || (team && working.length > 0)) && (
              <span className="activity-breath" aria-hidden="true" />
            )}
            {status}
          </p>
        </div>
        {live && agent && <WorkMenu agent={agent} />}
        {stop && (
          <Button tabIndex={0} variant="secondary" size="compact" onClick={stop}>
            Stop
          </Button>
        )}
        <IconButton
          tabIndex={0}
          variant="ghost"
          size="compact"
          className="agent-activity__close"
          icon={<SidebarIcon size={14} />}
          onClick={onClose}
          aria-label="Close"
          title="Close (Esc)"
        />
      </header>
      {/* Scrolls, so the keyboard must reach it: focusable, named, with a ring. */}
      <div
        className="agent-activity__scroll"
        ref={scrollRef}
        onScroll={onScroll}
        tabIndex={0}
        role="region"
        aria-label={team ? 'The team now' : live ? `${name}’s steps so far` : `What ${name} did`}
      >
        <div className="agent-activity__body" ref={bodyRef}>
          {/* Only a panel with nothing else in it says so. */}
          {team && needs.length === 0 && working.length === 0 && done.length === 0 && (
            <p className="activity-quiet">All quiet. Nothing needs you, and nobody is working.</p>
          )}
          <ActivityNeeds
            items={needs}
            team={team}
            note={note}
            now={data.now}
            onGone={(key) => setGone((was) => new Set([...was, key]))}
            onOpen={canOpen ? openItem : undefined}
          />
          {team ? (
            <>
              <TeamNow
                rows={working}
                onDrill={
                  move
                    ? (row) => move({ agentId: row.agent.id, startedAt: row.since ?? 0 })
                    : undefined
                }
              />
              <TeamDone
                rows={done}
                onOpen={
                  onOpenMessage
                    ? (row) => onOpenMessage(row.agent.id, row.message.id, row.message.conversation)
                    : undefined
                }
              />
            </>
          ) : turnPage ? (
            <div className="activity-timeline agent-work">
              <RanOnRecord work={turn} />
              {timeline ??
                (kept ? (
                  <FinishedSteps {...kept} />
                ) : justEnded && agent ? (
                  <StepList work={justEnded} agent={agent} />
                ) : (
                  <p className="agent-work__files">Its steps are no longer kept.</p>
                ))}
            </div>
          ) : (
            <>
              {(timeline || justEnded) && agent && (
                <section aria-label={live ? 'Working now' : 'Just finished'}>
                  <SectionHead
                    label="Now"
                    right={
                      (live ?? justEnded)!.stepCount > 0
                        ? `${(live ?? justEnded)!.stepCount} ${(live ?? justEnded)!.stepCount === 1 ? 'step' : 'steps'}`
                        : undefined
                    }
                  />
                  <div className="activity-timeline agent-work">
                    <RanOnRecord work={live ?? justEnded} />
                    {timeline ?? <StepList work={justEnded!} agent={agent} />}
                  </div>
                  <div ref={nowEndRef} />
                </section>
              )}
              {agent && <AgentDone rows={turns} agent={agent} open={live ? undefined : turnAt} />}
              {empty && (
                <p className="activity-quiet">
                  Nothing to show yet. Its steps appear here as it works.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </aside>
  );
}

const NO_SAID: AgentMessage[] = [];
const NO_ROWS: ReturnType<typeof nowRows> = [];
