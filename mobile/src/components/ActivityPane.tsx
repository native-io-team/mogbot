/**
 * Activity: what needs you, what is going on now, what was done (the desk's
 * panel beside a chat, `AgentActivity.tsx`). One pane, three plain parts, in
 * that order; a part with nothing in it isn't drawn.
 *
 *   Needs you 1   the chat's own card, answered right here
 *   Now           11 steps · Claude Code · Opus
 *                 steps, oldest first, the newest last
 *   Done          › Joystick fits a phone · 4 min      10:40 PM
 *
 * It is drawn in three places: a chat's Activity page (`ChatPages`), the
 * right-hand pane of an unfolded screen (`app/(tabs)/agents`), and the sheet
 * (`app/activity.tsx`, for a room and for links). Its scope is the chat it
 * sits beside: on the Chief of Staff's it is the whole team, one row per
 * agent at work, and a row opens that agent's steps here with a way back;
 * on any other agent's it is that agent.
 *
 * Nothing here is a new stream or a new way to answer. A live turn is the
 * agent's own status in the store, a finished one the work kept under its
 * reply, and a request is the chat's own card (`MessageRow`), answered
 * through the same call, so the Mac's one-answer gate decides as anywhere.
 * While a turn runs it follows the newest step unless you scroll up.
 */

import {
  DONE_ROWS,
  EARLIER_TODAY,
  NOTHING_TO_SHOW_YET,
  STEPS_NOT_KEPT,
  TEAM_QUIET,
  agentDone,
  capped,
  formatWorked,
  needsOkLine,
  needsLayout,
  nowRows,
  showMore,
  quietLine,
  ranOnLine,
  teamDone,
  teamLine,
  turnRow,
  turnSideLines,
  workingCount,
  type Agent,
  type AgentMessage,
  type TurnWork,
} from '@shipstudio/companion-protocol';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import { activityStatus, runningWork, turnEnd, waitingForYou } from '../lib/activity';
import {
  chatsToRead,
  needText,
  needsCount,
  paneNeeds,
  type NeedItem,
} from '../lib/activityPane';
import { formatClock, subtitle } from '../lib/agents';
import { makeStyles, useColors } from '../lib/appearance';
import type { PaneTurn } from '../lib/chatPages';
import { haptic } from '../lib/haptics';
import { useLinkLive } from '../lib/linkLive';
import { useReduceMotion } from '../lib/moving';
import { AHEAD, loadLatest } from '../lib/session';
import { useApp } from '../lib/store';
import { fonts, iconSize, keySize, PRESSED, space } from '../lib/theme';
import { useClock, useClockText } from '../lib/useClock';
import { AgentKey } from './AgentKey';
import { MessageRow } from './chat';
import { Button, Dot, Icon, IconButton, T } from './ui';
import { FinishedSteps, TurnSteps, useStopTurn } from './work';

const NO_AGENTS: Agent[] = [];
const NO_LINES: AgentMessage[] = [];
/** Within this of the running step counts as following it. */
const STICK = 32;
/** A comfortable touch target. */
const TARGET = 44;
const noop = () => {};

export interface ActivityPaneProps {
  /** The chat it sits beside: the Chief's makes it the team's, any other agent's its own. */
  agentId: string;
  /** The store key of that chat's lines (a conversation); the agent's first chat without one. */
  chatKey?: string | null;
  /** Opened on one turn (the live row, "Worked …"): that agent, that turn shown open. */
  turn?: PaneTurn | null;
  /** Its own header: name, status, Stop. Off on a chat's page, whose header says them. */
  header?: boolean;
  /** The sheet's ×. */
  onClose?: () => void;
  /** Room under the last row (the home indicator, a composer over it). */
  bottom?: number;
  /** "Review": to the waiting card in the chat, where this pane has no card to show. */
  onReview?: (agentId: string) => void;
}

/** The cards waiting in a chat's Activity, for the page's count (`ChatPages`). */
export function useActivityCount(agentId: string, chatKey?: string | null): number {
  return needsCount(usePaneNeeds(agentId, chatKey));
}

