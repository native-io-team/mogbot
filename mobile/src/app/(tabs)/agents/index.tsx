/**
 * Home: every agent, in the desktop's order (pinned, then most recently
 * active), with what needs you pulled to the top; in the folders made on the
 * Mac when there are any (`homeSections`). Rows slide when the order
 * changes rather than jumping.
 *
 * The connection says nothing while it's fine; when it isn't, a notice sits
 * under the title and every row shows only what was last known. On a wide
 * screen (iPad, or a big phone in landscape) the chat opens beside the list.
 */

import { useLinkLive } from '../../../lib/linkLive';
import { shareStructure } from '../../../lib/structure';
import { needsYouCount, type Agent, type RoomView } from '@shipstudio/companion-protocol';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { takeExitNotice } from '../../../lib/crash';
import {
  Platform,
  RefreshControl,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut, LinearTransition } from 'react-native-reanimated';
import { Arrive } from '../../../components/Arrive';
import { useArrivedKeys } from '../../../lib/arrivals';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { useShallow } from 'zustand/react/shallow';
import { AgentKey } from '../../../components/AgentKey';
import { ActivityPane } from '../../../components/ActivityPane';
import { CardColumnContext } from '../../../components/surfaces';
import { AgentRail } from '../../../components/AgentRail';
import { AgentRow } from '../../../components/AgentRow';
import { ActivityPagesContext } from '../../../lib/activity';
import type { PaneTurn } from '../../../lib/chatPages';
import {
  agentsLayout,
  foldsInto,
  pickedAgent,
  setPickedAgent,
  zoneWidths,
} from '../../../lib/zones';
import { ImportChoiceCard } from '../../../components/ImportChoiceCard';
import { RoomRow } from '../../../components/RoomRow';
import { pendingHere, roomKey, roomsOffered, sortRooms } from '../../../lib/rooms';
import { ChatView } from '../../../components/ChatView';
import { GlanceRow } from '../../../components/usageStack';
import { useGlance } from '../../../lib/glance';
import { AgentAccent } from '../../../lib/accent';
import { ConnectionBar, LinkProblem, useNow } from '../../../components/ConnectionPill';
import { DemoCard } from '../../../components/DemoCard';
import {
  Button,
  Icon,
  IconButton,
  StatusPill,
  useRipple,
  T,
  tap,
} from '../../../components/ui';
import { toggleFor, type AgentAction } from '../../../lib/actions';
import { formatAgo, needsYou, pendingApproval } from '../../../lib/agents';
import { buildHome, homeSections } from '../../../lib/home';
import { haptic } from '../../../lib/haptics';
import {
  AHEAD,
  call,
  canCall,
  describeError,
  loadLatest,
  markUnread,
  refreshRooms,
  setAgentToggles,
  unpair,
} from '../../../lib/session';
import { setApp, useApp } from '../../../lib/store';
import { asOverview } from '../../../lib/wellFormed';
import { useRefresh } from '../../../lib/refresh';
import { RefreshStatus } from '../../../components/RefreshStatus';
import { HEADER_OVERLAYS, largeTitle } from '../../../lib/navigation';
import {
  keySize,
  chromeScale,
  depthOf,
  iconSize,
  PRESSED,
  radius,
  space,
} from '../../../lib/theme';
import { makeStyles, useColors } from '../../../lib/appearance';
import { useComputer } from '../../../lib/computer';

type Row =
  | { kind: 'header'; key: string; title: string }
  | { kind: 'agent'; key: string; agent: Agent; quiet?: boolean }
  | { kind: 'room'; key: string; room: RoomView }
  | { kind: 'hidden'; key: string; count: number };

/** The list's content box: a little room under the last row, and nothing else. */
const LIST_CONTENT = { paddingBottom: space['2xl'] } as const;
const ROW_LAYOUT = LinearTransition.springify().damping(20).mass(0.6);

/** What an undoable toggle says it did ("Inbox hidden"), and the toggle that undoes it. */
const UNDO: Partial<Record<AgentAction, [string, AgentAction]>> = {
  hide: ['hidden', 'unhide'],
  mute: ['muted', 'unmute'],
};

