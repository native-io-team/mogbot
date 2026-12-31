/**
 * One conversation. An inverted list, so the newest line sits on the
 * composer and a growing draft pushes upward like the desktop's; scrolling
 * to the top pages in older messages; a button brings you back down, and
 * says so when an approval is waiting below.
 *
 * Used full-screen (chat/[id]) and as the right column of the iPad split
 * (`embedded`), where it draws its own header instead of the stack's.
 */

import { useLinkLive } from '../lib/linkLive';
import {
  FIRST_CONVERSATION,
  forkConfirm,
  goBackBlocked,
  newestResults,
  rewindConfirm,
  rewoundSummary,
  REWOUND_END,
  foldResultReplies,
  showsStarters,
  type Agent,
  type AgentMessage,
  type UsageTone,
  conversationTitle,
  othersWaiting,
  type Conversations,
  MAC_FEATURES,
  newestSaid,
  turnSideLines,
} from '@shipstudio/companion-protocol';
import * as Clipboard from 'expo-clipboard';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import {
  type ComponentProps,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type FlatList,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type ScrollViewProps,
  type FlatListProps,
} from 'react-native';
import {
  KeyboardChatScrollView,
  KeyboardStickyView,
  useReanimatedKeyboardAnimation,
} from 'react-native-keyboard-controller';
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  ZoomIn,
  ZoomOut,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  agentKeyState,
  askingLine,
  isQueued,
  needsYouHere,
  pendingApproval,
  pendingApprovalIds,
} from '../lib/agents';
import { messageActions, plainText, type Action, type MessageAction } from '../lib/actions';
import { announce } from '../lib/a11y';
import { addQuote, setComposer } from '../lib/drafts';
import { TALK_OFFERED } from '../lib/talk';
import { BlockRepliesContext, blockAnswers, type BlockReplies } from '../lib/blocks';
import { preview } from '../lib/files';
import { haptic } from '../lib/haptics';
import {
  canCall,
  canGoBack,
  describeError,
  forkConversation,
  rewindConversation,
  ensureViewing,
  fetchPath,
  loadLatest,
  loadOlder,
  loadUntil,
  openConversation,
  agentStillThere,
  send,
  setOpenChat,
} from '../lib/session';
import { useAccent } from '../lib/accent';
import { chatKeyFor, conversationsOffered, jumpStep } from '../lib/conversations';
import { getApp, useApp, useServed } from '../lib/store';
import { replyRefFor } from '../lib/reply';
import { TASK_WORDS, taskMenuLine } from '@shipstudio/companion-protocol';
import { onJumpToFirstCard } from '../lib/chatJump';
import { headerHint, headerHintLabel } from '../lib/headerHint';
import { ReplyContext, ScrollGuardContext, type ReplyActions } from './Reply';
import { chipLabel } from '../lib/agentControls';
import { SETUP_KEY, chatItems, isRowFor, sentAt, withSetupCard, type Item } from '../lib/timeline';
import { setupAnchor, shows as showsSetup } from '../lib/teamSetup';
import {
  alpha,
  keySize,
  chatFade,
  chromeScale,
  composer,
  fonts,
  iconSize,
  radius,
  space,
  PRESSED,
  PAST,
} from '../lib/theme';
import {
  endOffset,
  FAR,
  byFinger,
  FOLLOWING,
  fromEnd,
  holdFor,
  insetFor,
  touched,
  UNTOUCHED,
  type Touch,
  newestSignature,
  pillFor,
  revealsCard,
  scrolled,
  seeCards,
  toEnd,
  type Follow,
} from '../lib/follow';
import { createNearRows, NearRowsContext, RowKeyContext } from '../lib/nearScreen';
import { makeStyles, useColors } from '../lib/appearance';
import { Spinner } from './agent';
import { AgentKey } from './AgentKey';
import { DaySeparator, DraftRow, MessageRow, PendingRow, SendRise, WorkingRow } from './chat';
import { RowBoundary, rowResetKey } from './RowBoundary';
import { Arrive } from './Arrive';
import { useArrivedKeys } from '../lib/arrivals';
import { Composer } from './Composer';
import { LinkProblem } from './ConnectionPill';
import { Line } from './surfaces';
import { ConversationPage } from './ConversationPage';
import { pageOf } from '../lib/page';
import { RoomFoldRow } from './RoomRow';
import { TeamSetupCard } from './TeamSetupCard';
import { PathContext } from './Markdown';
import { GalleryContext, chatGallery } from '../lib/gallery';
import { PaneContext, type Pane } from './ApprovalCard';
import { useQuotas } from '../lib/quota';
import { ringPercent } from '../lib/usageSheet';
import { choose, showActions } from './menu';
import { copyProject, foldRewoundItems } from '../lib/goBack';
import { SelectSheet } from './SelectSheet';
import { LiveStep } from './work';
import { ActivityPane, useActivityCount } from './ActivityPane';
import { ChatPagesSwitch, ChatStatus } from './ChatPages';
import { useChatPages } from '../lib/chatPages';
import {
  ActivityChatContext,
  ActivityPagesContext,
  liftWorking,
  runningWork,
  useActivityPages,
} from '../lib/activity';
import { Starters } from './Starters';
import { ChiefStarters, chiefGreetingOnly } from './ChiefStarters';
import { Button, Dot, Icon, IconButton, useRipple, T } from './ui';
import { useComputer } from '../lib/computer';

const NONE: never[] = [];
/** The header's buttons are the system's own bar buttons (round glass on iOS 26). */
const NATIVE_HEADER_BUTTONS = Platform.OS === 'ios';
const NO_KEYS: ReadonlySet<string> = new Set();
/** A card counts as seen once its top is on screen: its title is the question. */
const VIEWABILITY = { itemVisiblePercentThreshold: 10 };

/**
 * A pending approval's question, held above a pane too short for the whole
 * card (which then leaves its own question out). Tap: back to its answers.
 */