function usePaneNeeds(agentId: string, chatKey?: string | null, scope?: string | null) {
  const agents = useApp((s) => s.overview?.agents ?? NO_AGENTS);
  const chats = useApp((s) => s.chats);
  const setup = useApp((s) => s.teamSetup);
  const isMain = agents.find((a) => a.id === agentId)?.isMain === true;
  // The Chief's is the team's; `scope` narrows it to the agent drilled into.
  const of = scope === undefined ? (isMain ? null : agentId) : scope;
  return useMemo(
    () => paneNeeds(agents, chats, of, setup, { agentId, key: chatKey ?? null }),
    [agents, chats, of, setup, agentId, chatKey]
  );
}

export function ActivityPane({
  agentId,
  chatKey,
  turn,
  header = false,
  onClose,
  bottom = 0,
  onReview,
}: ActivityPaneProps) {
  const agents = useApp((s) => s.overview?.agents ?? NO_AGENTS);
  const agent = agents.find((a) => a.id === agentId);
  // Where it was taken: into an agent's steps, or onto one turn. Null is its first page.
  const turnKey = turn ? `${turn.agentId}:${turn.startedAt}` : '';
  const [nav, setNav] = useState<{ agentId: string; open?: number } | null>(
    turn ? { agentId: turn.agentId, open: turn.startedAt } : null
  );
  const [forTurn, setForTurn] = useState(turnKey);
  if (turnKey !== forTurn) {
    setForTurn(turnKey);
    setNav(turn ? { agentId: turn.agentId, open: turn.startedAt } : null);
  }
  if (!agent) return null;
  const team = agent.isMain === true && nav === null;
  const subject = team ? undefined : (agents.find((a) => a.id === (nav?.agentId ?? agentId)) ?? agent);
  // Back: from an agent's steps to the team.
  const back = agent.isMain && !team ? () => setNav(null) : undefined;
  if (team || !subject) {
    return (
      <TeamView
        chief={agent}
        chatKey={chatKey}
        header={header}
        onClose={onClose}
        bottom={bottom}
        onDrill={(id) => {
          haptic.select();
          setNav({ agentId: id });
        }}
      />
    );
  }
  return (
    <AgentView
      // A different agent or turn starts from the running step again.
      key={`${subject.id}:${nav?.open ?? ''}`}
      subject={subject}
      chatKey={subject.id === agentId ? chatKey : null}
      open={nav?.open}
      header={header || !!back}
      back={back}
      backLabel="Back to the team"
      onClose={onClose}
      bottom={bottom}
      onReview={subject.id === agentId ? onReview : undefined}
    />
  );
}

/** "Needs you 2", "Now", "Done": one quiet header, an optional count, an optional right side. */
function SectionHead({
  label,
  count,
  right,
  children,
}: {
  label: string;
  count?: number;
  right?: string | null;
  children?: ReactNode;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.sectionHead}>
      <T variant="subhead" color={colors.textStrong} accessibilityRole="header">
        {label}
      </T>
      {count !== undefined && (
        <T variant="small" color={colors.textMuted} style={styles.count}>
          {count}
        </T>
      )}
      <T
        variant="caption"
        color={colors.textMuted}
        numberOfLines={1}
        style={styles.sectionRight}
        testID={right ? `activity-${label.toLowerCase()}-right` : undefined}
      >
        {right ?? ''}
      </T>
      {children}
    </View>
  );
}