/**
 * How far above the screen's bottom edge the native tab bar reaches. On
 * Android a tab's screen already ends above the bar. On iOS it runs under
 * it: the home indicator's inset plus the bar (49pt on iPhone, 50 on iPad;
 * iOS 26's floating bar sits higher, about 64 with its margin).
 */
function tabBarClearance(insetBottom: number): number {
  if (Platform.OS !== 'ios') return 0;
  const floating = Number.parseInt(String(Platform.Version), 10) >= 26;
  return insetBottom + (floating ? 64 : Platform.isPad ? 50 : 49);
}

export default function Agents() {
  const comp = useComputer();
  const colors = useColors();
  const styles = useStyles();
  const ripple = useRipple();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // The context, not useHeaderHeight: that throws where there's no header (a test).
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  // One pane, the list beside the chat, or (unfolded) rail · chat · Activity (lib/zones).
  const layout = agentsLayout(width, height);
  const split = layout !== 'single';
  const overview = useApp((s) => s.overview);
  const macName = useApp((s) => s.credentials?.name) ?? comp.your;
  const live = useLinkLive();
  const removed = useApp(
    (s) =>
      s.link.kind === 'refused' && (s.link.reason === 'revoked' || s.link.reason === 'unauthorized')
  );
  // A row that needs you says what for ("Needs your OK · Wants to edit
  // Hero.tsx"), which only the chat knows: its newest page is read for any
  // agent waiting on you whose saved chat doesn't hold the request yet. One
  // read since connecting is enough: events keep a read chat current, so a
  // reconnect doesn't read them all again.
  const unsaid = useApp(
    useShallow((s) =>
      live
        ? (s.overview?.agents ?? [])
            .filter(
              (a) =>
                needsYou(a) && !s.chats[a.id]?.loaded && !pendingApproval(s.chats[a.id]?.messages)
            )
            .map((a) => `${a.id}:${a.pendingApprovals}`)
        : []
    )
  );
  useEffect(() => {
    for (const key of unsaid) loadLatest(key.slice(0, key.lastIndexOf(':')), AHEAD).catch(() => {});
  }, [unsaid]);
  const caps = useApp(
    useShallow((s) => ({
      update: canCall('agents.update', s.welcome),
      markUnread: canCall('agents.markUnread', s.welcome),
    }))
  );
  // Rooms only from a Mac that does them (`welcome.features`): an older one shows none.
  // While it's away, the saved rooms (kept only from a Mac that did them), as the
  // agents above them are, rather than the list losing its Rooms until it's back.
  const rooms = useApp((s) => (s.welcome ? (roomsOffered(s.welcome) ? s.rooms : null) : s.rooms));
  // A room's row says "Needs your OK" for a card left waiting after the turn
  // ended, which only its thread shows: as for agents, its newest page is read
  // for any room with a member waiting on you whose saved thread doesn't hold
  // a pending card yet. (The card is in that member's own count, wherever it
  // was raised, so this may read a room that turns out not to hold it.)
  const roomsUnsaid = useApp(
    useShallow((s) => {
      if (!live || !roomsOffered(s.welcome)) return [];
      const agents = s.overview?.agents ?? [];
      return (s.rooms ?? [])
        .map((r) => {
          const owed = agents
            .filter((a) => r.members.includes(a.id) && (a.pendingApprovals ?? 0) > 0)
            .reduce((n, a) => n + (a.pendingApprovals ?? 0), 0);
          const chat = s.chats[roomKey(r.id)];
          const thread = chat?.messages;
          return owed > 0 && !chat?.loaded && !(thread && pendingHere(thread))
            ? `${r.id}:${owed}`
            : '';
        })
        .filter(Boolean);
    })
  );
  useEffect(() => {
    for (const key of roomsUnsaid) {
      loadLatest(roomKey(key.slice(0, key.lastIndexOf(':'))), AHEAD).catch(() => {});
    }
  }, [roomsUnsaid]);
  const [showHidden, setShowHidden] = useState(false);
  // The chat picked in a wide layout: kept outside the screen too, so it
  // survives a fold and is the one open again after an unfold.
  const [selected, setSelected] = useState<string | null>(pickedAgent);
  // The turn Activity was opened on from the chat beside it (the live row, "Worked …").
  const [paneTurn, setPaneTurn] = useState<PaneTurn | null>(null);
  // The whole list, over the left half of the three zones.
  const [listOpen, setListOpen] = useState(false);
  const pick = useCallback((id: string) => {
    setPickedAgent(id);
    setSelected(id);
    setPaneTurn(null);
    setListOpen(false);
  }, []);
  const panePages = useMemo(
    () => ({ open: (agentId: string, startedAt: number) => setPaneTurn({ agentId, startedAt }) }),
    []
  );
  // Folding with a chat picked carries on in that chat, not the list; and an
  // unfold opens on the chat that was last on screen.
  const onScreen = useRef(false);
  useFocusEffect(
    useCallback(() => {
      onScreen.current = true;
      return () => {
        onScreen.current = false;
      };
    }, [])
  );
  const [seenLayout, setSeenLayout] = useState(layout);
  if (seenLayout !== layout) {
    setSeenLayout(layout);
    setListOpen(false);
    // Unfolded from one pane: the chat that was on screen is the one beside its Activity.
    const last = seenLayout === 'single' ? pickedAgent() : null;
    if (last) setSelected(last);
  }
  const wasLayout = useRef(layout);
  useEffect(() => {
    const was = wasLayout.current;
    wasLayout.current = layout;
    const into = foldsInto(was, layout, selected);
    if (into && onScreen.current) router.push({ pathname: '/chat/[id]', params: { id: into } });
  }, [layout, selected, router]);
  const [undo, setUndo] = useState<{ text: string; run: () => void } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The last run ended in a crash: said once, where the app opens.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void takeExitNotice().then((notice) => {
      if (!live || !notice) return;
      setError(notice);
      timer = setTimeout(() => setError((e) => (e === notice ? null : e)), 8000);
    });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const teamSetup = useApp((s) => s.teamSetup);
  // The row an unchanged agent already has, so its cell holds still too.
  const [held] = useState(() => new Map<string, Extract<Row, { kind: 'agent' }>>());
  const rows = useMemo<Row[]>(() => {
    // A Mac that removed this phone shows nothing of its agents: only the way back.
    if (!overview || removed) return [];
    // The Chief first, always; pinned; the rest (lib/home). What waits on you is
    // the Catch up tab's, counted on its badge: no bar for it here too.
    const home = buildHome(overview.agents, live ? teamSetup : null);
    const out: Row[] = [];
    const add = (a: Agent) => {
      const quiet = home.quiet.has(a.id);
      const was = held.get(a.id);
      const row: Extract<Row, { kind: 'agent' }> =
        was && was.agent === a && was.quiet === quiet
          ? was
          : { kind: 'agent', key: a.id, agent: a, quiet };
      held.set(a.id, row);
      out.push(row);
    };
    // With Rooms below, the agents get their own label. Offline, when it last heard
    // is the connection bar's to say, once. No "3 working" line: each key says
    // whether its agent works, is free or needs you.
    if (rooms?.length) out.push({ kind: 'header', key: 'h-rest', title: 'Agents' });
    if (home.chief) add(home.chief);
    // In the folders made on the Mac, when there are any (the desk's sidebar).
    for (const section of homeSections(home, overview.folders)) {
      if (section.title)
        out.push({ kind: 'header', key: `h-${section.key}`, title: section.title });
      section.agents.forEach(add);
    }
    const hidden = home.hidden;
    if (rooms?.length) {
      out.push({ kind: 'header', key: 'h-rooms', title: 'Rooms' });
      for (const room of sortRooms(rooms)) out.push({ kind: 'room', key: `room:${room.id}`, room });
    }
    if (hidden.length) {
      out.push({ kind: 'hidden', key: 'hidden', count: hidden.length });
      if (showHidden) hidden.forEach(add);
    }
    return out;
  }, [overview, showHidden, removed, live, rooms, teamSetup, held]);

  const flash = useCallback((text: string, run?: () => void) => {
    const entry = { text, run: run ?? (() => {}) };
    setUndo(entry);
    setTimeout(() => setUndo((u) => (u === entry ? null : u)), 4500);
  }, []);

  const onAction = useCallback(
    (agent: Agent, action: AgentAction) => {
      const fail = (e: unknown) => {
        haptic.error();
        setError(describeError(e));
        setTimeout(() => setError(null), 4000);
      };
      if (action === 'markUnread') {
        markUnread(agent.id).catch(fail);
        return;
      }
      const input = toggleFor(action);
      if (!input) return;
      haptic.select();
      setAgentToggles(agent.id, input).then(() => {
        const undoable = UNDO[action];
        if (undoable) {
          const [verb, back] = undoable;
          flash(`${agent.name} ${verb}`, () => {
            const reverse = toggleFor(back);
            if (reverse) setAgentToggles(agent.id, reverse).catch(fail);
          });
        }
      }, fail);
    },
    [flash]
  );

  // Offline, a pull just lets go: the control stays mounted either way, since
  // unmounting one mid-refresh leaves the list held down (lib/refresh).
  const { refreshing, onRefresh, outcome, dismiss } = useRefresh(async () => {
    if (useApp.getState().link.kind !== 'connected') throw new Error('offline');
    // A failure is said once, under the spinner or by the connection bar: never
    // also as a toast over the rows.
    const fresh = asOverview(await call('agents.overview', {}));
    if (fresh) setApp((s) => ({ overview: shareStructure(s.overview, fresh) }));
    if (roomsOffered(useApp.getState().welcome)) await refreshRooms();
  });

  // In the split, something is always open: what needs you, else the top agent.
  const firstAgent = rows.find((r): r is Extract<Row, { kind: 'agent' }> => r.kind === 'agent');
  const shown =
    split && overview && !removed
      ? ((selected && overview.agents.some((a) => a.id === selected) ? selected : null) ??
        firstAgent?.agent.id ??
        null)
      : null;

  // Usage at a glance, as the desk sidebar's row says it.
  const glance = useGlance();
  // The card draws nothing with no accounts; its room goes with it.
  const glanceShown = !removed && !!glance && glance.keys.length > 0;
  // Memoised on what the buttons depend on, not rebuilt each render: see `largeTitle`.
  const hasList = !!overview && !removed;
  const screenOptions = useMemo(
    () =>
      largeTitle(colors, 'Agents', {
        // Always on: changing it (or the header) at runtime loses the title
        // when the phone rotates back. In landscape iOS shows it small anyway.
        headerRight: () => (
          <View style={styles.headerButtons}>
            {/* Always offered: an older Mac's sheet hands the request to the Chief instead. */}
            {hasList && (
              <IconButton
                name="plus"
                label="New agent"
                fallback="+"
                onPress={() => router.push('/new-agent')}
              />
            )}
            <IconButton
              name="gearshape"
              label="Settings"
              fallback="⚙"
              onPress={() => router.push('/settings')}
            />
          </View>
        ),
      }),
    [colors, styles, hasList, router]
  );
  const openRoom = useCallback(
    (id: string) => {
      setListOpen(false);
      router.push({ pathname: '/room/[id]', params: { id } });
    },
    [router]
  );
  // An agent made while the list is up rises into it once; the list as it
  // loads holds still.
  const agentKeys = useMemo(() => rows.flatMap((r) => (r.kind === 'agent' ? [r.key] : [])), [rows]);
  const arrived = useArrivedKeys(agentKeys, !!overview, false);
  // One function while nothing a row reads changes: a new one re-renders every cell.
  const renderItem = useCallback(
    ({ item, index }: { item: Row; index: number }) =>
      item.kind === 'header' ? (
        <SectionHeader
          title={item.title}
          live={live}
          first={index === 0}
          underCard={index === 0 && glanceShown}
        />
      ) : item.kind === 'hidden' ? (
        <Pressable
          onPress={() => {
            tap();
            setShowHidden((v) => !v);
          }}
          android_ripple={ripple}
          accessibilityRole="button"
          accessibilityState={{ expanded: showHidden }}
          style={({ pressed }) => [styles.hiddenToggle, pressed && PRESSED]}
        >
          <Icon
            name={showHidden ? 'chevron.down' : 'chevron.right'}
            size={iconSize.inline}
            color={colors.textMuted}
          />
          <T variant="small" color={colors.textSecondary}>
            Hidden · {item.count}
          </T>
        </Pressable>
      ) : item.kind === 'room' ? (
        <RoomRow
          room={item.room}
          live={live}
          onPress={listOpen ? () => openRoom(item.room.id) : undefined}
        />
      ) : arrived.has(item.key) ? (
        <Arrive>
          <AgentRow
            agent={item.agent}
            quiet={item.quiet}
            caps={caps}
            live={live}
            selected={item.agent.id === shown}
            onPress={split ? () => pick(item.agent.id) : undefined}
            onAction={onAction}
          />
        </Arrive>
      ) : (
        <AgentRow
          agent={item.agent}
          quiet={item.quiet}
          caps={caps}
          live={live}
          selected={item.agent.id === shown}
          onPress={split ? () => pick(item.agent.id) : undefined}
          onAction={onAction}
        />
      ),
    [
      live,
      glanceShown,
      styles,
      ripple,
      colors,
      showHidden,
      arrived,
      caps,
      shown,
      split,
      onAction,
      pick,
      listOpen,
      openRoom,
    ]
  );
  const list = (
    <Animated.FlatList
      data={rows}
      keyExtractor={(r) => r.key}
      contentInsetAdjustmentBehavior="automatic"
      // Rows don't spring into a new order while the list itself springs back
      // from a pull: two springs at once is the likeliest source of its jank.
      itemLayoutAnimation={refreshing ? undefined : ROW_LAYOUT}
      // No flexGrow: with the automatic insets (the large title above, the
      // tab bar below) a content box grown to the list's own height is that
      // height *plus* both insets, so a list with only the Chief scrolled a
      // screen's worth into nothing. The empty state keeps its own minHeight.
      contentContainerStyle={LIST_CONTENT}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.textSecondary}
        />
      }
      ListHeaderComponent={
        <>
          <RefreshStatus outcome={outcome} onRetry={() => void onRefresh()} onDismiss={dismiss} />
          <DemoCard />
          <ConnectionBar style={styles.connection} />
          <Refused />
          <ImportChoiceCard />
          {glanceShown && glance && (
            <View style={styles.quota}>
              <GlanceRow glance={glance} onPress={() => router.push('/usage')} />
            </View>
          )}
        </>
      }
      ListEmptyComponent={
        removed ? undefined : <Empty hasOverview={!!overview} macName={macName} />
      }
      renderItem={renderItem}
    />
  );

  // Three zones only with a chat to put in them; else the list keeps its place.
  const three = layout === 'zones' && !!shown;
  const zone = zoneWidths(width, insets.left);
  const railAgents = useMemo(
    () => rows.flatMap((r) => (r.kind === 'agent' ? [r.agent] : [])),
    [rows]
  );
  const railQuiet = useMemo(
    () => new Set(rows.flatMap((r) => (r.kind === 'agent' && r.quiet ? [r.agent.id] : []))),
    [rows]
  );
  const railRooms = useMemo(
    () => rows.flatMap((r) => (r.kind === 'room' ? [r.room] : [])),
    [rows]
  );
  const waiting = overview ? needsYouCount(overview.agents, live ? teamSetup : null) : 0;

  return (
    <>
      <Stack.Screen options={screenOptions} />
      {three && shown ? (
        <View style={[styles.split, { paddingTop: HEADER_OVERLAYS ? headerHeight : 0 }]}>
          <AgentRail
            agents={railAgents}
            quiet={railQuiet}
            rooms={railRooms}
            selected={shown}
            live={live}
            width={zone.rail}
            onPick={pick}
            onRoom={openRoom}
            onOpenList={() => setListOpen(true)}
          />
          {/* The chat ends on the window's centre line, where a foldable folds. */}
          <View style={{ width: zone.chat }}>
            <ConnectionBar style={styles.connection} />
            <AgentAccent agentId={shown}>
              <ActivityPagesContext.Provider value={panePages}>
                <CardColumnContext.Provider value={zone.chat}>
                  <ChatView key={shown} id={shown} embedded pages={false} />
                </CardColumnContext.Provider>
              </ActivityPagesContext.Provider>
            </AgentAccent>
          </View>
          <View style={[styles.zoneActivity, { paddingRight: insets.right }]}>
            <AgentAccent agentId={shown}>
              <CardColumnContext.Provider value={zone.activity - insets.right}>
                <ActivityPane key={shown} agentId={shown} turn={paneTurn} header />
              </CardColumnContext.Provider>
            </AgentAccent>
          </View>
          {listOpen && (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close the list"
                onPress={() => setListOpen(false)}
                style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
                testID="agents-drawer-scrim"
              />
              <Animated.View
                entering={FadeIn.duration(150)}
                style={[
                  styles.drawer,
                  {
                    width: zone.rail + zone.chat,
                    paddingLeft: insets.left,
                    top: HEADER_OVERLAYS ? headerHeight : 0,
                  },
                ]}
                accessibilityViewIsModal
                testID="agents-drawer"
              >
                {/* As the desk's sidebar: Needs you first, then agents and rooms, New agent last. */}
                <View style={styles.drawerNeeds}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      waiting > 0 ? `Needs you · ${waiting}` : 'Needs you · nothing right now'
                    }
                    accessibilityHint="Opens Catch up"
                    android_ripple={ripple}
                    onPress={() => {
                      setListOpen(false);
                      router.navigate('/catch-up');
                    }}
                    style={({ pressed }) => [styles.drawerNeedsRow, pressed && PRESSED]}
                    testID="agents-drawer-needs"
                  >
                    <View style={styles.drawerTile}>
                      <Icon name="person.2" size={iconSize.body} color={colors.textSecondary} />
                    </View>
                    <View style={styles.drawerText}>
                      <T variant="headline" color={colors.textStrong} numberOfLines={1}>
                        Needs you
                      </T>
                      {waiting > 0 ? (
                        <StatusPill
                          tone="waiting"
                          label={`${waiting > 99 ? '99+' : waiting} ${waiting === 1 ? 'needs' : 'need'} you`}
                          style={styles.drawerPill}
                        />
                      ) : (
                        <T variant="small" color={colors.textSecondary} numberOfLines={1}>
                          Nothing right now
                        </T>
                      )}
                    </View>
                  </Pressable>
                  <IconButton
                    name="xmark"
                    label="Close the list"
                    size={iconSize.body}
                    fallback="×"
                    onPress={() => setListOpen(false)}
                  />
                </View>
                <View style={styles.drawerList}>{list}</View>
                <View style={[styles.drawerFoot, { paddingBottom: space.md + insets.bottom }]}>
                  <Button
                    title="New agent"
                    icon="plus"
                    onPress={() => {
                      setListOpen(false);
                      router.push('/new-agent');
                    }}
                  />
                </View>
              </Animated.View>
            </>
          )}
        </View>
      ) : split ? (
        <View style={styles.split}>
          <View style={[styles.splitList, { paddingLeft: insets.left, width: 360 + insets.left }]}>
            {list}
          </View>
          {/* Under the translucent bar (and iPad's tab bar in it): padded by the
              header's height, as the list is by its own inset (lib/navigation.ts). */}
          <View
            style={[
              styles.splitChat,
              { paddingRight: insets.right, paddingTop: HEADER_OVERLAYS ? headerHeight : 0 },
            ]}
          >
            {shown ? (
              <AgentAccent agentId={shown}>
                <ChatView key={shown} id={shown} embedded />
              </AgentAccent>
            ) : (
              <View style={styles.center}>
                <T color={colors.textSecondary}>Pick an agent to see its chat.</T>
              </View>
            )}
          </View>
        </View>
      ) : (
        list
      )}
      {(undo || error) && (
        <Animated.View
          entering={FadeInDown.duration(180)}
          exiting={FadeOut.duration(150)}
          style={[styles.toast, { bottom: tabBarClearance(insets.bottom) + space.md }]}
          accessibilityLiveRegion="polite"
        >
          <T variant="small" color={colors.textStrong} style={{ flex: 1 }}>
            {error ?? undo?.text}
          </T>
          {!error && undo && (
            <Button
              title="Undo"
              size="compact"
              variant="ghost"
              onPress={() => {
                undo.run();
                setUndo(null);
              }}
            />
          )}
        </Animated.View>
      )}
    </>
  );
}

