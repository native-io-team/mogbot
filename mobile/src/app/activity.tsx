/**
 * What a turn is doing, as a sheet over the chat (the desk's activity panel,
 * `AgentActivity.tsx`): the way in from the live row above the composer and
 * from "Worked 6 min · 14 steps" under a reply. One sheet, one turn:
 *
 *   [key] Acme Site                    Stop   ×
 *         Working · 3m 1s
 *   ---------------------------------------------
 *   steps, oldest first, the newest at the bottom
 *
 * It follows the bottom while the turn runs unless you scroll up, stays open
 * when the turn ends (then shows the finished turn), and closes on a swipe
 * down or ×. It never opens by itself. Nothing here is a new stream: the
 * live turn is the agent's own status in the store, a finished one is the
 * work kept under its reply.
 */

import {
  needsOkLine,
  quietLine,
  ranOnLine,
  turnSideLines,
  type AgentMessage,
  type TurnWork,
} from '@shipstudio/companion-protocol';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AgentKey } from '../components/AgentKey';
import { Button, Dot, IconButton, SheetPage, T } from '../components/ui';
import { FinishedSteps, TurnSteps, useStopTurn } from '../components/work';
import { withAgentAccent } from '../lib/accentScreen';
import { activityStatus, runningWork, turnEnd, waitingForYou } from '../lib/activity';
import { makeStyles, useColors } from '../lib/appearance';
import { jumpToFirstCard } from '../lib/chatJump';
import { haptic } from '../lib/haptics';
import { useReduceMotion } from '../lib/moving';
import { useApp } from '../lib/store';
import { iconSize, keySize, space } from '../lib/theme';
import { useClock } from '../lib/useClock';

export { ScreenError as ErrorBoundary } from '../components/ScreenError';

export default withAgentAccent(ActivitySheet, 'agentId');

const NONE: AgentMessage[] = [];
/** Within this of the end counts as following it. */
const STICK = 32;