/** The pane's own header: a way back, whose it is, its status, Stop, ×. */
function PaneHead({
  agent,
  name,
  status,
  held = false,
  working = false,
  back,
  backLabel,
  stop,
  onClose,
}: {
  /** Absent on the team's page. */
  agent?: Agent;
  name: string;
  status: string;
  held?: boolean;
  working?: boolean;
  back?: () => void;
  backLabel?: string;
  stop?: { busy: boolean; stop: () => void };
  onClose?: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.head}>
      {back && (
        <IconButton
          name="chevron.left"
          label={backLabel ?? 'Back'}
          size={iconSize.body}
          fallback="‹"
          onPress={back}
        />
      )}
      {agent ? (
        <AgentKey
          id={agent.id}
          name={agent.name}
          color={agent.color}
          state={working ? 'working' : 'idle'}
          size={keySize.md}
        />
      ) : (
        <View style={styles.teamMark}>
          <Icon name="person.2" size={iconSize.body} color={colors.textSecondary} />
        </View>
      )}
      <View style={styles.title}>
        <T variant="subhead" color={colors.textStrong} numberOfLines={1} accessibilityRole="header">
          {name}
        </T>
        {/* The clock ticks every second: read when asked, never announced. */}
        <T
          variant="small"
          color={held ? colors.textPrimary : colors.textMuted}
          numberOfLines={1}
          style={styles.count}
          testID="activity-status"
        >
          {status}
        </T>
      </View>
      {stop && <StopButton stop={stop} />}
      {onClose && (
        <IconButton
          name="xmark"
          label="Close"
          size={iconSize.body}
          fallback="×"
          onPress={onClose}
        />
      )}
    </View>
  );
}

function StopButton({ stop }: { stop: { busy: boolean; stop: () => void } }) {
  return (
    <Button
      title="Stop"
      variant="outline"
      size="compact"
      busy={stop.busy}
      accessibilityHint="Stops what it’s doing"
      onPress={() => {
        haptic.select();
        stop.stop();
      }}
    />
  );
}