/**
 * "NEEDS YOU", or "AGENTS · AS OF 4 MIN AGO" when the Mac isn't answering,
 * with an optional text action at the right.
 */
function SectionHeader({
  title,
  live,
  first,
  underCard = false,
  action,
}: {
  title: string;
  live: boolean;
  first: boolean;
  /** Straight under the usage card, whose room below already holds its shadow. */
  underCard?: boolean;
  action?: ReactNode;
}) {
  const colors = useColors();
  const styles = useStyles();
  // Offline, the connection bar says when it last heard; only a refusal (no bar) says it here.
  useNow(30_000);
  const asOf = useApp((s) => (s.link.kind === 'refused' ? s.syncedAt : null));
  const label = live || !asOf ? title : `${title} · as of ${formatAgo(asOf)}`;
  return (
    // A label belongs to the rows under it: close below, a clear gap above.
    <View
      style={[styles.section, !first && styles.sectionNext, underCard && styles.sectionUnderCard]}
    >
      <T
        variant="caption"
        color={colors.textMuted}
        style={styles.sectionLabel}
        maxFontSizeMultiplier={chromeScale}
        accessibilityRole="header"
      >
        {label}
      </T>
      {action}
    </View>
  );
}

/** The Mac said no for good: removed, or one side needs updating. */
function Refused() {
  const comp = useComputer();
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const link = useApp((s) => s.link);
  const refusal = useApp((s) => s.refusal);
  const name = useApp((s) => s.credentials?.name) ?? comp.yourCap;
  if (link.kind !== 'refused') return null;
  const removed = link.reason === 'revoked' || link.reason === 'unauthorized';
  const impostor = link.reason === 'not_your_mac';
  // The phone's own reasons to pair again: the Mac started over with a new
  // identity, or this pairing predates identity checks.
  const repair = link.reason === 'mac_reset' || link.reason === 'pair_again';
  // Not paired any more is a state, not an accusation: the phone can't tell
  // whether someone removed it or the Mac's pairings were reset, so it says
  // what's true and both ways it happens, not the Mac's own wording too.
  return (
    <Animated.View entering={FadeIn.duration(200)} style={styles.refused}>
      <T variant="headline" color={impostor ? colors.accentErrorLight : colors.textStrong}>
        {impostor
          ? `This isn’t ${comp.your}`
          : repair
            ? `Pair again with ${name}`
            : removed
              ? `Not paired with ${name} any more`
              : link.reason === 'update_app'
                ? 'Update this app'
                : `Update the app on ${name}`}
      </T>
      {removed ? (
        <T color={colors.textSecondary}>
          That happens when this phone is removed on {comp.the}, or its pairings are reset. Your
          agents and their chats are still on {comp.the}: pair again to pick up where you left off.
        </T>
      ) : refusal?.message ? (
        <T color={colors.textSecondary}>{refusal.message}</T>
      ) : null}
      {(removed || impostor || repair) && (
        <Button
          title="Pair again"
          variant="primary"
          icon="qrcode.viewfinder"
          style={{ alignSelf: 'flex-start' }}
          onPress={async () => {
            await unpair();
            router.replace('/pair');
            router.push('/scan');
          }}
        />
      )}
    </Animated.View>
  );
}