function PinnedQuestion({
  title,
  line,
  inset,
  onPress,
}: {
  title: string;
  line: string;
  inset: { left: number; right: number };
  onPress: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const ripple = useRipple();
  return (
    <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(150)}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Needs your OK: ${title}`}
        accessibilityHint="Scrolls to its answers"
        onPress={onPress}
        android_ripple={ripple}
        style={({ pressed }) => [
          styles.pinned,
          { paddingLeft: space.lg + inset.left, paddingRight: space.lg + inset.right },
          pressed && Platform.OS === 'ios' && PRESSED,
        ]}
      >
        <Icon
          name="exclamationmark.triangle.fill"
          size={iconSize.inline}
          color={colors.accentWarning}
        />
        <View style={{ flex: 1 }}>
          <T variant="small" color={colors.textStrong} numberOfLines={1}>
            {title}
          </T>
          {line !== title && (
            <T variant="caption" color={colors.textSecondary} numberOfLines={1}>
              {line}
            </T>
          )}
        </View>
        <Icon name="chevron.down" size={iconSize.inline} color={colors.textMuted} />
      </Pressable>
    </Animated.View>
  );
}

export function ChatView({
  id,
  at,
  conversation,
  compose = false,
  embedded = false,
  pages = true,
  notice,
}: {
  id: string;
  at?: string;
  /** The conversation `at` was said in: opened first when another is on screen. */
  conversation?: string;
  /** Said once, as the chat opens (what a share couldn't attach). */
  notice?: string;
  /** Opened to write (the "New message" quick action): the field has the keyboard. */
  compose?: boolean;
  embedded?: boolean;
  /**
   * Its two pages, Chat and Activity (`ChatPages`). Off where Activity has
   * a pane of its own beside the chat (the unfolded screen).
   */
  pages?: boolean;
}) {
  const comp = useComputer();
  const colors = useColors();
  const styles = useStyles();
  const ripple = useRipple();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const agent = useApp((s) => s.overview?.agents.find((a) => a.id === id));
  // The header's ring: the current 5-hour window, as the engine reported it. None without a reading.
  const { quotas, now: quotaNow } = useQuotas();
  const ring = agent ? ringPercent(quotas, agent.engine, quotaNow) : null;
  const hasOverview = useApp((s) => !!s.overview);
  // The conversation on screen (`lib/conversations`): its own chat, on a
  // Mac that keeps several; the agent's one chat on an older one.
  const offered = useApp((s) => conversationsOffered(s.welcome));
  const viewing = useApp((s) => s.viewing[id]);
  const conversations = useApp((s) => s.conversations[id]);
  const chatKey = chatKeyFor(id, viewing, offered);
  const chat = useApp((s) => (chatKey ? s.chats[chatKey] : undefined));
  // A reply streaming in another of its conversations is that one's.
  const elsewhere =
    offered && !!viewing && (agent?.conversations?.loaded ?? FIRST_CONVERSATION) !== viewing;
  const liveDraft = useApp((s) => s.drafts[id]);
  const draft = elsewhere ? undefined : liveDraft;
  const pending = useApp((s) => s.pending[id] ?? NONE);
  const connected = useApp((s) => s.link.kind === 'connected');
  const goneFor = useFreshGone(id, !agent && hasOverview && connected);
  // What the screen shows and enables: a short drop changes nothing here.
  const live = useLinkLive();
  const macName = useApp((s) => s.credentials?.name) ?? comp.your;
  const list = useRef<FlatList<Item>>(null);
  // Following the newest line, or let go to read back (lib/follow.ts).
  const [follow, setFollow] = useState<Follow>(FOLLOWING);
  const [far, setFar] = useState(false);
  // The keyboard's lift, as the list's top inset: where the newest end is now.
  const insetTop = useRef(0);
  // A finger on the list, or its fling still running: only that lets go.
  const touch = useRef<Touch>(UNTOUCHED);
  const [listHeight, setListHeight] = useState(0);
  // The pin and the list together: the room a card is measured against, the
  // same whether the pin shows or not.
  const [roomHeight, setRoomHeight] = useState(0);
  // The pending card that said it can't fit whole with its question.
  const [pinFor, setPinFor] = useState<string | null>(null);
  const [fieldHeight, setComposerHeight] = useState(90);
  // The live row above the field, while a turn runs: part of what the list ends above.
  const [liveHeight, setLiveHeight] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [toast, setToast] = useState<string | null>(notice ?? null);
  const [selecting, setSelecting] = useState<AgentMessage | null>(null);
  // A search hit to land on: paged in, scrolled to, and lit up once.
  const [target, setTarget] = useState<string | null>(null);
  // The rows on screen: "Needs your OK ↓" says nothing while its card is one of them.
  const [inView, setInView] = useState<ReadonlySet<string>>(NO_KEYS);
  // eslint-disable-next-line react-hooks/refs -- a ref the render owns, read and written outside React state on purpose (gesture and arrival bookkeeping)
  const onViewable = useRef<NonNullable<FlatListProps<Item>['onViewableItemsChanged']>>(
    ({ viewableItems }) => setInView(new Set(viewableItems.map((v) => v.key)))
  ).current;

  // Rows near the screen: what a picture waits for, and what a redraw covers.
  const [nearRows] = useState(createNearRows);

  // On screen: the Mac clears its unread and holds this agent's alerts.
  useFocusEffect(
    useCallback(() => {
      setOpenChat(id);
      return () => setOpenChat(null);
    }, [id])
  );

  const showError = useCallback((text: string) => {
    announce(text, true);
    setToast(text);
    setTimeout(() => setToast((t) => (t === text ? null : t)), 4000);
  }, []);

  // Said once on opening (what a share couldn't attach): shown from the first frame.
  useEffect(() => {
    if (!notice) return;
    announce(notice, true);
    const timer = setTimeout(() => setToast((t) => (t === notice ? null : t)), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Which conversation it opens on: where the user last was.
  useEffect(() => {
    if (connected && offered && !viewing)
      ensureViewing(id).catch((e: unknown) => showError(describeError(e)));
  }, [connected, offered, viewing, id, showError]);

  // First open, or after a snapshot made the cached copy stale.
  useEffect(() => {
    if (connected && agent && chatKey && !chat?.loaded)
      loadLatest(chatKey).catch((e: unknown) => showError(describeError(e)));
  }, [connected, chat?.loaded, chatKey, showError, agent]);

  const stored = chat?.messages ?? NONE;
  // A card that repeats the reply above it keeps the words; the reply shrinks to a line.
  const messages = useMemo(() => foldResultReplies(stored), [stored]);
  // "Setting up your team" is a row like a message, where it was posted.
  const setup = useApp((s) => (agent?.isMain && showsSetup(s.teamSetup) ? s.teamSetup : null));
  const setupAt = useMemo(() => (setup ? setupAnchor(setup, messages) : null), [setup, messages]);
  // What a rewind passed over: folded into one row each, opened on a tap.
  const rewinds = useMemo(
    () => conversations?.items.find((c) => c.id === viewing)?.rewinds,
    [conversations, viewing]
  );
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(NO_KEYS);
  const toggleFold = useCallback((rewindId: string) => {
    haptic.select();
    setOpenFolds((open) => {
      const next = new Set(open);
      if (next.has(rewindId)) next.delete(rewindId);
      else next.add(rewindId);
      return next;
    });
  }, []);
  // What it said on the way and sent teammates mid-turn belongs to the turn's
  // steps (the sheet), not the conversation (`turnSideLines`, as on the desk).
  const running = elsewhere ? undefined : runningWork(agent);
  // Chat or Activity; the live row and "Worked …" turn to Activity, on that turn.
  const paged = useChatPages(elsewhere ? undefined : agent, pages);
  const onActivity = pages && paged.page === 'activity';
  const waitingCount = useActivityCount(id, chatKey);
  const outerPages = useActivityPages();
  const ownPages = useMemo(() => ({ open: paged.open }), [paged.open]);
  const aside = useMemo(
    () => [...turnSideLines(messages, running, target).hidden].join(' '),
    [messages, running, target]
  );
  // The same array while the same lines are out: a status event redraws no row.
  const said = useMemo(() => {
    if (!aside) return messages;
    const hidden = new Set(aside.split(' '));
    return messages.filter((m) => !hidden.has(m.id));
  }, [messages, aside]);
  const { items, liveLabel } = useMemo<{ items: Item[]; liveLabel: string | null }>(() => {
    if (!agent) return { items: [], liveLabel: null };
    // While a turn runs, its one line is the row above the composer.
    const { items: rows, label } = liftWorking(chatItems(agent, said, pending, draft));
    const withSetup = setup && chat?.loaded ? withSetupCard(rows, setupAt, !!chat.more) : rows;
    return { items: foldRewoundItems(withSetup, rewinds, openFolds), liveLabel: label };
  }, [agent, said, draft, pending, setup, setupAt, chat?.loaded, chat?.more, rewinds, openFolds]);
  // What came in while this chat was open rises in; the chat as it loads,
  // and older history fetched by scrolling back, hold still.
  const itemKeys = useMemo(() => items.map((i) => i.key), [items]);
  useEffect(() => nearRows.update(itemKeys, inView), [nearRows, itemKeys, inView]);
  const arrived = useArrivedKeys(itemKeys, !!chat?.loaded);
  // In a pane too short for a whole card, the question it's asking stays
  // pinned at the top, so the answers at the bottom never stand alone. Only
  // a card this phone can answer: an import's review is answered on the Mac.
  const card = useMemo(() => pendingApproval(messages), [messages]);
  // A new agent's welcome is up and you haven't said anything: its starters.
  const firstOpen =
    !!agent &&
    !agent.isMain &&
    agent.status.state === 'idle' &&
    pending.length === 0 &&
    showsStarters(agent, messages);
  // The Chief's stored greeting is all there is: the desk's three ideas under it.
  const chiefFirst = !!agent && pending.length === 0 && chiefGreetingOnly(agent, messages);
  const [focusKey, setFocusKey] = useState(0);
  // The header must agree with the card: an approval in the chat is "needs you",
  // even in the beat before the status event says so.
  const asking = !!card;
  // Only the newest change card of the agent's open copy offers Keep / Discard.
  const liveCopyCard = useMemo(() => {
    const id = agent?.copy?.id;
    if (!id) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].kind === 'changes' && messages[i].changes?.copy?.id === id)
        return messages[i].id;
    }
    return null;
  }, [messages, agent?.copy?.id]);
  // Each result's newest version is drawn in full; older ones fold.
  const newestResult = useMemo(() => new Set(newestResults(messages).values()), [messages]);
  // Blocks that ask (choices, Pick this, a form): answered by the user's next
  // message, a send still on its way included. An answer is an ordinary send;
  // from outside text it only goes into the composer, for the user to send.
  const answers = useMemo(() => blockAnswers(messages, pending), [messages, pending]);
  const blockReplies = useMemo<BlockReplies>(
    () => ({
      answerOf: (messageId) => answers.get(messageId) ?? null,
      newest: pending.length ? null : newestSaid(messages),
      reply: (agentId, text, stageOnly) => {
        if (stageOnly) {
          setComposer(agentId, { text });
          return;
        }
        send(agentId, text).catch((e: unknown) => showError(describeError(e)));
      },
    }),
    [answers, messages, pending.length, showError]
  );
  // Every picture in the chat, for the viewer to page through.
  const gallery = useMemo(() => chatGallery(messages), [messages]);
  // The failure that ended the last turn, with nothing said since: only it
  // says "send a message to try again".
  const latestFailure = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const kind = messages[i].kind;
      if (kind === 'error') return messages[i].id;
      if (kind === 'user' || kind === 'agent' || kind === 'check_in') return null;
    }
    return null;
  }, [messages]);
  const pinQuestion = !!card?.approval && pinFor === card.id;
  const reportPin = useCallback(
    (cardId: string, needsPin: boolean) =>
      setPinFor((now) => (needsPin ? cardId : now === cardId ? null : now)),
    []
  );
  const pane = useMemo<Pane>(
    () => ({
      height: listHeight,
      room: roomHeight,
      candidate: card?.id ?? null,
      pinnedId: pinQuestion && card ? card.id : null,
      report: reportPin,
    }),
    [listHeight, roomHeight, card, pinQuestion, reportPin]
  );
  // A phone in landscape: the notch or the Dynamic Island is at a side.
  const showLive = liveLabel !== null && agent?.status.state === 'working';
  // What the list ends above: the field, and the live row over it.
  const composerHeight = fieldHeight + (showLive ? liveHeight : 0);
  const side = embedded ? { left: 0, right: 0 } : { left: insets.left, right: insets.right };
  const newest = newestSignature(items[0]);
  // The page is read again when the turn's state or its newest recorded line
  // moves on: never per streamed word or working label, each of which would
  // be a request to the Mac.
  const pageTurn = `${agent?.status?.state ?? ''}:${messages[messages.length - 1]?.id ?? ''}`;
  // Read by the scroll handler, which outlives a render.
  const newestRef = useRef(newest);
  useLayoutEffect(() => {
    newestRef.current = newest;
  }, [newest]);

  // The pill and the toast ride the keyboard with the composer, as KeyboardStickyView does.
  const keyboard = useReanimatedKeyboardAnimation();
  // Up, the composer gives its home-indicator inset back to the keyboard, all
  // but `keyboardGap`: the same few points above the keys as above the bar.
  // The list's lift and the riders below use the same figure, so all of them
  // move together, frame for frame with the keyboard.
  const lift = embedded ? 0 : Math.max(0, Math.max(insets.bottom, space.sm) - composer.keyboardGap);
  const overKeyboard = useAnimatedStyle(() => ({
    transform: [
      {
        translateY: keyboard.height.value + interpolate(keyboard.progress.value, [0, 1], [0, lift]),
      },
    ],
  }));

  /** To the newest line, wherever the keyboard has put it, and following it again. */
  const toNewest = useCallback((animated = true) => {
    // This jump stops any fling, and iOS says nothing when a fling is cut short.
    touch.current = { ...touch.current, flinging: false };
    setFollow(toEnd());
    setFar(false);
    list.current?.scrollToOffset({ offset: endOffset(insetTop.current), animated });
  }, []);

  // A search hit: its conversation first (once: switching away after stays
  // switched), then paged in from that conversation's chat, once.
  const switchedFor = useRef<string | null>(null);
  const landedOn = useRef<string | null>(null);
  useEffect(() => {
    if (!at || !connected || landedOn.current === at) return;
    const step = jumpStep(id, conversation, viewing, offered);
    if (step.kind === 'wait') return;
    if (step.kind === 'switch') {
      if (switchedFor.current === at) return;
      switchedFor.current = at;
      openConversation(id, step.to).catch((e: unknown) => showError(describeError(e)));
      return;
    }
    let live = true;
    loadUntil(step.key, at).then(
      (found) => {
        if (!live) return;
        landedOn.current = at;
        if (found) setTarget(at);
        else showError('That message is too far back to open here.');
      },
      (e: unknown) => live && showError(describeError(e))
    );
    return () => {
      live = false;
    };
  }, [at, id, conversation, viewing, offered, connected, showError]);

  // A new card that asks, landing while you're at or near the newest line:
  // its answers come into view (inverted list: viewPosition 0 puts the card's
  // bottom edge, Deny · Allow, at the bottom of the pane).
  const distance = useRef(0);
  /** Where the last scroll to a row wanted it: a retry (row not measured yet) keeps it. */
  const wantedPosition = useRef(0.5);
  const itemsRef = useRef(items);
  useLayoutEffect(() => {
    itemsRef.current = items;
  }, [items]);
  const seenCards = useRef<ReadonlySet<string> | undefined>(undefined);
  const cardId = card?.id ?? null;
  // Every card waiting, so one that was already there never counts as new.
  const waitingKey = useMemo(() => pendingApprovalIds(messages).join(' '), [messages]);
  const loaded = !!chat?.loaded;
  useEffect(() => {
    if (!loaded) return;
    const before = seenCards.current;
    seenCards.current = seeCards(before, waitingKey ? waitingKey.split(' ') : []);
    if (at || !revealsCard(before, cardId, distance.current)) return;
    if (!itemsRef.current.some((i) => i.key === cardId)) return;
    // Found again when it fires: a row above it (the working line) can come
    // or go in between, and a stale index scrolled to the wrong row.
    const timer = setTimeout(() => {
      const index = itemsRef.current.findIndex((i) => i.key === cardId);
      if (index < 0) return;
      wantedPosition.current = 0;
      list.current?.scrollToIndex({ index, viewPosition: 0, animated: true });
    }, 80);
    return () => clearTimeout(timer);
  }, [cardId, loaded, at, waitingKey]);

  const targetIndex = target ? items.findIndex((i) => isRowFor(i, target)) : -1;
  useEffect(() => {
    if (targetIndex < 0) return;
    const timer = setTimeout(() => {
      wantedPosition.current = 0.5;
      list.current?.scrollToIndex({ index: targetIndex, viewPosition: 0.5, animated: true });
    }, 60);
    return () => clearTimeout(timer);
  }, [targetIndex]);

  const older = useCallback(() => {
    if (!chat?.loaded || !chat.more || loadingOlder || !connected) return;
    setLoadingOlder(true);
    loadOlder(chatKey ?? id)
      .catch((e: unknown) => showError(describeError(e)))
      .finally(() => setLoadingOlder(false));
  }, [chat, loadingOlder, connected, id, chatKey, showError]);

  // The bar's Continue: to the card where it was posted (paging back to it
  // if it's older than what's loaded), lit once.
  const [findSetup, setFindSetup] = useState(false);
  const setupShown = items.some((i) => i.key === SETUP_KEY);
  useEffect(() => {
    if (!findSetup) return;
    if (setupShown) {
      setFindSetup(false);
      setTarget(SETUP_KEY);
      const timer = setTimeout(() => setTarget((t) => (t === SETUP_KEY ? null : t)), 2000);
      return () => clearTimeout(timer);
    }
    if (chat?.more) older();
    else setFindSetup(false);
  }, [findSetup, setupShown, chat?.more, older]);

  const renderScroll = useCallback(
    (props: ScrollViewProps) => (
      <KeyboardChatScrollView
        {...props}
        inverted
        offset={lift}
        onContentInsetChange={(inset) => {
          insetTop.current = inset.top;
        }}
      />
    ),
    [lift]
  );

  // Reply: the Mac fills the quote from its own log (`messages.reply`); a Mac without it offers none.
  const canReply = useServed('agents.send', MAC_FEATURES.replyToMessage);
  // A swipe to reply never starts while the list scrolls (Reply.tsx, lib/reply swipeDecision).
  const scrollMoving = useSharedValue(false);
  const scrollMovedAt = useSharedValue(0);
  const scrollGuard = useMemo(
    () => ({ moving: scrollMoving, movedAt: scrollMovedAt }),
    [scrollMoving, scrollMovedAt]
  );
  const replyActions = useMemo<ReplyActions | null>(() => {
    if (!canReply) return null;
    return {
      onReply: (messageId) => {
        const m = getApp().chats[chatKey ?? id]?.messages.find((x) => x.id === messageId);
        const ref = m
          ? replyRefFor(m, getApp().overview?.agents.find((a) => a.id === id)?.name ?? '')
          : null;
        if (!ref) return;
        setComposer(id, { replying: ref });
        setFocusKey((k) => k + 1);
      },
      onJump: (messageId) => {
        if (!itemsRef.current.some((i) => isRowFor(i, messageId))) return false;
        haptic.select();
        setTarget(messageId);
        setTimeout(() => setTarget((t) => (t === messageId ? null : t)), 2000);
        return true;
      },
      has: (messageId) => !!getApp().chats[chatKey ?? id]?.messages.some((x) => x.id === messageId),
    };
  }, [canReply, chatKey, id]);

  const onMessageAction = useCallback(
    (m: AgentMessage) => {
      haptic.select();
      const remember = canCall('agents.memoryChange') && canCall('agents.memorySuggest');
      const here = viewing ?? FIRST_CONVERSATION;
      const now = getApp().overview?.agents.find((a) => a.id === id);
      const state = {
        working: !!now && now.status.state !== 'idle',
        driven: !!now?.takeover,
        agentName: now?.name ?? 'It',
      };
      const project = now ? copyProject(now) : null;
      // Going back in place waits for the turn in progress; a fork never does.
      const blocked = (action: 'edit' | 'fork' | 'rewind') => {
        const why = goBackBlocked(action, state);
        if (why) showError(why);
        return !!why;
      };
      // The time it was sent lives here, not under every bubble.
      showActions(
        sentAt(m.ts),
        messageActions(
          m,
          remember,
          canGoBack() && m.kind === 'user',
          canReply && !!replyRefFor(m, state.agentName)
        ),
        (action: MessageAction) => {
          switch (action) {
            case 'reply':
              replyActions?.onReply(m.id);
              break;
            case 'edit':
              if (blocked('edit')) break;
              setComposer(id, {
                text: m.text,
                editing: { messageId: m.id, conversation: here },
              });
              setFocusKey((k) => k + 1);
              break;
            case 'rewind': {
              if (blocked('rewind')) break;
              const c = rewindConfirm(state.agentName, m.text, project, pageOf(id, here)?.title);
              choose(
                c.title,
                [
                  {
                    label: c.confirm,
                    run: () =>
                      void rewindConversation(id, here, m.id).catch((e: unknown) =>
                        showError(describeError(e))
                      ),
                  },
                ],
                c.body
              );
              break;
            }
            case 'fork': {
              const c = forkConfirm(state.agentName, m.text, project);
              choose(
                c.title,
                [
                  {
                    label: c.confirm,
                    run: () =>
                      void forkConversation(id, here, m.id).catch((e: unknown) =>
                        showError(describeError(e))
                      ),
                  },
                ],
                c.body
              );
              break;
            }
            case 'copy':
              void Clipboard.setStringAsync(m.kind === 'agent' ? plainText(m.text) : m.text);
              haptic.success();
              break;
            case 'copyMarkdown':
              void Clipboard.setStringAsync(m.text);
              haptic.success();
              break;
            case 'quote':
              addQuote(id, m.kind === 'agent' ? plainText(m.text) : m.text);
              break;
            case 'select':
              setSelecting(m);
              break;
            case 'remember':
              router.push({ pathname: '/remember', params: { id, messageId: m.id } });
              break;
          }
        }
      );
    },
    [id, router, showError, viewing, canReply, replyActions]
  );

  const openPath = useCallback(
    (path: string) => {
      if (!connected) return showError(`Opening files needs ${macName}.`);
      setToast(`Getting ${path.split('/').pop()} from ${macName}…`);
      fetchPath(id, path).then(
        (file) => {
          setToast(null);
          return preview(file.uri, file.mime);
        },
        (e: unknown) => {
          haptic.error();
          showError(describeError(e));
        }
      );
    },
    [connected, id, macName, showError]
  );

  const controlsNow = useControlsNow(agent);
  const tasksNow = agent?.tasks ? taskMenuLine(agent.tasks) : undefined;

  // The working row's Review: the first waiting card, its answers in reach.
  const reviewNeeds = useCallback(() => {
    const card = messages.find((m) => m.approval?.status === 'pending');
    if (!card) return;
    const index = items.findIndex((i) => i.key === card.id);
    if (index < 0) return;
    wantedPosition.current = 0;
    list.current?.scrollToIndex({ index, viewPosition: 0, animated: true });
  }, [messages, items]);
  // The header sheet's Review lands here once the sheet is down.
  useEffect(() => onJumpToFirstCard(id, reviewNeeds), [id, reviewNeeds]);

  if (!agent) {
    // Only the Mac, asked just now, can say an agent is gone: a saved list may
    // predate it, and a live one may have missed the event that added it.
    if (hasOverview && connected && goneFor === id) {
      return <Gone embedded={embedded} macName={macName} onBack={() => router.back()} />;
    }
    // Opened from an alert with nothing saved: say why it's empty, never a bare spinner.
    return (
      <View style={styles.center}>
        {!embedded && <Stack.Screen options={{ title: 'Conversation' }} />}
        {live ? <Spinner /> : <LinkProblem what="Your conversations" macName={macName} />}
      </View>
    );
  }

  // Embedded (beside the list) the title takes the row's flex, not the bar's budget.
  const openSheet = () => router.push({ pathname: '/agent/[id]', params: { id } });
  const openNow = () => router.push({ pathname: '/agent-now', params: { id } });
  const header = <Header agent={agent} buttons={0} onOpen={openNow} status={embedded} />;
  const openUsage = () => router.push({ pathname: '/usage', params: { id } });
  const openConversations = () => router.push({ pathname: '/conversations', params: { id } });
  const openControls = () => router.push({ pathname: '/controls', params: { id } });
  const moreActions = headerActions(agent.name, ring?.percent, controlsNow, tasksNow);
  const openMore = () =>
    showActions(undefined, moreActions, (a) =>
      a === 'tasks'
        ? router.push({ pathname: '/tasks', params: { id } })
        : a === 'usage'
          ? openUsage()
          : a === 'conversations'
            ? openConversations()
            : a === 'controls'
              ? openControls()
              : openSheet()
    );
  const urgentBelow =
    !follow.pinned &&
    (needsYouHere(agent, chat?.messages) || asking) &&
    !messages.some((m) => m.approval?.status === 'pending' && inView.has(m.id));
  const pill = pillFor(follow, far ? FAR + 1 : 0, newest, urgentBelow);

  return (
    <ActivityPagesContext.Provider value={pages ? ownPages : outerPages}>
    <View style={{ flex: 1 }}>
      {embedded ? (
        <View style={styles.embeddedHeader}>
          <View style={{ flex: 1 }}>{header}</View>
          {TALK_OFFERED && (
            <IconButton
              name="waveform"
              label={`Talk to ${agent.name}`}
              onPress={() => router.push({ pathname: '/talk', params: { id } })}
            />
          )}
          <IconButton name="ellipsis.circle" label="More" fallback="⋯" onPress={openMore} />
        </View>
      ) : (
        <ChatHeader agent={agent} ringPercent={ring?.percent} ringTone={ring?.tone} />
      )}
      {/* This conversation's living page, kept current by the agent (`agents/page.rs`). */}
      <ConversationPage
        agentId={agent.id}
        conversation={offered ? (viewing ?? conversations?.current) : FIRST_CONVERSATION}
        turn={pageTurn}
        side={side}
        onError={showError}
      />
      {pages && (
        <ChatPagesSwitch
          page={paged.page}
          count={waitingCount}
          onChange={paged.select}
          side={side}
        />
      )}
      <View style={{ flex: 1 }} onLayout={(e) => setRoomHeight(e.nativeEvent.layout.height)}>
        {pinQuestion && card?.approval && (
          <PinnedQuestion
            title={card.approval.title}
            line={askingLine(card.approval)}
            inset={side}
            onPress={() => {
              const index = items.findIndex((i) => i.key === card.id);
              // The card's bottom edge to the bottom of the pane: its answers in reach.
              if (index < 0) return;
              wantedPosition.current = 0;
              list.current?.scrollToIndex({ index, viewPosition: 0, animated: true });
            }}
          />
        )}
        <ActivityChatContext.Provider value={chatKey}>
          <ReplyContext.Provider value={replyActions}>
            <ScrollGuardContext.Provider value={scrollGuard}>
              <BlockRepliesContext.Provider value={blockReplies}>
                <PathContext.Provider value={openPath}>
                  <GalleryContext.Provider value={gallery}>
                    <NearRowsContext.Provider value={nearRows}>
                      <PaneContext.Provider value={pane}>
                        <Animated.FlatList
                          ref={list}
                          inverted
                          // Under the Activity page it keeps its place, unseen and unread.
                          accessibilityElementsHidden={onActivity}
                          importantForAccessibility={
                            onActivity ? 'no-hide-descendants' : 'auto'
                          }
                          data={items}
                          keyExtractor={(i) => i.key}
                          // No itemLayoutAnimation: on iOS a row's glide left the pictures
                          // inside it unpainted (result cards drew as blank space, never
                          // on the web build, where it was always off). docs/mobile.md.
                          onLayout={(e: LayoutChangeEvent) =>
                            setListHeight(e.nativeEvent.layout.height)
                          }
                          // Let go to read back: the rows on screen hold still while the
                          // newest grows or arrives below them. Following: none, so the
                          // inverted list keeps the newest line on the composer.
                          maintainVisibleContentPosition={holdFor(follow)}
                          renderItem={({ item, index }) => (
                            <RowKeyContext.Provider value={item.key}>
                              <ItemView
                                item={item}
                                // Lines one after another sit at the Line gap, not a paragraph apart.
                                afterLine={
                                  index + 1 < items.length
                                    ? isLineItem(items[index + 1])
                                    : !!chat?.loaded && !chat.more
                                }
                                agent={agent}
                                liveCopyCard={liveCopyCard}
                                newestResult={newestResult}
                                latestFailure={latestFailure}
                                onError={showError}
                                onLongPress={onMessageAction}
                                onToggleFold={toggleFold}
                                onReview={reviewNeeds}
                                lit={!!target && isRowFor(item, target)}
                                arrived={arrived.has(item.key)}
                              />
                            </RowKeyContext.Provider>
                          )}
                          onScrollToIndexFailed={(info) => {
                            // Not measured yet: get near it, then try again once it's laid out,
                            // where it was wanted. Always centring here put a tall card's
                            // Deny · Allow below the pane: the chat "scrolled above the card".
                            const viewPosition = wantedPosition.current;
                            list.current?.scrollToOffset({
                              offset: info.averageItemLength * info.index,
                              animated: false,
                            });
                            setTimeout(
                              () =>
                                list.current?.scrollToIndex({
                                  index: info.index,
                                  viewPosition,
                                  animated: true,
                                }),
                              120
                            );
                          }}
                          renderScrollComponent={renderScroll}
                          contentContainerStyle={[
                            styles.content,
                            {
                              paddingLeft: space.lg + side.left,
                              paddingRight: space.lg + side.right,
                            },
                          ]}
                          keyboardDismissMode="interactive"
                          keyboardShouldPersistTaps="handled"
                          onEndReached={older}
                          onEndReachedThreshold={0.6}
                          onViewableItemsChanged={onViewable}
                          viewabilityConfig={VIEWABILITY}
                          onScrollBeginDrag={() => {
                            scrollGuard.moving.set(true);
                            touch.current = touched(touch.current, 'dragStart');
                          }}
                          onScrollEndDrag={() => {
                            scrollGuard.moving.set(false);
                            scrollGuard.movedAt.set(Date.now());
                            touch.current = touched(touch.current, 'dragEnd');
                          }}
                          onMomentumScrollBegin={() => {
                            scrollGuard.moving.set(true);
                            touch.current = touched(touch.current, 'momentumStart');
                          }}
                          onMomentumScrollEnd={() => {
                            scrollGuard.moving.set(false);
                            scrollGuard.movedAt.set(Date.now());
                            touch.current = touched(touch.current, 'momentumEnd');
                          }}
                          onScroll={(e) => {
                            scrollGuard.movedAt.set(Date.now());
                            // The offset and its inset from the same instant (lib/follow).
                            const inset = insetFor(
                              e.nativeEvent.contentInset?.top,
                              insetTop.current,
                              Platform.OS === 'ios'
                            );
                            insetTop.current = inset;
                            const d = fromEnd(e.nativeEvent.contentOffset.y, inset);
                            distance.current = d;
                            const byUser = byFinger(touch.current);
                            // Bail-outs keep these from re-rendering on every event.
                            setFollow((now) => scrolled(now, d, newestRef.current, byUser));
                            setFar(d > FAR);
                          }}
                          scrollEventThrottle={32}
                          initialNumToRender={16}
                          maxToRenderPerBatch={12}
                          windowSize={13}
                          // Inverted: the header sits at the newest end, under the welcome.
                          ListHeaderComponent={
                            firstOpen && agent.starters ? (
                              <Starters
                                starters={agent.starters}
                                onSend={(text) => {
                                  haptic.light();
                                  send(agent.id, text).catch((e: unknown) =>
                                    showError(describeError(e))
                                  );
                                }}
                              />
                            ) : chiefFirst ? (
                              <ChiefStarters
                                onPick={(idea) => {
                                  haptic.select();
                                  // Typed in for you to finish: nothing goes until you press Send.
                                  setComposer(agent.id, { text: idea.text });
                                  setFocusKey((k) => k + 1);
                                }}
                              />
                            ) : undefined
                          }
                          ListFooterComponent={
                            chat?.loaded && !chat.more ? (
                              <Line text={`Start of your conversation with ${agent.name}`} />
                            ) : chat?.loaded ? (
                              <View style={styles.start}>{loadingOlder && <Spinner />}</View>
                            ) : undefined
                          }
                          ListEmptyComponent={
                            chat?.loaded ? undefined : (
                              <View style={[styles.start, { transform: [{ scaleY: -1 }] }]}>
                                {live ? (
                                  <Spinner />
                                ) : (
                                  // Nothing saved for this chat and the Mac away: why, and what to do.
                                  <LinkProblem what="Your conversations" macName={macName} />
                                )}
                              </View>
                            )
                          }
                        />
                      </PaneContext.Provider>
                    </NearRowsContext.Provider>
                  </GalleryContext.Provider>
                </PathContext.Provider>
              </BlockRepliesContext.Provider>
            </ScrollGuardContext.Provider>
          </ReplyContext.Provider>
        </ActivityChatContext.Provider>
        {/* Under the header: older words fade up into it. */}
        <EdgeFade edge="top" color={colors.surfaceApp} />
        {/* The Activity page, where the messages are; the composer stays under both. */}
        {onActivity && (
          <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.surfaceApp }]}>
            <ActivityPane
              agentId={id}
              chatKey={chatKey}
              turn={paged.turn}
              onReview={() => {
                paged.select('chat', true);
                reviewNeeds();
              }}
            />
          </View>
        )}
      </View>
      {/* Above the composer, riding the keyboard with it: newest words fade down into it. */}
      <EdgeFade
        edge="bottom"
        color={colors.surfaceApp}
        bottom={composerHeight}
        lifted={overKeyboard}
      />
      {pill && !onActivity && (
        <Animated.View
          entering={ZoomIn.duration(160)}
          exiting={ZoomOut.duration(120)}
          style={[
            styles.jumpWrap,
            { bottom: composerHeight + space.lg, right: space.lg + side.right },
            overKeyboard,
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              pill.says === 'urgent'
                ? 'Needs your OK. Jump to it'
                : pill.says === 'new'
                  ? 'New messages below. Jump to the newest'
                  : 'Jump to the newest'
            }
            android_ripple={ripple}
            onPress={() => toNewest()}
            // Neutral like any jump control: an amber dot says it's waiting on you, not a fill.
            style={({ pressed }) => [styles.jump, pressed && Platform.OS === 'ios' && PRESSED]}
          >
            {pill.says === 'urgent' && (
              <View style={{ marginLeft: space.xs }}>
                <Dot color={colors.accentWarning} />
              </View>
            )}
            <Icon
              name="arrow.down"
              size={iconSize.body}
              color={colors.textPrimary}
              fallback={<T>↓</T>}
            />
            {!!pill.says && (
              <T
                variant="small"
                color={colors.textPrimary}
                maxFontSizeMultiplier={chromeScale}
                style={{ fontFamily: fonts.medium, marginRight: space.xs }}
              >
                {pill.says === 'urgent' ? 'Needs your OK' : 'New'}
              </T>
            )}
          </Pressable>
        </Animated.View>
      )}
      {toast && (
        <Animated.View
          entering={FadeInDown.duration(180)}
          exiting={FadeOut.duration(150)}
          style={[
            styles.toast,
            overKeyboard,
            {
              bottom: composerHeight + space.md + (pill ? 52 : 0),
              left: space.lg + side.left,
              right: space.lg + side.right,
            },
          ]}
          accessibilityLiveRegion="polite"
        >
          <T variant="small" color={colors.textStrong}>
            {toast}
          </T>
        </Animated.View>
      )}
      <KeyboardStickyView offset={{ opened: lift }}>
        {/* While a turn runs: what it's doing now, one row that opens its steps. */}
        {showLive && !onActivity && (
          <Animated.View
            entering={FadeIn.duration(250)}
            onLayout={(e: LayoutChangeEvent) => setLiveHeight(e.nativeEvent.layout.height)}
            style={[
              styles.liveRow,
              { paddingLeft: space.lg + side.left, paddingRight: space.lg + side.right },
            ]}
          >
            <ActivityChatContext.Provider value={chatKey}>
              <LiveStep agent={agent} label={liveLabel} />
            </ActivityChatContext.Provider>
          </Animated.View>
        )}
        <Composer
          agent={agent}
          autoFocus={compose}
          connected={live}
          macName={macName}
          onError={showError}
          onHeight={setComposerHeight}
          side={side}
          onSent={() => toNewest()}
          onOpenSetup={() => setFindSetup(true)}
          focusKey={focusKey}
        />
      </KeyboardStickyView>
      <SelectSheet
        message={selecting}
        onClose={() => setSelecting(null)}
        onQuote={(text) => {
          addQuote(id, text);
          setSelecting(null);
        }}
      />
    </View>
    </ActivityPagesContext.Provider>
  );
}

/**
 * Memoised: the chat re-renders as it lays out (its height, the composer's,
 * the rows in view), several times while it opens, and each of those drew
 * every row again. And by `sameRow`: a turn's every step is a new agent.
 */
const ItemView = memo(function ItemView({
  item,
  agent,
  liveCopyCard,
  newestResult,
  latestFailure,
  onError,
  onLongPress,
  onToggleFold,
  onReview,
  lit,
  afterLine,
  arrived,
}: ItemProps) {
  const styles = useStyles();
  const drawn =
    item.kind === 'message' ? (
      <MessageRow
        message={item.message}
        agent={agent}
        queued={isQueued(item.message, agent)}
        liveCopy={item.message.id === liveCopyCard}
        newestResult={!item.message.result || !!newestResult?.has(item.message.id)}
        latestFailure={item.message.id === latestFailure}
        onError={onError}
        onLongPress={onLongPress}
      />
    ) : item.kind === 'day' ? (
      <DaySeparator label={item.label} />
    ) : item.kind === 'pending' ? (
      <PendingRow pending={item.pending} />
    ) : item.kind === 'draft' ? (
      <DraftRow id={item.key} text={item.text} />
    ) : item.kind === 'room' ? (
      <RoomFoldRow fold={item.fold} />
    ) : item.kind === 'rewound' ? (
      <RewoundRow item={item} onToggle={onToggleFold} />
    ) : item.kind === 'rewound-end' ? (
      <RewoundEnd />
    ) : item.kind === 'setup' ? (
      <TeamSetupCard chief={agent.name} onError={onError} />
    ) : (
      <WorkingRow
        label={item.label}
        agent={agent}
        onError={onError}
        needsOk={item.needsOk && onReview ? { onReview } : undefined}
      />
    );
  // One row that can't be drawn says so in a Line; the chat goes on.
  const body = <RowBoundary resetKey={rowResetKey(item)}>{drawn}</RowBoundary>;
  // A run from one side sits close together; a new speaker gets room. A
  // pending send is spaced as its confirmed copy will be, so nothing shifts.
  const grouped = (item.kind === 'message' || item.kind === 'pending') && item.grouped;
  // Yours, pending or confirmed: one wrapper for both, so the Mac's answer
  // swaps what's inside it without remounting the row (`SendRise`).
  const yours =
    item.kind === 'pending' || (item.kind === 'message' && item.message.kind === 'user');
  // A meta line about the block above it (what changed, a session started)
  // belongs to that block: it sits close under it, not a paragraph away.
  const attached =
    grouped &&
    item.kind === 'message' &&
    // A live copy's changes are a Card of their own, not a line under the block.
    ((item.message.kind === 'changes' && item.message.id !== liveCopyCard) ||
      (item.message.kind === 'session' &&
        (item.message.session?.event === 'started' || item.message.session?.event === 'sent')));
  const tight = afterLine && isLineItem(item);
  const inner = yours ? (
    <SendRise rise={item.kind === 'pending'}>{body}</SendRise>
  ) : arrived ? (
    <Arrive>{body}</Arrive>
  ) : (
    body
  );
  return (
    <View
      style={[
        styles.item,
        grouped && styles.itemGrouped,
        attached && styles.itemAttached,
        tight && styles.itemAfterLine,
        // The working line sits 10 under the last bubble, as on the desk, not a paragraph away.
        item.kind === 'working' && styles.itemWorking,
        // An opened fold reads as past: one rule down the left, from the
        // "Rewound" row to "End of what was rewound", its lines muted.
        (item.past || item.kind === 'rewound-end' || (item.kind === 'rewound' && item.open)) &&
          styles.past,
      ]}
    >
      {lit && <Glow />}
      {item.past ? <View style={styles.pastBody}>{inner}</View> : inner}
    </View>
  );
}, sameRow);

interface ItemProps {
  afterLine?: boolean;
  /** Came in while the chat was open: it rises in once. */
  arrived?: boolean;
  item: Item;
  agent: Agent;
  liveCopyCard?: string | null;
  newestResult?: Set<string>;
  latestFailure?: string | null;
  onError: (t: string) => void;
  onLongPress: (m: AgentMessage) => void;
  /** A "Rewound" row tapped: its lines shown or folded again. */
  onToggleFold: (rewindId: string) => void;
  /** The working row's Review ("Needs your OK on N"): brings the first waiting card up. */
  onReview?: () => void;
  lit?: boolean;
}

/**
 * What a rewind passed over, folded into one quiet Line: "Rewound · 4
 * messages". A tap shows them in place (the row stays, above them) and
 * folds them again.
 */
function RewoundRow({
  item,
  onToggle,
}: {
  item: Extract<Item, { kind: 'rewound' }>;
  onToggle: (rewindId: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const summary = rewoundSummary(item.count);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: item.open }}
      accessibilityLabel={summary}
      accessibilityHint={item.open ? 'Folds them again' : 'Shows them'}
      onPress={() => onToggle(item.rewindId)}
      style={({ pressed }) => [
        styles.rewound,
        item.open && styles.rewoundOpen,
        pressed && styles.rewoundPressed,
      ]}
    >
      <Icon name="arrow.uturn.left" size={iconSize.inline} color={colors.textSecondary} />
      <T variant="caption" color={colors.textSecondary} maxFontSizeMultiplier={chromeScale}>
        {summary}
      </T>
      <Icon
        name={item.open ? 'chevron.down' : 'chevron.right'}
        size={iconSize.inline}
        color={colors.textSecondary}
      />
    </Pressable>
  );
}

/** Closes an opened fold, so where the past ends is said, not guessed. */
function RewoundEnd() {
  const colors = useColors();
  const styles = useStyles();
  return (
    <T
      variant="caption"
      color={colors.textMuted}
      maxFontSizeMultiplier={chromeScale}
      style={styles.rewoundEnd}
    >
      {REWOUND_END}
    </T>
  );
}

/**
 * A row draws again when its props change, except that an agent whose only
 * news is its turn's progress (the activity line, the timeline) is the same
 * agent to every row but the working one: those draw from whether it's busy
 * and since when (a queued line, a paused card), not from each step. During
 * a turn that's a status event every step, and each one redrew every row.
 */
function sameRow(a: ItemProps, b: ItemProps): boolean {
  const keys = Object.keys(a) as (keyof ItemProps)[];
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) if (k !== 'agent' && a[k] !== b[k]) return false;
  if (a.agent === b.agent) return true;
  if (a.item.kind === 'working') return false;
  return sameButProgress(a.agent, b.agent);
}

function sameButProgress(a: Agent, b: Agent): boolean {
  const keys = Object.keys(a) as (keyof Agent)[];
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) if (k !== 'status' && a[k] !== b[k]) return false;
  return (
    a.status.state === b.status.state &&
    a.status.since === b.status.since &&
    a.status.room === b.status.room
  );
}

/**
 * Whether a row is drawn as a Line (a time, a note, an answered card, a task
 * that started): consecutive Lines collapse to the Line gap.
 */
function isLineItem(item: Item | undefined): boolean {
  if (!item) return false;
  if (item.kind === 'day') return true;
  if (item.kind !== 'message') return false;
  const m = item.message;
  if (m.work || m.result) return false;
  switch (m.kind) {
    case 'note':
    case 'check_in':
      return true;
    case 'session':
      return m.session?.event === 'started' || m.session?.event === 'sent';
    case 'approval':
      return !!m.approval && m.approval.status !== 'pending';
    case 'error':
      return m.failure?.kind === 'usage_limit';
    default:
      return false;
  }
}

/** The row a search hit opened on: lit, then fading back. */
function Glow() {
  const styles = useStyles();
  const opacity = useSharedValue(1);
  useEffect(() => {
    opacity.set(withDelay(900, withTiming(0, { duration: 900 })));
  }, [opacity]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View pointerEvents="none" style={[styles.glow, style]} />;
}

/**
 * Identity only: who this is (name and role). What it's doing is said once in
 * its row on the list and once in the conversation (a bar, the working line,
 * a card), never a third time up here in words; the key only shows it, by
 * how it sits (`agentKeyState`).
 */
/**
 * What the header's controls take, measured on an iPhone 16 Pro (iOS 26):
 * back and its gap on the left, each button of the right-hand glass group
 * and the group's inset. The title stops short of them; a flat 200 let the
 * group sit over the account ("On you@example.co…" under the glass).
 */
const HEADER_LEFT = 80;
const HEADER_PER_BUTTON = 54;
const HEADER_RIGHT_INSET = 24;
export function headerTitleWidth(screen: number, buttons: number): number {
  return Math.max(
    96,
    Math.min(260, screen - HEADER_LEFT - HEADER_RIGHT_INSET - buttons * HEADER_PER_BUTTON)
  );
}

/**
 * The chat's header and its buttons, as the screen's options. Its own memoised
 * component: options built in the chat's render were new objects every
 * render, and each one set the navigator's options again (the stack and its
 * header re-rendered with every streamed word). Now they change only with
 * what the header shows.
 */
const ChatHeader = memo(function ChatHeader({
  agent,
  ringPercent: percent,
  ringTone: tone,
}: {
  agent: Agent;
  ringPercent?: number;
  ringTone?: UsageTone;
}) {
  const styles = useStyles();
  const router = useRouter();
  const accent = useAccent();
  const colors = useColors();
  const id = agent.id;
  const buttons = (TALK_OFFERED ? 1 : 0) + 1;
  const openSheet = () => router.push({ pathname: '/agent/[id]', params: { id } });
  const openNow = () => router.push({ pathname: '/agent-now', params: { id } });
  const header = <Header agent={agent} buttons={buttons} onOpen={openNow} />;
  const openUsage = () => router.push({ pathname: '/usage', params: { id } });
  const openConversations = () => router.push({ pathname: '/conversations', params: { id } });
  const openTalk = () => router.push({ pathname: '/talk', params: { id } });
  // Usage, Conversations and About live behind one ⋯ so the title has room
  // (Julian, 2026-11-10: the 17% pill crowded the bar). The figure rides along
  // as the Usage row's subtitle; a usage line in the chat still says when it's low.
  const controlsNow = useControlsNow(agent);
  const tasksNow = agent?.tasks ? taskMenuLine(agent.tasks) : undefined;
  const openControls = () => router.push({ pathname: '/controls', params: { id } });
  const moreActions = headerActions(agent.name, percent, controlsNow, tasksNow);
  const openTasks = () => router.push({ pathname: '/tasks', params: { id } });
  const run = (a: HeaderAction) =>
    a === 'tasks'
      ? openTasks()
      : a === 'usage'
        ? openUsage()
        : a === 'conversations'
          ? openConversations()
          : a === 'controls'
            ? openControls()
            : openSheet();
  void tone;
  return (
    <>
      <Stack.Screen
        options={{
          // Back and the header's controls in this agent's colour, not the Chief's.
          headerTintColor: accent.accent,
          headerTitle: () => header,
          // On iOS the system's own bar button (below): a view of ours in its
          // glass got the bar's side padding, so the circle came out wider than tall.
          ...(NATIVE_HEADER_BUTTONS
            ? {}
            : {
                headerRight: () => (
                  <View style={styles.headerRight}>
                    {TALK_OFFERED && (
                      <IconButton
                        name="waveform"
                        label={`Talk to ${agent.name}`}
                        onPress={openTalk}
                      />
                    )}
                    <IconButton
                      name="ellipsis.circle"
                      label="More"
                      fallback="⋯"
                      onPress={() => showActions(undefined, moreActions, run)}
                    />
                  </View>
                ),
              }),
        }}
      />
      {NATIVE_HEADER_BUTTONS && (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            hidden={!TALK_OFFERED}
            icon="waveform"
            accessibilityLabel={`Talk to ${agent.name}`}
            tintColor={colors.textPrimary}
            onPress={openTalk}
          />
          <Stack.Toolbar.Menu
            icon="ellipsis"
            accessibilityLabel="More"
            tintColor={colors.textPrimary}
          >
            {moreActions.map((m) => (
              <Stack.Toolbar.MenuAction
                key={m.id}
                icon={m.icon}
                subtitle={m.subtitle}
                onPress={() => run(m.id)}
              >
                {m.title}
              </Stack.Toolbar.MenuAction>
            ))}
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      )}
    </>
  );
});

/**
 * The quiet header (spec-header-dropdown, Julian's pick, 20 Nov): only who
 * you're talking to. Key, name (one line), ⌄ and one hint dot are a single
 * button that opens the agent's sheet: Now, tasks, what needs your OK,
 * conversations. Nothing else sits here.
 */
function Header({
  agent,
  buttons,
  onOpen,
  status = false,
}: {
  agent: Agent;
  buttons: number;
  onOpen: () => void;
  /** Beside other panes (embedded): what it's doing, under its name. */
  status?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const hint = headerHint(agent);
  const hintColor =
    hint === 'waits'
      ? colors.accentWarning
      : hint === 'failed'
        ? colors.accentErrorLight
        : hint === 'working'
          ? colors.statusRunning
          : null;
  const hintWords = headerHintLabel(hint);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={hintWords ? `${agent.name}, ${hintWords}` : agent.name}
      accessibilityHint="What it's doing, its tasks and conversations"
      onPress={onOpen}
      testID="chat-header-name"
      style={({ pressed }) => [
        styles.header,
        { maxWidth: headerTitleWidth(width, buttons) },
        pressed && PRESSED,
      ]}
    >
      <AgentKey
        id={agent.id}
        name={agent.name}
        color={agent.color}
        state={agentKeyState(agent)}
        size={keySize.md}
      />
      <View style={styles.headerName}>
        <T
          variant="headline"
          color={colors.textStrong}
          numberOfLines={1}
          maxFontSizeMultiplier={chromeScale}
        >
          {agent.name}
        </T>
        {status && <ChatStatus agent={agent} />}
      </View>
      <Icon name="chevron.down" size={iconSize.micro} color={colors.textMuted} />
      {hintColor && <View style={[styles.hintDot, { backgroundColor: hintColor }]} />}
    </Pressable>
  );
}

/** A chat for an agent the Mac no longer has (deleted, or a stale alert). */
/**
 * The id the Mac, read fresh, doesn't list: until then the chat waits on its
 * "Loading" face, never "This agent was removed" for an agent the phone's
 * list missed (issue 124). A failed read says nothing: it asks again next time.
 */
export function useFreshGone(id: string, missing: boolean): string | null {
  const [gone, setGone] = useState<string | null>(null);
  useEffect(() => {
    if (!missing || gone === id) return;
    let live = true;
    agentStillThere(id).then(
      (there) => {
        if (live && !there) setGone(id);
      },
      () => {}
    );
    return () => {
      live = false;
    };
  }, [id, missing, gone]);
  return gone;
}

function Gone({
  embedded,
  macName,
  onBack,
}: {
  embedded: boolean;
  macName: string;
  onBack: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Animated.View entering={FadeIn.duration(200)} style={styles.gone}>
      {!embedded && <Stack.Screen options={{ title: '' }} />}
      <T variant="title" color={colors.textStrong} style={{ textAlign: 'center' }}>
        This agent was removed
      </T>
      <T color={colors.textSecondary} style={{ textAlign: 'center' }}>
        It isn’t on {macName} any more, so there’s nothing to show or send here.
      </T>
      {!embedded && <Button title="Back to Agents" onPress={onBack} />}
    </Animated.View>
  );
}

/**
 * A soft edge where the list meets the composer or the header: the chat's
 * background in `chatFade.bands` steps, opaque at the edge to clear inward.
 * Bands of a solid colour rather than a gradient, so it needs no native
 * module and draws the same on iOS, Android and the web. Never takes a tap.
 */
function EdgeFade({
  edge,
  color,
  bottom = 0,
  lifted,
}: {
  edge: 'top' | 'bottom';
  color: string;
  /** For the bottom edge: the composer's height, which it sits on. */
  bottom?: number;
  /** Rides the keyboard with the composer. */
  lifted?: ComponentProps<typeof Animated.View>['style'];
}) {
  const count = edge === 'top' ? chatFade.topBands : chatFade.bands;
  const bands = Array.from({ length: count }, (_, i) => {
    // i = 0 at the edge. Eased, so the last steps into the words are gentlest.
    const t = 1 - i / count;
    return t * t;
  });
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        fadeStyles.wrap,
        edge === 'top'
          ? [fadeStyles.top, { height: chatFade.top }]
          : [fadeStyles.bottom, { bottom }],
        lifted,
      ]}
    >
      {bands.map((opacity, i) => (
        <View key={i} style={{ flex: 1, backgroundColor: color, opacity }} />
      ))}
    </Animated.View>
  );
}

const fadeStyles = StyleSheet.create({
  wrap: { position: 'absolute', height: chatFade.height },
  top: { top: 0, left: 0, right: 0, flexDirection: 'column' },
  bottom: { left: 0, right: 0, flexDirection: 'column-reverse' },
});

const useStyles = makeStyles((colors) => ({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  rewound: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: space.xs,
    paddingVertical: space.xs,
    paddingHorizontal: space.sm,
    borderRadius: radius.inner,
  },
  rewoundPressed: PRESSED,
  // Opened, the row heads the band (the rule is its wrapper's): on the left.
  rewoundOpen: { alignSelf: 'flex-start' },
  rewoundEnd: { paddingVertical: space.xs },
  past: {
    paddingLeft: space.md,
    borderLeftWidth: PAST.rule,
    borderLeftColor: colors.borderDefault,
  },
  pastBody: { opacity: PAST.opacity },
  // Inverted, so paddingTop is the newest end: room for the fade above the
  // composer, and paddingBottom the oldest, under the header's fade.
  content: {
    paddingHorizontal: space.lg,
    paddingTop: space.md + chatFade.height,
    paddingBottom: space.md + chatFade.top,
  },
  // Each cell is drawn upright, so paddingTop is the space between a row and
  // the older one above it: a grouped row (same side, same run) trims it.
  // A new speaker gets clear room; consecutive items from the same speaker
  // (a change summary, a reply, a file, an approval card) are separate blocks
  // and still need air between them.
  item: { paddingTop: space.xl },
  itemGrouped: { paddingTop: space.tight },
  itemAttached: { paddingTop: space.tight },
  // A Line under a Line: their own padding is the gap.
  itemAfterLine: { paddingTop: space.xs },
  // 8 here and 2 inside `WorkingRow`: 10 from the bubble above.
  itemWorking: { paddingTop: space.sm },
  // The live row over the field, on the field's edges.
  liveRow: { paddingTop: space.sm, paddingBottom: space.xs },
  glow: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: -space.lg,
    right: -space.lg,
    backgroundColor: alpha(colors.accentFocus, 0.14),
  },
  start: { alignItems: 'center', paddingVertical: space.xl },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.tight, maxWidth: 260 },
  headerName: { flexShrink: 1, marginLeft: space['2xs'] },
  // The hint: 6px, right after the ⌄ (spec-header-dropdown).
  hintDot: { width: space.tight, height: space.tight, borderRadius: radius.pill },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  // Shrinks ten times faster than the account beside it.
  embeddedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderDefault,
  },
  pinned: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    minHeight: 44,
    backgroundColor: colors.surfacePanel,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderDefault,
  },
  jumpWrap: { position: 'absolute', right: space.lg },
  // Neutral, 36pt, never over a row: the chat's list ends above it (right-aligned 16pt over the composer).
  jump: {
    minWidth: 36,
    height: 36,
    paddingHorizontal: space.sm,
    borderRadius: radius.pill,
    flexDirection: 'row',
    gap: space.tight,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceControl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
  },
  toast: {
    position: 'absolute',
    left: space.lg,
    right: space.lg,
    padding: space.md,
    borderRadius: radius.card,
    backgroundColor: colors.surfaceSelected,
  },
  gone: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xl,
    gap: space.md,
  },
}));

type HeaderAction = 'tasks' | 'usage' | 'conversations' | 'controls' | 'about';

/**
 * What it runs on, for the ⋯ menu's Model and controls row ("Opus 5.5 · High"):
 * only on a Mac that lists its engines and lets this phone change the model,
 * the effort or the level. Never a name guessed here.
 */
function useControlsNow(agent: Agent | undefined): string | undefined {
  const engines = useApp((s) => s.overview?.engines);
  const switchable = useServed('agents.update', MAC_FEATURES.engine);
  const effortable = useServed('agents.update', MAC_FEATURES.effort);
  const levelable = useServed('agents.setAgentIndependence');
  if (!agent || !engines || !(switchable || effortable || levelable)) return undefined;
  const chip = chipLabel(agent, engines);
  return chip.effort ? `${chip.main} · ${chip.effort}` : chip.main;
}

/** "Now: Launch plan · another needs you": once there are several, for the ⋯ menu. */
export function conversationLine(
  list: Conversations | null | undefined,
  viewing: string | null | undefined,
  offered: boolean
): string | undefined {
  if (!offered || !list || list.items.length < 2) return undefined;
  const id = viewing ?? list.current;
  const now = conversationTitle(list.items.find((c) => c.id === id) ?? { id, title: '' });
  return othersWaiting(list, id) ? `Now: ${now} · another needs you` : `Now: ${now}`;
}

/** The chat header's ⋯ menu: Tasks, Model and controls, Usage (with the figure,
 *  once an engine reported it), About. Conversations are in the name's sheet. Same rows on iOS's native menu and the sheet elsewhere. */
export function headerActions(
  name: string,
  percent: number | undefined,
  /** What it runs on ("Opus 5.5 · High"); present only when the Mac lets this phone change it. */
  controlsNow?: string,
  /** "1 waits · 5 to do": present once the Mac serves the task list. */
  tasksNow?: string
): (Action<HeaderAction> & { subtitle?: string })[] {
  return [
    ...(tasksNow !== undefined
      ? [
          {
            id: 'tasks' as const,
            title: TASK_WORDS.title,
            icon: 'checklist' as const,
            subtitle: tasksNow || TASK_WORDS.nothing,
          },
        ]
      : []),
    ...(controlsNow
      ? [
          {
            id: 'controls' as const,
            title: 'Model and controls',
            icon: 'slider.horizontal.3' as const,
            subtitle: controlsNow,
          },
        ]
      : []),
    {
      id: 'usage',
      title: 'Usage',
      icon: 'gauge.with.dots.needle.33percent',
      subtitle: percent != null ? `${Math.round(percent)}% of the 5-hour limit used` : undefined,
    },
    // Conversations moved to the name's sheet: it's the only switcher now
    // (spec-header-dropdown).
    { id: 'about', title: `About ${name}`, icon: 'info.circle' },
  ];
}