/** What waits, as the chat's own cards; without a card here, one line and the way to it. */
function Needs({
  items,
  named,
  onError,
  onReview,
}: {
  items: NeedItem[];
  /** The team's pane names whose each is; an agent's own doesn't. */
  named: boolean;
  onError: (text: string) => void;
  onReview?: (agentId: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  // The desk's layout (`ActivityNeeds`): one card open with its real answers,
  // the rest one line each (a line opens as the card), then "Show N more".
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const count = needsCount(items);
  const { open, rows, more } = needsLayout(items, openKey, all);
  if (!open) return null;
  const who = (item: NeedItem) =>
    named && (
      <View style={styles.who}>
        <AgentKey
          id={item.agent.id}
          name={item.agent.name}
          color={item.agent.color}
          size={keySize.xs}
        />
        <T variant="caption" color={colors.textMuted} numberOfLines={1}>
          {item.agent.name}
        </T>
      </View>
    );
  return (
    <View style={styles.section} testID="activity-needs">
      <SectionHead label="Needs you" count={count > 0 ? count : undefined} />
      <View key={open.key} style={styles.need} testID="activity-need-open">
        {who(open)}
        {open.kind === 'card' ? (
          <MessageRow
            message={open.message}
            agent={open.agent}
            queued={false}
            onError={onError}
            onLongPress={noop}
          />
        ) : (
          <View style={styles.openRow}>
            <View style={styles.lead}>
              <Dot color={colors.accentWarning} />
            </View>
            <T variant="small" color={colors.textStrong} style={styles.grow}>
              {open.text}
            </T>
            <Button
              title={onReview ? 'Review' : 'Open chat'}
              variant="outline"
              size="compact"
              accessibilityHint={
                onReview ? 'Goes to the card in the chat' : `Opens ${open.agent.name}’s chat`
              }
              onPress={() => {
                if (onReview) onReview(open.agent.id);
                else router.push({ pathname: '/chat/[id]', params: { id: open.agent.id } });
              }}
            />
          </View>
        )}
      </View>
      {rows.map((item) => {
        const text = needText(item);
        return (
          <Pressable
            key={item.key}
            onPress={() => setOpenKey(item.key)}
            accessibilityRole="button"
            accessibilityLabel={named ? `${item.agent.name}: ${text}` : text}
            accessibilityHint="Opens it here"
            style={({ pressed }) => [styles.doneRow, pressed && PRESSED]}
            testID={`activity-need-${item.key}`}
          >
            <View style={styles.lead}>
              {named ? (
                <AgentKey
                  id={item.agent.id}
                  name={item.agent.name}
                  color={item.agent.color}
                  size={keySize.xs}
                />
              ) : (
                <Dot color={colors.accentWarning} />
              )}
            </View>
            {named && (
              <T variant="small" color={colors.textStrong} numberOfLines={1} style={styles.name}>
                {item.agent.name}
              </T>
            )}
            <T variant="small" color={colors.textSecondary} numberOfLines={1} style={styles.grow}>
              {text}
            </T>
            <Icon name="chevron.right" size={iconSize.inline} color={colors.textMuted} />
          </Pressable>
        );
      })}
      {more > 0 && <MoreRow label={showMore(more)} onPress={() => setAll(true)} />}
    </View>
  );
}

/** One finished turn: a row that opens its steps in place. */
function DoneTurn({
  agent,
  message,
  work,
  words,
  bad,
  open,
  onToggle,
  said,
  onError,
}: {
  agent: Agent;
  message: AgentMessage;
  work: TurnWork;
  /** "Links check · 2 min", "QA 2 · Links check · 2 min". */
  words: string;
  bad: boolean;
  open: boolean;
  onToggle: () => void;
  said?: AgentMessage[];
  onError: (text: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const ended = work.endedAt ?? message.ts;
  const ranOn = open ? ranOnLine(work) : null;
  return (
    <View>
      <Pressable
        onPress={() => {
          haptic.select();
          onToggle();
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${bad ? 'Didn’t finish. ' : ''}${words}, ${formatClock(ended)}`}
        accessibilityHint={open ? 'Hides its steps' : 'Shows its steps'}
        style={({ pressed }) => [styles.doneRow, pressed && PRESSED]}
        testID={`activity-done-${message.id}`}
      >
        <View style={styles.lead}>
          <Icon
            name={bad ? 'exclamationmark.triangle' : open ? 'chevron.down' : 'chevron.right'}
            size={iconSize.inline}
            color={bad ? colors.accentErrorLight : colors.textMuted}
            fallback={<T color={colors.textMuted}>›</T>}
          />
        </View>
        <T variant="small" color={colors.textPrimary} numberOfLines={1} style={styles.grow}>
          {words}
        </T>
        <T variant="caption" color={colors.textMuted} style={styles.count}>
          {formatClock(ended)}
        </T>
      </Pressable>
      {open && (
        <View style={styles.doneSteps}>
          {ranOn && (
            <T variant="caption" color={colors.textMuted} numberOfLines={1}>
              Ran on {ranOn}
            </T>
          )}
          <FinishedSteps agent={agent} message={message} work={work} said={said} onError={onError} />
        </View>
      )}
    </View>
  );
}

/** "Earlier today ›": what a capped Done holds back. */
function MoreRow({ onPress, label = EARLIER_TODAY }: { onPress: () => void; label?: string }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [styles.doneRow, pressed && PRESSED]}
    >
      <View style={styles.lead} />
      <T variant="small" color={colors.textMuted}>
        {label}
      </T>
      <Icon name="chevron.right" size={iconSize.inline} color={colors.textMuted} />
    </Pressable>
  );
}

function useOpenSet(first?: string) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(first ? [first] : []));
  const toggle = useCallback(
    (id: string) =>
      setOpen((was) => {
        const next = new Set(was);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    []
  );
  return [open, toggle] as const;
}

/** One agent: its requests, its running turn step by step, its turns finished today. */
function AgentView({
  subject,
  chatKey,
  open,
  header,
  back,
  backLabel,
  onClose,
  bottom,
  onReview,
}: {
  subject: Agent;
  chatKey?: string | null;
  /** The turn it was opened on, shown open. */
  open?: number;
  header: boolean;
  back?: () => void;
  backLabel?: string;
  onClose?: () => void;
  bottom: number;
  onReview?: (agentId: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const reduced = useReduceMotion();
  const messages = useApp((s) => s.chats[chatKey ?? subject.id]?.messages ?? NO_LINES);
  const needs = usePaneNeeds(subject.id, chatKey, subject.id);
  const [error, setError] = useState<string | null>(null);
  const live = runningWork(subject);
  // The turn as it last ran: shown until its reply (and kept steps) arrive.
  const [last, setLast] = useState<TurnWork | undefined>(live);
  if (live && live !== last) setLast(live);
  const now = useClock(!!live);
  const kept = (startedAt: number) =>
    messages.find(
      (m) =>
        m.agentId === subject.id && m.work?.startedAt === startedAt && m.work.endedAt != null
    );
  const justEnded = !live && last && !kept(last.startedAt) ? last : undefined;
  // The line the turn it was opened on is kept under, when it is over.
  const anchor = open !== undefined && live?.startedAt !== open ? kept(open) : undefined;
  // What it said on the way and sent teammates: among the steps, by time.
  const side = useMemo(() => turnSideLines(messages, live), [messages, live]);
  const turns = useMemo(() => {
    const today = agentDone(messages, now).filter((r) => r.message.agentId === subject.id);
    // A turn from another day, opened from under its reply, leads.
    return anchor && !today.some((r) => r.message.id === anchor.id)
      ? [turnRow(messages, anchor), ...today]
      : today;
  }, [messages, now, subject.id, anchor]);
  const [all, setAll] = useState(false);
  const [opened, toggle] = useOpenSet(anchor?.id);
  // The turn it was opened on is never behind the fold.
  const at = anchor ? turns.findIndex((r) => r.message.id === anchor.id) : -1;
  const done = capped(turns, Math.max(DONE_ROWS, at + 1), all);
  const lost =
    open !== undefined && !anchor && live?.startedAt !== open && justEnded?.startedAt !== open;

  const stopping = useStopTurn(subject.id, setError);
  const quiet = !!live && !!quietLine(live, now);
  const waiting = !!live && subject.status.state === 'waiting';
  // A card or a question of its own is open: whatever this turn did, it is
  // waiting for you, as its row in the list says. Never "Finished" above it.
  const held = waiting || waitingForYou(subject);
  const status = held
    ? 'Waiting for you'
    : live
      ? activityStatus(live, true, now)
      : justEnded
        ? activityStatus(justEnded, false, now)
        : anchor?.work
          ? activityStatus(anchor.work, false, now, turnEnd(anchor))
          : 'Nothing running';
  const stop = live && subject.status.state === 'working' ? stopping : undefined;
  const shown = live ?? justEnded;
  const cards = needs.filter((i) => i.kind === 'card');
  const asking = waiting ? cards.map((i) => (i as { message: AgentMessage }).message) : NO_LINES;

  // Follows the running step unless you've scrolled up to read.
  const scroll = useRef<ScrollViewInstance>(null);
  const atNow = useRef(true);
  const nowEnd = useRef(0);
  const viewport = useRef(0);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, layoutMeasurement } = e.nativeEvent;
    atNow.current = nowEnd.current - contentOffset.y - layoutMeasurement.height < STICK;
  }, []);
  const isLive = !!live;
  const follow = useCallback(() => {
    if (!isLive || !atNow.current) return;
    const y = nowEnd.current - viewport.current + space.lg;
    if (y > 0) scroll.current?.scrollTo({ y, animated: !reduced });
  }, [isLive, reduced]);

  const empty = needs.length === 0 && !shown && turns.length === 0 && !lost;
  const steps = shown ? shown.stepCount : 0;
  const nowRight = shown
    ? [steps > 0 ? `${steps} ${steps === 1 ? 'step' : 'steps'}` : null, ranOnLine(shown)]
        .filter(Boolean)
        .join(' · ')
    : null;

  return (
    <View style={styles.pane}>
      {header && (
        <PaneHead
          agent={subject}
          name={subject.name}
          status={status}
          held={held}
          working={!!live && !quiet && !held}
          back={back}
          backLabel={backLabel}
          stop={stop}
          onClose={onClose}
        />
      )}
      <ScrollView
        ref={scroll}
        onScroll={onScroll}
        scrollEventThrottle={64}
        onLayout={(e: LayoutChangeEvent) => {
          viewport.current = e.nativeEvent.layout.height;
        }}
        onContentSizeChange={follow}
        contentContainerStyle={[styles.content, { paddingBottom: bottom + space.xl }]}
        keyboardShouldPersistTaps="handled"
        testID="activity-pane"
      >
        {error && (
          <T variant="small" color={colors.accentErrorLight} accessibilityLiveRegion="polite">
            {error}
          </T>
        )}
        <Needs items={needs} named={false} onError={setError} onReview={onReview} />
        {shown && (
          <View
            style={styles.section}
            onLayout={(e: LayoutChangeEvent) => {
              nowEnd.current = e.nativeEvent.layout.y + e.nativeEvent.layout.height;
              follow();
            }}
            testID="activity-now"
          >
            <SectionHead label="Now" right={nowRight}>
              {!header && stop && <StopButton stop={stop} />}
            </SectionHead>
            {live ? (
              <TurnSteps
                agent={subject}
                work={live}
                live
                said={side.live}
                onError={setError}
                waiting={
                  waiting ? (
                    <View style={styles.waiting} testID="activity-waiting">
                      <View style={styles.lead}>
                        <Dot color={colors.accentWarning} />
                      </View>
                      <T variant="small" color={colors.textStrong} style={styles.grow}>
                        {asking.length > 0
                          ? needsOkLine(asking.map((m) => m.approval!))
                          : 'Waiting for your OK'}
                      </T>
                      {/* With its card open above, there is nowhere else to send them. */}
                      {cards.length === 0 && onReview && (
                        <Button
                          title="Review"
                          variant="outline"
                          size="compact"
                          accessibilityHint="Goes to the card in the chat"
                          onPress={() => onReview(subject.id)}
                        />
                      )}
                    </View>
                  ) : undefined
                }
              />
            ) : (
              // Just ended: its last look, until the reply it's kept under arrives.
              <TurnSteps
                agent={subject}
                work={{ ...justEnded!, current: undefined }}
                onError={setError}
              />
            )}
          </View>
        )}
        {(turns.length > 0 || lost) && (
          <View style={styles.section} testID="activity-done">
            <SectionHead label="Done" right={turns.length > 0 ? 'Today' : null} />
            {lost && (
              <T variant="small" color={colors.textMuted}>
                {STEPS_NOT_KEPT}
              </T>
            )}
            {done.shown.map((row) => (
              <DoneTurn
                key={row.message.id}
                agent={subject}
                message={row.message}
                work={row.work}
                words={row.title ? `${row.title} · ${row.took}` : row.label}
                bad={row.bad}
                open={opened.has(row.message.id)}
                onToggle={() => toggle(row.message.id)}
                said={side.byAnchor.get(row.message.id)}
                onError={setError}
              />
            ))}
            {done.more > 0 && <MoreRow onPress={() => setAll(true)} />}
          </View>
        )}
        {empty && (
          <T variant="small" color={colors.textMuted} testID="activity-empty">
            {NOTHING_TO_SHOW_YET}
          </T>
        )}
      </ScrollView>
    </View>
  );
}

/** One agent at work, as its row in the Agents list words it; a tap opens its steps. */
function TeamRow({ agent, onPress }: { agent: Agent; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const line = useClockText(true, (now) => subtitle(agent, now));
  const quiet = useClockText(true, (now) => (quietLine(agent.status.work, now) ? 1 : 0)) === 1;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${agent.name}: ${line}`}
      accessibilityHint="Shows its steps"
      style={({ pressed }) => [styles.teamRow, pressed && PRESSED]}
      testID={`activity-team-${agent.id}`}
    >
      <AgentKey
        id={agent.id}
        name={agent.name}
        color={agent.color}
        state={quiet ? 'idle' : 'working'}
        size={keySize.md}
      />
      <View style={styles.title}>
        <T variant="small" color={colors.textStrong} numberOfLines={1} style={styles.name}>
          {agent.name}
        </T>
        <T variant="small" color={colors.textSecondary} numberOfLines={1} style={styles.count}>
          {line}
        </T>
      </View>
      <Icon name="chevron.right" size={iconSize.inline} color={colors.textMuted} />
    </Pressable>
  );
}

/** The Chief's first page: the whole team. */
function TeamView({
  chief,
  chatKey,
  header,
  onClose,
  bottom,
  onDrill,
}: {
  chief: Agent;
  chatKey?: string | null;
  header: boolean;
  onClose?: () => void;
  bottom: number;
  onDrill: (agentId: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const agents = useApp((s) => s.overview?.agents ?? NO_AGENTS);
  const chats = useApp((s) => s.chats);
  const live = useLinkLive();
  const needs = usePaneNeeds(chief.id, chatKey);
  const [error, setError] = useState<string | null>(null);
  const now = useClock(false);

  // A teammate's card and what it finished today are lines of its own chat:
  // each is read once, in the background, as the Agents list reads what
  // needs you. Never polled; events keep a read chat current.
  const asked = useRef(new Set<string>());
  const wanted = live ? chatsToRead(agents, chats, now).join(' ') : '';
  useEffect(() => {
    for (const id of wanted ? wanted.split(' ') : []) {
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      loadLatest(id, AHEAD).catch(() => {});
    }
  }, [wanted]);

  const working = useMemo(() => nowRows(agents), [agents]);
  const done = useMemo(() => {
    const lines: Record<string, AgentMessage[] | undefined> = {};
    for (const a of agents) lines[a.id] = chats[a.id]?.messages;
    return teamDone(agents, lines, now);
  }, [agents, chats, now]);
  const [all, setAll] = useState(false);
  const [opened, toggle] = useOpenSet();
  const shown = capped(done, DONE_ROWS, all);
  const empty = needs.length === 0 && working.length === 0 && done.length === 0;

  return (
    <View style={styles.pane}>
      {header && (
        <PaneHead name="Team" status={teamLine(workingCount(agents))} onClose={onClose} />
      )}
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: bottom + space.xl }]}
        keyboardShouldPersistTaps="handled"
        testID="activity-pane"
      >
        {error && (
          <T variant="small" color={colors.accentErrorLight} accessibilityLiveRegion="polite">
            {error}
          </T>
        )}
        {/* Only a pane with nothing else in it says so. */}
        {empty && (
          <T variant="small" color={colors.textMuted} testID="activity-empty">
            {TEAM_QUIET}
          </T>
        )}
        <Needs items={needs} named onError={setError} />
        {working.length > 0 && (
          <View style={styles.section} testID="activity-now">
            <SectionHead label="Now" count={working.length} right="Team" />
            {working.map((row) => (
              <TeamRow key={row.agent.id} agent={row.agent} onPress={() => onDrill(row.agent.id)} />
            ))}
          </View>
        )}
        {done.length > 0 && (
          <View style={styles.section} testID="activity-done">
            <SectionHead label="Done" right="Today" />
            {shown.shown.map((row) => {
              const work = row.message.work!;
              const took = work.endedAt != null ? formatWorked(work.endedAt - work.startedAt) : '';
              return (
                <DoneTurn
                  key={row.message.id}
                  agent={row.agent}
                  message={row.message}
                  work={work}
                  words={[row.agent.name, row.text, took].filter(Boolean).join(' · ')}
                  bad={row.bad}
                  open={opened.has(row.message.id)}
                  onToggle={() => toggle(row.message.id)}
                  onError={setError}
                />
              );
            })}
            {shown.more > 0 && <MoreRow onPress={() => setAll(true)} />}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  pane: { flex: 1 },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.lg,
    paddingRight: space.sm,
    paddingVertical: space.sm,
    minHeight: TARGET + space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderDefault,
  },
  teamMark: { width: keySize.md, height: keySize.md, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, gap: space['3xs'] },
  name: { fontFamily: fonts.medium },
  count: { fontVariant: ['tabular-nums'] },
  content: { padding: space.lg, gap: space.xl },
  section: { gap: space.sm },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: space.xl },
  sectionRight: { flex: 1, textAlign: 'right' as const, fontVariant: ['tabular-nums'] },
  need: { gap: space.xs },
  who: { flexDirection: 'row', alignItems: 'center', gap: space.tight },
  // The steps' icon column (`work.tsx`): the small key's width, with room for its edge.
  lead: { width: keySize.sm + space.xs, alignItems: 'center', justifyContent: 'center' },
  grow: { flex: 1 },
  openRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: TARGET },
  // The last row while it waits on you: what it needs, and the way to it.
  waiting: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: TARGET },
  doneRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: TARGET },
  doneSteps: {
    gap: space.sm,
    paddingLeft: keySize.sm + space.xs + space.sm,
    paddingBottom: space.md,
  },
  teamRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: TARGET + space.sm },
}));