function Empty({ hasOverview, macName }: { hasOverview: boolean; macName: string }) {
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const canCreate = useApp((s) => canCall('agents.create', s.welcome));
  if (hasOverview) {
    return (
      <Animated.View entering={FadeIn.duration(200)} style={styles.emptyCentered}>
        {/* The brand's key, blank and waiting: the first one is yours to make. */}
        <View style={styles.emptyMark}>
          <AgentKey state="new" size={keySize.xl} />
        </View>
        <T variant="title" color={colors.textStrong} style={styles.centerText}>
          No agents yet
        </T>
        <T color={colors.textSecondary} style={styles.centerText}>
          {canCreate
            ? `Say what one should do and ${macName} sets it up.`
            : `On ${macName}, open Agents and create one. It shows up here as soon as it exists.`}
        </T>
        {canCreate ? (
          <Button
            title="New agent"
            variant="primary"
            icon="plus"
            onPress={() => router.push('/new-agent')}
          />
        ) : (
          <Button title="Connection details" onPress={() => router.push('/connection')} />
        )}
      </Animated.View>
    );
  }
  return (
    <Animated.View entering={FadeIn.delay(300)} style={styles.emptyCentered}>
      <LinkProblem what="Your agents" macName={macName} />
    </Animated.View>
  );
}