function ActivitySheet() {
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const reduced = useReduceMotion();
  const params = useLocalSearchParams<{ agentId: string; startedAt?: string; chat?: string }>();
  const agentId = params.agentId;
  const agent = useApp((s) => s.overview?.agents.find((a) => a.id === agentId));
  const running = runningWork(agent);
  // The turn it was opened on; without one, the turn running when it opened.
  const [seen, setSeen] = useState<number | null>(
    params.startedAt ? Number(params.startedAt) : null
  );
  if (seen === null && running) setSeen(running.startedAt);
  const startedAt = seen ?? running?.startedAt ?? 0;
  const messages = useApp((s) => s.chats[params.chat ?? agentId]?.messages ?? NONE);
  const [error, setError] = useState<string | null>(null);

  const live = running?.startedAt === startedAt ? running : undefined;
  // The turn as it last ran: shown until its reply (and kept steps) arrive.
  const [last, setLast] = useState<TurnWork | undefined>(live);
  if (live && live !== last) setLast(live);
  // The line a finished turn's steps are kept under.
  const anchor = useMemo(
    () =>
      live
        ? undefined
        : messages.find(
            (m) =>
              m.agentId === agentId &&
              m.work?.startedAt === startedAt &&
              m.work.endedAt !== undefined
          ),
    [live, messages, agentId, startedAt]
  );
  // What it said on the way and sent teammates: among the steps, by time.
  const side = useMemo(() => turnSideLines(messages, live), [messages, live]);
  const now = useClock(!!live);

  // Follows the newest step unless you've scrolled up to read.
  const scroll = useRef<ScrollViewInstance>(null);
  const atEnd = useRef(true);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    atEnd.current = contentSize.height - contentOffset.y - layoutMeasurement.height < STICK;
  }, []);
  const follow = useCallback(() => {
    if (atEnd.current) scroll.current?.scrollToEnd({ animated: !reduced });
  }, [reduced]);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/chat/[id]', params: { id: agentId } });
  };
  const stopping = useStopTurn(agentId, setError);

  if (!agent) return <SheetPage>{null}</SheetPage>;

  const shown = anchor?.work ?? last;
  // What that turn ran on, only as the Mac recorded it for that turn.
  const ranOn = ranOnLine(live ?? shown);
  const quiet = !!live && !!quietLine(live, now);
  const waiting = !!live && agent.status.state === 'waiting';
  // A card or a question of its own is open: whatever this turn did, it is
  // waiting for you, as its row in the list says. Never "Finished" above it.
  const held = waiting || waitingForYou(agent);
  const status = held ? 'Waiting for you' : activityStatus(shown, !!live, now, turnEnd(anchor));
  const asking = waiting ? messages.filter((m) => m.approval?.status === 'pending') : NONE;
  const onStepError = (text: string) => setError(text);

  return (
    <SheetPage>
      <View style={styles.head}>
        <AgentKey
          id={agent.id}
          name={agent.name}
          color={agent.color}
          state={live && !quiet && !held ? 'working' : 'idle'}
          size={keySize.md}
        />
        <View style={styles.title}>
          <T
            variant="subhead"
            color={colors.textStrong}
            numberOfLines={1}
            accessibilityRole="header"
          >
            {agent.name}
          </T>
          {/* The clock ticks every second: read when asked, never announced. */}
          <T
            variant="small"
            color={held ? colors.textPrimary : colors.textMuted}
            numberOfLines={1}
            style={styles.status}
            testID="activity-status"
          >
            {status}
          </T>
          {ranOn && (
            <T
              variant="caption"
              color={colors.textMuted}
              numberOfLines={1}
              testID="activity-ran-on"
            >
              {ranOn}
            </T>
          )}
        </View>
        {live && agent.status.state === 'working' && (
          <Button
            title="Stop"
            variant="outline"
            size="compact"
            busy={stopping.busy}
            accessibilityHint="Stops what it’s doing"
            onPress={() => {
              haptic.select();
              stopping.stop();
            }}
          />
        )}
        <IconButton name="xmark" label="Close" size={iconSize.body} fallback="×" onPress={close} />
      </View>
      <ScrollView
        ref={scroll}
        onScroll={onScroll}
        scrollEventThrottle={64}
        onContentSizeChange={follow}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xl }]}
      >
        {error && (
          <T variant="small" color={colors.accentErrorLight} accessibilityLiveRegion="polite">
            {error}
          </T>
        )}
        {live ? (
          <TurnSteps
            agent={agent}
            work={live}
            live
            said={side.live}
            onError={onStepError}
            waiting={
              waiting ? (
                <View style={styles.waiting} testID="activity-waiting">
                  <View style={styles.waitingDot}>
                    <Dot color={colors.accentWarning} />
                  </View>
                  <T variant="small" color={colors.textStrong} style={styles.waitingText}>
                    {asking.length > 0
                      ? needsOkLine(asking.map((m) => m.approval!))
                      : 'Waiting for your OK'}
                  </T>
                  <Button
                    title="Review"
                    variant="outline"
                    size="compact"
                    accessibilityHint="Closes this and goes to the card in the chat"
                    onPress={() => {
                      close();
                      jumpToFirstCard(agentId);
                    }}
                  />
                </View>
              ) : undefined
            }
          />
        ) : anchor?.work ? (
          <FinishedSteps
            agent={agent}
            message={anchor}
            work={anchor.work}
            said={side.byAnchor.get(anchor.id)}
            onError={onStepError}
          />
        ) : shown ? (
          // Just ended: its last look, until the reply it's kept under arrives.
          <TurnSteps agent={agent} work={{ ...shown, current: undefined }} onError={onStepError} />
        ) : (
          <T variant="small" color={colors.textMuted}>
            Its steps are no longer kept.
          </T>
        )}
      </ScrollView>
    </SheetPage>
  );
}

const useStyles = makeStyles((colors) => ({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingLeft: space.lg,
    paddingRight: space.sm,
    paddingTop: space.xl,
    paddingBottom: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderDefault,
  },
  title: { flex: 1, gap: space['3xs'] },
  status: { fontVariant: ['tabular-nums'] },
  content: { padding: space.lg, gap: space.md },
  // The last row while it waits on you: what it needs, and the way to it.
  waiting: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44 },
  waitingDot: { width: keySize.sm + space.xs, alignItems: 'center' },
  waitingText: { flex: 1 },
}));