const useStyles = makeStyles((colors) => ({
  section: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingTop: space.lg,
    paddingBottom: space.xs,
  },
  sectionLabel: { flex: 1 },
  sectionNext: { paddingTop: space.xl },
  sectionUnderCard: { paddingTop: 0 },
  // The card's shadow reaches well past it. On iOS the list's header ends at
  // this view and the shadow stopped in a hard line where it did; the room
  // below is the shadow's own reach, and the label under it gives up its top
  // padding so the gap stays about what it was.
  quota: {
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    paddingBottom: depthOf(colors).cardReach,
  },
  connection: { marginHorizontal: space.lg, marginTop: space.xs, marginBottom: space.sm },
  headerButtons: { flexDirection: 'row', alignItems: 'center' },
  hiddenToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.lg,
    minHeight: 48,
  },
  refused: {
    marginHorizontal: space.lg,
    marginBottom: space.md,
    padding: space.lg,
    gap: space.sm,
    borderRadius: radius.card,
    backgroundColor: colors.surfacePanel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.cardBorder,
    overflow: 'hidden',
  },
  emptyCentered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xl,
    gap: space.md,
    minHeight: 320,
  },
  centerText: { textAlign: 'center', maxWidth: 340 },
  emptyMark: { marginBottom: space.xs },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  split: { flex: 1, flexDirection: 'row' },
  splitList: {
    width: 360,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.borderDefault,
  },
  splitChat: { flex: 1 },
  // The right half: Activity, on a panel of its own as on the desk.
  zoneActivity: {
    flex: 1,
    backgroundColor: colors.surfacePanel,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.borderDefault,
  },
  // The whole list, over the rail and the chat: the left half, up to the fold.
  drawer: {
    position: 'absolute',
    left: 0,
    bottom: 0,
    backgroundColor: colors.surfaceApp,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.borderDefault,
  },
  drawerNeeds: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderDefault,
  },
  drawerNeedsRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingLeft: space.lg,
    paddingVertical: space.sm,
    minHeight: 64,
  },
  drawerTile: {
    width: keySize.lg,
    height: keySize.lg,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
    backgroundColor: colors.surfaceControl,
  },
  drawerText: { flex: 1, gap: space['2xs'] },
  drawerPill: { alignSelf: 'flex-start' },
  drawerList: { flex: 1 },
  drawerFoot: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderDefault,
  },
  toast: {
    position: 'absolute',
    left: space.lg,
    right: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.md,
    paddingVertical: space.xs,
    paddingRight: space.xs,
    minHeight: 48,
    borderRadius: radius.card,
    backgroundColor: colors.surfaceSelected,
  },
}));

/** A throw while drawing stays on this screen, with the way back. */
export { ScreenError as ErrorBoundary } from '../../../components/ScreenError';
