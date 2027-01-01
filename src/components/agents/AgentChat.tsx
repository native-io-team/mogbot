/**
 * One agent's conversation: the header band, the messages, and the composer.
 * Scroll sticks to the bottom while you're at the bottom, and stays put when
 * you've scrolled up to read.
 *
 * What you send shows at once, before the backend has it: a pending bubble
 * that the persisted message takes over in place (same React key, so it
 * neither re-animates nor jumps), or that turns into "Not sent" if the send
 * fails.
 *
 * A reply streams in as a draft that grows in place; the finished message
 * carries the draft's id, so it takes over the same bubble without a flicker.
 *
 * @module components/agents/AgentChat
 */

import { takeRoutineAsk } from '../../lib/routineHandoff';
import { ChatAnnouncer } from './ChatAnnouncer';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ActivityIcon,
  ArrowDownIcon,
  RoutineIcon,
  InfoIcon,
  PaperclipIcon,
  PencilIcon,
  ListIcon,
} from '@/components/icons';
import { Button } from '../primitives/Button';
import { IconButton } from '../primitives/IconButton';
import { CompactModeToggle } from '../workspace/ModeToggle';
import { TextButton } from '../primitives/TextButton';
import { AgentComposer, LiveSecretHint } from './AgentComposer';
import { NeedsYouBar, WaitingLine, useOpenNeedsYou } from './NeedsYouQueue';
import { AgentKey } from './AgentKey';
import { GO_BACK_MENU, type AgentActions } from './AgentActions';
import { AgentLine, ConversationBar, ConversationBars } from './AgentCard';
import { PhoneSigninBar } from './PhoneSigninBar';
import {
  needsLine,
  templateOf,
  type RoleTemplate,
  type TemplateStarter,
} from '../../lib/agentTemplates';
import { CHIEF_CHIPS, ideaRepeats, type ChiefIdea } from '../../lib/chiefIdeas';
import { KeepAwakeLink } from './AgentsStayOn';
import { AgentSchedulePopover } from './AgentSchedulePopover';
import { AgentUsageRing } from './AgentUsageRing';
import { AgentFilesModal } from './AgentFilesModal';
import { RememberModal } from './AgentRemember';
import { useArrivals, useFollowBottom, useOpenFade, usePresence } from './useAgentMotion';
import { useNextLine } from './useNextLine';
import { useMessageGaps } from './messageGaps';
import { useRowAnchoring } from './useRowAnchoring';
import { useDictation } from './useDictation';
import {
  blockedCopy,
  dictationContext,
  dictationVocabulary,
  openPrivacySettings,
} from '../../lib/dictation';
import { listProjects } from '../../lib/project';
import {
  toOutgoing,
  useComposerAttachments,
  useFileDrop,
  type DraftAttachment,
} from './useComposerAttachments';
import { AgentSwitcher } from './AgentSwitcher';
import { ConversationSwitcher, RenameConversation } from './ConversationSwitcher';
import { AgentHeaderPanel } from './AgentHeaderPanel';
import { useOpenReach } from './openReach';
import { ConversationPage, ConversationPagePin } from './ConversationPage';
import { useConversationPage } from '../../lib/agentPage';
import {
  FIRST_CONVERSATION,
  cardToOpen,
  conversationKey,
  loadedConversation,
} from '../../lib/agentConversations';
import {
  GO_BACK_ICONS,
  GO_BACK_ORDER,
  GoBackConfirm,
  foldRows,
  GO_BACK_PICK_MAX,
  GoBackPicker,
  openOneFold,
  useUndoCode,
  type GoBackAction,
  type GoBackAsk,
} from './AgentGoBack';
import {
  GO_BACK_LABELS,
  goBackBlocked,
  rewoundIds,
} from '../../../packages/companion-protocol/src/rewind';
import { useQuoteSelection } from './useQuoteSelection';
import { ReplyContext, type ReplyApi } from './ReplyContext';
import { AgentMenu } from './AgentMenu';
import { AgentTasksPanel } from './AgentTasksPanel';
import {
  ACTIVITY_HOME,
  ActivityDock,
  ActivityProvider,
  showsNeeds,
  useActivityPanel,
  useFitsBeside,
  useTeamArrivals,
} from './AgentActivity';
import { usePanelBesidePreview } from './usePanelBesidePreview';
import {
  bubbleColors,
  colorwayOf as keyColorway,
  isEmptyAgentLine,
  keyLookFor,
  wordsSayNothing,
} from '../../../packages/companion-protocol/src';
import { replyTargetOf, type ReplyRef } from '../../lib/replyTo';
import { useCommands } from '../../commands/useCommands';
import {
  AgentBubble,
  ApprovalCard,
  DayDivider,
  CheckInLine,
  ConnectorBubble,
  ErrorLine,
  FreshHint,
  NoteLine,
  PeerGroup,
  UserBubble,
  WorkingIndicator,
} from './AgentChatItems';
import { DecideCards } from './AgentAdmin';
import { needsOkLine } from '../../../packages/companion-protocol/src/workIndicator';
import { lastStepAt } from '../../../packages/companion-protocol/src/chatter';
import { turnSideLines } from '../../../packages/companion-protocol/src/turnLines';
import { TurnChatterContext } from './AgentWork';
import { ChangeCard, useAgentProjects } from './AgentProject';
import { ResultCardView, ResultChatProvider } from './AgentResult';
import { AgentGalleryProvider } from './AgentGallery';
import { SessionCard } from './AgentSession';
import { RoomFoldLine, RoomWorkingPlace } from './AgentRoomParts';
import { takeHandedRevision } from '../../lib/agentRooms';
import {
  agentColorway,
  answerApproval,
  buildChatItems,
  createCheckIn,
  drivingBriefId,
  newestPeerGroups,
  interruptAgent,
  isQueued,
  sentIn,
  isHanded,
  isHeard,
  retryExtras,
  retrySourceFor,
  continuesFrom,
  CONTINUE_TEXT,
  resendable,
  retryNote,
  whenAt,
  mentionedAgents,
  isImportInterviewActivity,
  plainActivity,
  approvalSeries,
  withQuotes,
  newestResults,
  resultVersions,
  type ResultCard,
  foldResultReplies,
  sendAgentMessage,
  stopAgent,
  type Agent,
  type AgentTurn,
  type ChatItem,
  type AgentMessage,
  type AgentRef,
  type OutgoingAttachment,
  type ResultRef,
  ENGINE_LABEL,
  engineCantAsk,
  engineIsReady,
  roleWithoutPath,
  showsStarters,
  agentKeyState,
  failedTurn,
  hintDot,
  needsYou,
  ROUTINES_NEED_THE_COMPUTER,
  setAgentPaused,
} from '../../lib/agents';
import { chatBody, itemIndexOf, itemMessageId, mountStart, newestFrom } from '../../lib/chatMount';
import { AgentStarters } from './AgentStarters';
import { StatusPill } from '../primitives/StatusPill';
import { BlockReplyContext, type BlockReply } from './blocks/blockReply';
import { answerAfter } from '../../../packages/companion-protocol/src/blocks';
import { newestSaid } from '../../../packages/companion-protocol/src/proseChoices';
import {
  agentIn,
  ensureViewing,
  forkConversation,
  getAgentsSnapshot,
  chatUnreadable,
  loadMessages,
  loadOlderMessages,
  markSent,
  refreshAgents,
  rewindConversation,
  upsertMessage,
  useAgentsList,
  useAgentsSelector,
  useLiveAgent,
} from '../../lib/agentsStore';
import { asCommandError, formatCommandError, errorText } from '../../lib/errors';
import { ImportTalkBar } from './ImportTalkBar';
import { ImportGuideAsk, ImportGuideProvider, useImportGuide } from './ImportGuide';
import { ChiefPhoneOffer, reachedFirstResult } from './ChiefPhoneOffer';
import { announcementShows, ChiefAnnouncement } from './ChiefAnnouncement';
import { OldTodosCard } from './OldTodosCard';
import { foldQuietRuns } from './AgentRoutineLine';
import { quietRunGroups } from '../../lib/routineLines';
import {
  ANNOUNCEMENT,
  announcementAnsweredThisLaunch,
  useAnnouncementPending,
} from '../../lib/announcements';
import { ChromeNotice } from './ChromeNotice';
import { reachedForChrome } from '../../lib/userChrome';
import { TeamSetupCard } from './TeamSetupCard';
import {
  progressLine,
  SETUP_BAR_TITLE,
  setupAnchorTs,
  setupItemIndex,
  showTeamSetup,
  useTeamSetup,
  useTeamSetupReveal,
} from '../../lib/teamSetup';
import { useOptionalToast } from '../../contexts/ToastContext';
import { composerDraft, setComposerDraft } from '../../lib/composerDraft';
import { useAccentScope } from '../../lib/accent';
import { AccentScopeProvider } from '../../contexts/AccentScopeContext';
import { guardRow, useGuardedRows } from './AgentsErrorBoundary';
import { AreaBoundary } from '../primitives/AreaBoundary';
import { scrollMotion } from '../../lib/motion';
import { markLaunchAfterPaint } from '../../lib/launchMarks';
import { THIS_COMPUTER } from '../../lib/computer';

/**
 * The Chief's first open: three workflows that run without the user
 * (overnight fixes, a team with a standup, briefs that start projects;
 * `lib/chiefIdeas.ts`), and "More ideas…" for the rest. Each types a whole
 * brief into the composer for the user to finish; nothing is sent until they
 * press Send. What one needs (GitHub, a folder) the Chief sets up first.
 * Importing is asked once, by the card above (`ImportChoiceCard`).
 */
function ChiefStarters({
  onIdea,
  onMore,
  picked,
}: {
  onIdea: (idea: ChiefIdea) => void;
  onMore?: () => void;
  /** The idea last typed in: one that sets up a routine says where routines run. */
  picked?: ChiefIdea | null;
}) {
  return (
    <div className="agent-chat__starters">
      {CHIEF_CHIPS.map((idea) => (
        <Button
          key={idea.id}
          tabIndex={0}
          variant="secondary"
          data-idea={idea.id}
          onClick={() => onIdea(idea)}
        >
          {idea.label}
        </Button>
      ))}
      {onMore && (
        <Button tabIndex={0} variant="ghost" data-idea="more" onClick={onMore}>
          More ideas…
        </Button>
      )}
      {picked && ideaRepeats(picked) && (
        <p className="agent-chat__starters-note">
          {ROUTINES_NEED_THE_COMPUTER}
          <KeepAwakeLink />
        </p>
      )}
    </div>
  );
}
/** Any other agent's first open: what to ask a new teammate. */
const AGENT_STARTERS = ['What’s on your plate?', 'Check in with me tomorrow at 9'];

/**
 * A ready-made agent's first open: its own starters, and, for one that can't
 * work alone, the one line saying what it needs with the way to connect it.
 */
function TemplateStarters({
  template,
  engine,
  onStarter,
  onOpenApps,
}: {
  template: RoleTemplate;
  engine: Agent['engine'];
  onStarter: (starter: TemplateStarter) => void;
  onOpenApps?: () => void;
}) {
  const needs = needsLine(template, engine);
  return (
    <>
      {needs && (
        <AgentLine className="agent-chat__needs">
          {needs}
          {engine === 'claude' && onOpenApps && (
            <>
              {' '}
              <TextButton tabIndex={0} onClick={onOpenApps}>
                Connect an app…
              </TextButton>
            </>
          )}
        </AgentLine>
      )}
      <div className="agent-chat__starters agent-chat__starters--centred">
        {template.starters.map((starter) => (
          <Button
            key={starter.label}
            tabIndex={0}
            variant="secondary"
            onClick={() => onStarter(starter)}
          >
            {starter.label}
          </Button>
        ))}
      </div>
    </>
  );
}

/** Within this many px of the bottom counts as "at the bottom". */
/** The row of a message sent while dictation still tidies it (useDictation `holdOnSend`). */
const HELD_ID = 'dictation-held';
const STICK_THRESHOLD = 80;

/** Older lines start loading while this many screens of history are still above. */
const LOAD_AHEAD_SCREENS = 1.5;

/**
 * A chat opens with this many of its newest lines in the DOM, and mounts more
 * of what's loaded, this many at a time, as you scroll up: the same steps as
 * a page from the backend (`MESSAGE_PAGE`), until the reader is back at the
 * newest line (`LET_GO_AFTER_MS`).
 * Reopening a chat with thousands of lines loaded mounted all of them, a
 * quarter-second task, before you saw any.
 */
const MOUNT_PAGE = 150;

/**
 * A chat whose lines are still being read: a few quiet rows where they will
 * be, a reply's width on the left and one of yours on the right. Said for a
 * screen reader; never the welcome, never a blank pane.
 */
function ChatLoading() {
  return (
    <div className="agent-chat__loading" role="status" aria-label="Loading messages">
      {(['theirs', 'mine', 'theirs', 'theirs', 'mine'] as const).map((side, i) => (
        <span key={i} className="agent-chat__loading-row" data-side={side} />
      ))}
    </div>
  );
}

/** How long the reader stays at the newest line before rows far above are let go. */
const LET_GO_AFTER_MS = 2000;
/** Rows let go per step, and the pause between steps. */
const LET_GO_STEP = 30;
const LET_GO_STEP_MS = 40;

/**
 * A function whose identity never changes but always runs the latest render's
 * version, so the memoised rows below can take it without re-rendering.
 */
/** The message ids a chat item stands for (a divider, none). */
function chatItemIds(item: ChatItem): string[] {
  if (item.type === 'message') return [item.message.id];
  if (item.type === 'day') return [];
  return item.messages.map((m) => m.id);
}

function useStableEvent<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}

/** Something you sent from this chat; `id` once the backend has it. */
interface Pending {
  key: string;
  text: string;
  ts: number;
  failed: boolean;
  id?: string;
  mentions: AgentRef[];
  /** The conversation it was sent in: it shows there and nowhere else. */
  conversation?: string;
  /** Files still being copied in, shown as staged until the message lands. */
  files?: DraftAttachment[];
  /** A retry's files, already in the agent's home: sent again by path. */
  resend?: OutgoingAttachment[];
  /** "Ask for changes": the result this message asks to revise. */
  revises?: ResultRef;
  /** A reply: the message it answers, shown as a quote until the Mac's own lands. */
  replyTo?: ReplyRef;
}

function newPending(text: string, mentions: AgentRef[], extra: Partial<Pending> = {}): Pending {
  return {
    key: `local-${crypto.randomUUID()}`,
    text,
    ts: Date.now(),
    failed: false,
    mentions,
    ...extra,
  };
}

interface AgentChatProps extends AgentActions {
  agent: Agent;
  onOpenAgent: (agentId: string) => void;
  onSetUpEngine: () => void;
  /** The expired-login remedy on an error line. */
  onSignIn: () => void;
  /** An error line's remedy when its engine isn't on this Mac: install it. */
  onInstallEngine?: () => void;
  onImport: () => void;
  /** The Chief's phone offer, once the first result is in: open the Phone panel. */
  onSetUpPhone?: () => void;
  /** Esc in the composer: true if something above it (search) took it. */
  onEscape?: () => boolean;
  /** Below the compact breakpoint the sidebar is gone; the header carries navigation. */
  compact?: { onGoHome: () => void; onGoProjects: () => void };
  /** A search result to scroll to and flash; `onJumped` is called once it's shown. */
  jumpTo?: string | null;
  onJumped?: () => void;
  /**
   * Open the chat on one line, in its own conversation (switching to it):
   * how a card waiting elsewhere in this agent's chat is reached.
   */
  onOpenMessage?: (agentId: string, messageId: string, conversation?: string) => void;
  /** Words put in the composer for you to finish ("Set up an agent that "); `n` asks again. */
  prefill?: { text: string; n: number } | null;
  /** "Apps your agents can use", for a ready-made agent that needs one. */
  onOpenApps?: () => void;
  /** The Chief's "More ideas…": the gallery of things to ask it. */
  onMoreIdeas?: () => void;
}

/**
 * Who the @mention picker offers and what it shows of them, in any order: the
 * sidebar order changes with every message anywhere, and the chat isn't
 * re-rendered for that. The order is read when the picker is (`draft`).
 */
const mentionKey = (a: Agent) => `${a.id}\u0000${a.name}\u0000${a.color}\u0000${a.role}`;
const sameMentionable = (a: Agent[], b: Agent[]) => {
  if (a.length !== b.length) return false;
  const keys = new Set(a.map(mentionKey));
  return b.every((x) => keys.has(mentionKey(x)));
};

/** The agent switcher reads the list itself: the chat around it doesn't need it. */
function LiveAgentSwitcher(props: Omit<ComponentProps<typeof AgentSwitcher>, 'agents'>) {
  const agents = useAgentsList();
  return <AgentSwitcher agents={agents} {...props} />;
}

/**
 * Memoised, and fed only this agent and stable callbacks: a status event for
 * any other agent leaves the conversation on screen alone.
 */
export const AgentChat = memo(function AgentChat({
  agent: shownAgent,
  onOpenAgent,
  onSetUpEngine,
  onSignIn,
  onInstallEngine,
  onSetUpPhone,
  onEscape,
  compact,
  jumpTo,
  onJumped,
  onOpenMessage,
  prefill,
  onOpenApps,
  onMoreIdeas,
  ...actions
}: AgentChatProps) {
  // Its turn's progress, live: the Agents view hands over its layout copy.
  const agent = useLiveAgent(shownAgent);
  // Everything in this conversation takes on the agent's colour.
  const accentScope = useAccentScope(agent.color);
  // Your bubble: the key's face colour with the ink both desk and phone pick the
  // same way (`bubbleColors`, shared), so a key never has different ink on each.
  const bubbleVars = useMemo(() => {
    const b = bubbleColors(keyColorway(keyLookFor(agent).colorway).face);
    return { '--bubble-user-fill': b.fill, '--bubble-user-ink': b.ink } as CSSProperties;
  }, [agent]);
  // The conversation on screen (`agentConversations`): its own lines, kept
  // under its own key. Unknown for a moment on first open, while the Mac
  // says which one the user was last in.
  const viewing = useAgentsSelector((s) => s.viewing[agent.id]);
  useEffect(() => {
    void ensureViewing(agent.id);
  }, [agent.id]);
  const chatKey = viewing ? conversationKey(agent.id, viewing) : null;
  // This conversation's living page: a rewind's confirm says it stays as it is.
  const livingPage = useConversationPage(agent.id, viewing);
  const chatLoaded = useAgentsSelector((s) => (chatKey ? Boolean(s.messages[chatKey]) : true));
  useEffect(() => {
    if (chatKey && !chatLoaded) void loadMessages(chatKey);
  }, [chatKey, chatLoaded]);
  // This chat's slices only: another agent's reply streaming doesn't touch it.
  const messages = useAgentsSelector((s) => (chatKey ? s.messages[chatKey] : undefined));
  const importChoice = useAgentsSelector((s) => s.importChoice);
  const engineReady = useAgentsSelector((s) =>
    engineIsReady(agent.engine, s.engines, s.engineReady)
  );
  /** Installed but signed out: the blocked composer offers sign-in, not an install. */
  const engineInstalled = useAgentsSelector(
    (s) => s.engines.find((e) => e.id === agent.engine)?.installed ?? false
  );
  // An engine whose turns can't stop to ask refuses instead: said where you talk to it.
  const cantAsk = useAgentsSelector((s) => engineCantAsk(agent.engine, s.engines));
  const hasOlder = useAgentsSelector((s) => (chatKey ? (s.older[chatKey] ?? false) : false));
  // A reply streaming in a room is the room's: shown there, not here as if
  // it were for you (the working line says where it is answering). So is
  // one streaming in another of its conversations.
  const inRoom = agent.status.state !== 'idle' ? agent.status.room : undefined;
  const elsewhere =
    agent.status.state !== 'idle' &&
    !inRoom &&
    Boolean(viewing) &&
    loadedConversation(agent) !== viewing;
  // Every line it has, whatever the conversation: what waits on you (its
  // cards) is the agent's, said in every conversation.
  const allLines = useAgentsSelector((s) => s.messages[agent.id]);
  // Opened while its row says "Needs your OK": on the card, in whichever of
  // its conversations holds it (the conversation the user was last in may
  // not), once per agent opened. A search hit being jumped to comes first.
  const landedFor = useRef<string | null>(null);
  const waitsOnYou = needsYou(agent);
  useEffect(() => {
    if (!onOpenMessage || !viewing || !allLines || landedFor.current === agent.id) return;
    landedFor.current = agent.id;
    if (!waitsOnYou || jumpTo) return;
    const card = cardToOpen(allLines);
    if (card) onOpenMessage(agent.id, card.message.id, card.conversation);
  }, [agent.id, viewing, allLines, waitsOnYou, jumpTo, onOpenMessage]);
  // A reply lands whole: its words aren't drawn while they are being written
  // (the working line stays until the finished message arrives), so the
  // history never holds a growing draft (docs/guide/chat.md).
  const { showToast } = useOptionalToast();
  // Kept outside the component: an agent opening a project switches this
  // window away from Agents and back, and a restart reopens the chat, and
  // what you were typing survives both (`chatRestore`). Only the composer
  // reads it as it changes (`useComposerDraft`): a keystroke doesn't
  // re-render the conversation.
  const getDraft = useCallback(() => composerDraft(agent.id), [agent.id]);
  const setDraft = useCallback((text: string) => setComposerDraft(agent.id, text), [agent.id]);
  const [pending, setPending] = useState<Pending[]>([]);
  // ↑ in an empty composer: the last thing you said here, back in the field
  // to change and send again (it goes as a new message; the old one stays).
  const lastSent = useStableEvent((): string | null => {
    const mine = sentIn(pending, viewing);
    for (let i = mine.length - 1; i >= 0; i--) if (mine[i].text.trim()) return mine[i].text;
    const said = messages ?? [];
    for (let i = said.length - 1; i >= 0; i--) {
      if (said[i].kind === 'user' && said[i].text.trim()) return said[i].text;
    }
    return null;
  });
  const [atBottom, setAtBottom] = useState(true);
  // The lines fade in only when the window is surely seen, and the fade is
  // taken off shortly after either way: a hidden window suspends the
  // animation and held every line at opacity 0 (`fadeOnOpen`).
  const fadeIn = useOpenFade();
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // A request drafted elsewhere (New agent's "Ask your Chief of Staff"): in
  // the composer, caret at its end, for you to finish and send.
  useEffect(() => {
    if (!prefill) return;
    setDraft(prefill.text);
    const frame = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(prefill.text.length, prefill.text.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [prefill?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const micRef = useRef<HTMLButtonElement>(null);
  const getVocabulary = useCallback(
    async () =>
      dictationVocabulary(
        getAgentsSnapshot().agents.map((a) => a.name),
        (await listProjects().catch(() => [])).map((p) => p.name)
      ),
    []
  );
  // The names pass reads the last few messages here (lib/dictation).
  const getContext = useStableEvent(() =>
    dictationContext(
      (Array.isArray(messages) ? messages : [])
        .filter((m) => m.kind === 'user' || m.kind === 'agent')
        .map((m) => ({ who: m.kind === 'user' ? 'Me' : agent.name, text: m.text }))
    )
  );
  const dictation = useDictation({
    getDraft,
    setDraft,
    getVocabulary,
    getContext,
    meterRef: micRef,
    enabled: engineReady,
    holdOnSend: true,
  });
  const held = dictation.held;
  // A held message is already in the chat: the field is an ordinary empty one again.
  const composerDictation = useMemo(
    () => (held === null ? dictation : { ...dictation, phase: 'idle' as const }),
    [dictation, held]
  );
  const dictating = dictation.phase !== 'idle';
  const blocked = dictation.blocked ? blockedCopy(dictation.blocked) : null;
  const sectionRef = useRef<HTMLElement>(null);

  const [scheduleOpen, setScheduleOpen] = useState(false);
  // Opened from ⌘K's "Start work when something happens…": on the When… composer.
  const [scheduleWhen, setScheduleWhen] = useState(false);
  // Opened from the Routines page's Change: on that routine's editor.
  const [scheduleRoutine, setScheduleRoutine] = useState<string | null>(null);
  const openSchedule = useCallback((open: boolean) => {
    setScheduleOpen(open);
    if (!open) {
      setScheduleWhen(false);
      setScheduleRoutine(null);
    }
  }, []);
  useEffect(() => {
    const routine = takeRoutineAsk(agent.id);
    if (!routine) return;
    setScheduleRoutine(routine);
    setScheduleOpen(true);
  }, [agent.id]);
  const [filesOpen, setFilesOpen] = useState(false);
  const [renamingConversation, setRenamingConversation] = useState(false);
  // Opened from its button, or from the agent menu's Conversations row.
  const [conversationsOpen, setConversationsOpen] = useState(false);
  // Which of its conversations is on screen, beside its name.
  const conversationSwitcher = viewing ? (
    <ConversationSwitcher
      agent={agent}
      viewing={viewing}
      renaming={renamingConversation}
      onRenamingChange={setRenamingConversation}
      open={conversationsOpen}
      onOpenChange={setConversationsOpen}
    />
  ) : null;
  const teamIndependence = useAgentsSelector((s) => s.independence);
  const headerConversations = useAgentsSelector((s) => s.conversations[agent.id]);
  // The quiet header (Julian's pick, 20 Nov; spec-header-dropdown.md): who
  // this is as one button, and behind its ⌄ everything about the agent now,
  // with the only conversation switcher (`AgentHeaderPanel`).
  const quietTitle = viewing ? (
    <span className="agent-chat__quiet">
      <AgentHeaderPanel
        agent={agent}
        viewing={viewing}
        teamIndependence={teamIndependence}
        open={conversationsOpen}
        onOpenChange={setConversationsOpen}
        onEdit={() => actions.onEdit(agent)}
        onEditMemory={() => (actions.onEditMemory ?? actions.onEdit)(agent)}
        onAllTasks={() => setTasksOpen(true)}
        onRetry={failedTurn(agent) ? () => retryLast() : undefined}
        onReview={() =>
          scrollRef.current
            ?.querySelector('.agent-approval[data-status="pending"]')
            ?.scrollIntoView({ block: 'center', behavior: scrollMotion() })
        }
      />
      {agent.paused && (
        <StatusPill tone="idle" className="agent-chat__paused">
          Paused
        </StatusPill>
      )}
      {renamingConversation && (
        <RenameConversation
          agentId={agent.id}
          conversation={
            headerConversations?.items.find((c) => c.id === viewing) ?? {
              id: viewing,
              title: '',
              named: false,
            }
          }
          onClose={() => setRenamingConversation(false)}
          onError={(e) => showToast(formatCommandError(asCommandError(e)), 'error')}
        />
      )}
    </span>
  ) : (
    <span className="agent-chat__quiet">
      <span className="agent-chat__name-button" data-static>
        <AgentKey
          id={agent.id}
          name={agent.name}
          color={agent.color}
          state={agentKeyState(agent)}
          size="sm"
        />
        <h2 className="agent-chat__name">{agent.name}</h2>
      </span>
    </span>
  );
  const openReach = useOpenReach();
  const [tasksOpen, setTasksOpen] = useState(false);
  // What a turn is doing, beside the chat: one panel, for this conversation.
  // It opens by itself on the running turn's first step, where it fits.
  const [dockRef, panelFits] = useFitsBeside();
  const liveTurn = agent.status.state === 'idle' ? undefined : agent.status.work?.startedAt;
  const liveSteps = agent.status.work?.stepCount ?? 0;
  // On the Chief's chat it is the team's: it also opens when something new
  // needs you or anyone starts working.
  const teamArrivals = useTeamArrivals(agent.isMain);
  const autoActivity = useMemo(
    () => ({
      turn:
        liveTurn !== undefined && liveSteps > 0 ? { agentId: agent.id, startedAt: liveTurn } : null,
      fits: panelFits,
      team: teamArrivals,
    }),
    [agent.id, liveTurn, liveSteps, panelFits, teamArrivals]
  );
  // Beside an open preview with no room for it, it is tucked, not laid over the chat.
  const activityPanel = usePanelBesidePreview(useActivityPanel(chatKey, autoActivity));
  const showActivity = activityPanel.api.toggle;
  // Its requests are open as cards in the panel: the chat says them quietly.
  const needsInPanel = showsNeeds(activityPanel.target, agent);
  const panelOpen = activityPanel.target !== null;
  useCommands(
    () => [
      {
        id: 'agents.showActivity',
        title: agent.isMain ? 'Show the team panel' : 'Show what it’s doing',
        icon: <ListIcon size={14} />,
        category: 'action',
        keywords: [
          'activity',
          'steps',
          'live',
          'feed',
          'working',
          'progress',
          'watch',
          'team',
          'needs you',
          'done',
          'panel',
        ],
        // Open already, it would close it: the panel's own button does that.
        when: () => !panelOpen || !needsInPanel,
        run: () => {
          // Open on another page (an agent's steps, a finished turn): back to its first.
          if (panelOpen) activityPanel.api.show(ACTIVITY_HOME);
          else showActivity(ACTIVITY_HOME);
        },
      },
    ],
    [agent.isMain, panelOpen, needsInPanel, showActivity, activityPanel.api]
  );
  const [usageOpen, setUsageOpen] = useState(false);
  /** A starter's brief typed in with its blank still empty: not sendable as it is. */
  const [unfilled, setUnfilled] = useState<string | null>(null);
  /** The Chief's starter last typed in, for the line on where routines run. */
  const [pickedIdea, setPickedIdea] = useState<ChiefIdea | null>(null);
  // Driving an agent by hand (take over) was removed; an older Mac never
  // sends it to this build, so this stays false.
  const driven = Boolean(agent.takeover);
  const [remembering, setRemembering] = useState<AgentMessage | null>(null);

  // Who you can @mention here: everyone else on the team (the composer's
  // picker lists them in sidebar order).
  const mentionSet = useAgentsSelector(
    (s) => s.agents.filter((a) => !a.hidden && a.id !== agent.id),
    sameMentionable
  );
  const mentionsIn = (text: string): AgentRef[] =>
    mentionedAgents(text, mentionSet).map(({ id, name }) => ({ id, name }));

  useCommands(
    () => [
      {
        id: 'agents.scheduleCheckIn',
        title: `Schedule a routine for ${agent.name}…`,
        icon: <RoutineIcon size={14} />,
        category: 'action',
        keywords: ['routine', 'remind', 'every', 'recurring', 'later', 'scheduled'],
        when: () => engineReady,
        run: () => setScheduleOpen(true),
      },
      {
        id: 'agents.whenRoutine',
        title: `Start work for ${agent.name} when something happens…`,
        icon: <RoutineIcon size={14} />,
        category: 'action',
        keywords: [
          'when',
          'trigger',
          'event',
          'github',
          'mention',
          'linear',
          'folder',
          'watch',
          'routine',
        ],
        when: () => engineReady,
        run: () => {
          setScheduleWhen(true);
          setScheduleOpen(true);
        },
      },
      {
        id: 'agents.showUsage',
        title: 'Show usage',
        icon: <ActivityIcon size={14} />,
        category: 'navigation',
        keywords: [
          'usage',
          'limit',
          '5-hour',
          'weekly',
          'context',
          'quota',
          'pace',
          'accounts',
          'reset',
        ],
        when: () => engineReady,
        run: () => setUsageOpen(true),
      },
      {
        id: 'agents.renameConversation',
        title: 'Rename this conversation…',
        icon: <PencilIcon size={14} />,
        category: 'action',
        keywords: ['conversation', 'thread', 'title', 'name', 'chat'],
        when: () => Boolean(viewing),
        run: () => setRenamingConversation(true),
      },
      {
        id: 'agents.files',
        title: `Files shared with ${agent.name}`,
        icon: <PaperclipIcon size={14} />,
        category: 'navigation',
        keywords: ['agents', 'attachments', 'shared', 'downloads', 'report', 'documents'],
        run: () => setFilesOpen(true),
      },
    ],
    [agent.name, engineReady, viewing]
  );

  const toastError = useCallback((message: string) => showToast(message, 'error'), [showToast]);
  const attachments = useComposerAttachments(toastError);
  const { over: dropping, dom: dropHandlers } = useFileDrop(
    sectionRef,
    engineReady,
    (paths) => void attachments.addPaths(paths),
    (files) => attachments.addFiles(files)
  );
  const { pick } = attachments;
  const pickFiles = useCallback(() => {
    pick().catch((error: unknown) => toastError(errorText(error)));
  }, [pick, toastError]);

  // Quotes wait above the text as chips; each ⌘L adds one. They're sent as
  // Markdown blockquotes ahead of what was typed.
  const [quotes, setQuotes] = useState<string[]>([]);
  const insertQuote = useCallback((text: string) => {
    setQuotes((current) => [...current, text]);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);
  const removeQuote = useCallback(
    (index: number) => setQuotes((current) => current.filter((_, i) => i !== index)),
    []
  );
  const quoting = useQuoteSelection(scrollRef, sectionRef, insertQuote);
  // "Ask for changes" on a result card: the next message revises it. It
  // waits above the text like a quote, and goes with the send.
  // "Ask for changes" in a room opens this chat with the request staged.
  const [revising, setRevising] = useState<ResultRef | null>(() => takeHandedRevision(agent.id));

  useCommands(
    () => [
      {
        id: 'agents.attachFiles',
        title: `Attach files for ${agent.name}…`,
        icon: <PaperclipIcon size={14} />,
        category: 'navigation',
        keywords: ['agents', 'upload', 'image', 'screenshot', 'file', 'paperclip'],
        when: () => engineReady,
        run: pickFiles,
      },
    ],
    [agent.name, engineReady, pickFiles]
  );

  // Typing with the history focused (a clicked message, the scroll area)
  // writes in the composer, as in a messaging app: focus moves on the key
  // down, so the character itself lands in the field. Space, arrows and
  // shortcuts keep scrolling and acting where they are; a field inside a card
  // (a secret, a note) keeps its own keys.
  const typeIntoComposer = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key.length !== 1 || event.key === ' ' || event.nativeEvent.isComposing) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select, [contenteditable="true"], [role="menu"]')) return;
    const input = inputRef.current;
    if (!input || input.readOnly || input.disabled) return;
    input.focus({ preventScroll: true });
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }, []);

  // Focus the composer on open (mounted once per agent, keyed by id, so the
  // draft starts empty) and again when dictation ends, wherever it started.
  useEffect(() => {
    if (!dictating) inputRef.current?.focus();
  }, [dictating]);

  // A pending bubble gives way as soon as its message is in the store, which
  // can be before the send call returns (the backend's event can win). The
  // persisted message then renders under the pending bubble's key.
  const { shown, aliases, failed, sending } = useMemo(() => {
    const list = foldResultReplies(messages ?? []);
    const aliases = new Map<string, string>();
    const local: AgentMessage[] = [];
    const failed = new Set<string>();
    const sending = new Map<string, DraftAttachment[]>();
    for (const p of sentIn(pending, viewing)) {
      const match =
        list.find((m) => m.id === p.id) ??
        list.find(
          (m) => m.kind === 'user' && m.text === p.text && m.ts >= p.ts - 5000 && !aliases.has(m.id)
        );
      if (match) {
        aliases.set(match.id, p.key);
        continue;
      }
      local.push({
        id: p.key,
        agentId: agent.id,
        ts: p.ts,
        kind: 'user',
        text: p.text,
        mentions: p.mentions,
        ...(p.revises ? { revises: p.revises } : {}),
        ...(p.replyTo ? { replyTo: p.replyTo } : {}),
      });
      if (p.failed) failed.add(p.key);
      else if (p.files) sending.set(p.key, p.files);
    }
    // Sent while dictation still tidies it: here at once, dimmed, until it goes.
    if (held !== null)
      local.push({ id: HELD_ID, agentId: agent.id, ts: Date.now(), kind: 'user', text: held });
    return { shown: [...list, ...local], aliases, failed, sending };
  }, [messages, pending, agent.id, held, viewing]);

  // What the rows read from the agent. A status or activity change re-renders
  // the header and the indicator, never the history.
  const rowAgent = useMemo(() => agent, [agent.id, agent.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const projectsCtx = useAgentProjects();
  // Whose home a picture in the gallery lives in: this agent, or one whose
  // line shows here (a peer's), read when the picture opens.
  const galleryAgentOf = useCallback(
    (id: string) => (id === rowAgent.id ? rowAgent : agentIn(getAgentsSnapshot().agents, id)),
    [rowAgent]
  );
  // Tints for @mentions (each agent's key colourway), keyed by the
  // colourways themselves: a status event elsewhere gives a new agents list
  // but the same colourways.
  const colorKey = useAgentsSelector((s) =>
    s.agents.map((a) => `${a.id}:${agentColorway(a)}`).join(' ')
  );
  // Who exists, and who is visible, as strings: the same for every status event.
  const allIds = useAgentsSelector((s) => s.agents.map((a) => a.id).join(' '));
  const visibleIds = useAgentsSelector((s) =>
    s.agents
      .filter((a) => !a.hidden)
      .map((a) => a.id)
      .join(' ')
  );
  const existing = useMemo(() => new Set(allIds.split(' ')), [allIds]);
  const visible = useMemo(() => new Set(visibleIds.split(' ')), [visibleIds]);
  const colorwayOf = useMemo(() => {
    const colors = new Map(colorKey.split(' ').map((pair) => pair.split(':') as [string, string]));
    return (id: string) => colors.get(id);
  }, [colorKey]);

  // Another agent's request (a question its project session is waiting on)
  // is offered here one way only: the "Review <name>'s request" chip at the
  // foot, which opens the same card in place. Not also as a full card inline.
  // Keyed by the owners themselves: the same owners must not rebuild the history.
  const foreignKey = useMemo(() => {
    const owners = new Set<string>();
    for (const m of shown) {
      const owner = m.approval?.prompt?.owner.id;
      if (!owner || owner === agent.id) continue;
      if (visible.has(owner)) owners.add(owner);
    }
    return [...owners].sort().join(' ');
  }, [shown, agent.id, visible]);
  const foreignOwners = useMemo(
    () => new Set(foreignKey ? foreignKey.split(' ') : []),
    [foreignKey]
  );
  const owned = useMemo(
    () =>
      foreignOwners.size === 0
        ? shown
        : shown.filter((m) => !foreignOwners.has(m.approval?.prompt?.owner.id ?? '')),
    [shown, foreignOwners]
  );
  // What it said on the way through a turn goes in the turn's steps, not the
  // chat: the chat keeps the answer (`turnChatter`; a display grouping only).
  // Read from the running turn only its start and its newest step, so a
  // status tick (every second) doesn't rebuild the history.
  const runningWork = agent.status.state === 'idle' ? null : agent.status.work;
  const runStart = runningWork?.startedAt ?? null;
  const runLast = runningWork ? lastStepAt(runningWork) : null;
  // Remarks on the way and what it sent teammates mid-turn, by the rule the
  // phone uses too (`turnSideLines`).
  const side = useMemo(
    () =>
      turnSideLines(
        owned,
        runStart === null
          ? null
          : {
              startedAt: runStart,
              stepCount: 0,
              steps: [],
              fileCount: 0,
              lastStepAt: runLast ?? undefined,
            },
        jumpTo
      ),
    [owned, runStart, runLast, jumpTo]
  );
  const hiddenKey = [...side.hidden].join(' ');
  const listed = useMemo(() => {
    if (!hiddenKey) return owned;
    const hidden = new Set(hiddenKey.split(' '));
    return owned.filter((m) => !hidden.has(m.id));
  }, [owned, hiddenKey]);
  const chatterLines = useMemo(
    () => ({ byAnchor: side.byAnchor, live: side.live, openAgent: onOpenAgent }),
    [side, onOpenAgent]
  );
  // The agent's open copy of its project: only its newest card offers Keep /
  // Discard, and that card reads the live status (it waits while working).
  const copyId = agent.copy?.id;
  const liveCopyCard = useMemo(() => {
    if (!copyId) return null;
    for (let i = shown.length - 1; i >= 0; i--) {
      const m = shown[i];
      if (m.kind === 'changes' && m.changes?.copy?.id === copyId) return m.id;
    }
    return null;
  }, [shown, copyId]);
  // Said in a room, a line folds to "Replied in <room>", except the card for
  // its open copy (Keep / Discard stays here too) and lines from a room that
  // is gone, which have nowhere else to be read.
  const roomsLoaded = useAgentsSelector((s) => s.roomsLoaded);
  const roomIds = useAgentsSelector((s) => s.rooms.map((r) => r.id).join(' '));
  const items = useMemo(() => {
    const rooms = new Set(roomIds ? roomIds.split(' ') : []);
    return buildChatItems(listed, {
      unfolded: liveCopyCard,
      folds: (roomId) => !roomsLoaded || rooms.has(roomId),
    });
  }, [listed, liveCopyCard, roomsLoaded, roomIds]);
  // The lines in the DOM: from `mountFrom` on (all of them when null). Until
  // the chat's lines are in (undefined), the newest page of whatever arrives:
  // decided on an empty chat, null mounted all 5,000 lines of a big one the
  // moment they loaded, and the pane stayed blank while they drew.
  const [mountChoice, setMountFrom] = useState<string | null | undefined>(() =>
    items.length > 0 ? newestFrom(items, MOUNT_PAGE) : undefined
  );
  const mountFrom = mountChoice === undefined ? newestFrom(items, MOUNT_PAGE) : mountChoice;
  // Settled once the lines are in, so lines that arrive later add to it.
  useLayoutEffect(() => {
    if (mountChoice === undefined && items.length > 0) setMountFrom(newestFrom(items, MOUNT_PAGE));
  }, [mountChoice, items]);
  // A different conversation's lines: open on its newest page again.
  const mountedKey = useRef(chatKey);
  useLayoutEffect(() => {
    if (mountedKey.current === chatKey) return;
    mountedKey.current = chatKey;
    setMountFrom(undefined);
  }, [chatKey]);
  const startIndex = useMemo(() => mountStart(items, mountFrom, MOUNT_PAGE), [items, mountFrom]);
  // What the message area shows: loading, couldn't read, the welcome, or the lines.
  const body = chatBody(messages, items.length, chatUnreadable(chatKey));
  const copyAgent = liveCopyCard ? agent : undefined;
  // Each result's newest version is drawn in full; older ones fold.
  const newestResult = useMemo(() => new Set(newestResults(shown).values()), [shown]);
  // Every version of each result, for a card's version switcher (v1 · v2).
  // Kept as the same Map while no result changed: `shown` is a new array for
  // every streamed draft (40 ms), and a new Map here re-rendered every result
  // card in the history through the context below (100 renders in a 3.5 KB
  // reply at 2,000 lines).
  const versionsRef = useRef<Map<string, ResultCard[]> | null>(null);
  const versionsByResult = useMemo(() => {
    const next = resultVersions(shown);
    const prev = versionsRef.current;
    const same =
      prev !== null &&
      prev.size === next.size &&
      [...next].every(([id, cards]) => {
        const was = prev.get(id);
        return was?.length === cards.length && cards.every((c, i) => c === was[i]);
      });
    if (same) return prev;
    versionsRef.current = next;
    return next;
  }, [shown]);
  /** Nothing yet but what the Chief said first: the user hasn't spoken. */
  const greetingOnly =
    agent.isMain &&
    shown.length > 0 &&
    shown.every((m) => m.kind === 'agent') &&
    agent.status.state === 'idle';
  // The Chief's greeting (its first line) and scripted steps type themselves out.
  const chiefScripts = agent.isMain;
  const firstShownId = shown[0]?.id;
  /** The Chief just asked "what do you want me to do?" (they started fresh). */
  const lastShown = shown[shown.length - 1];
  const freshAsked =
    agent.isMain &&
    agent.status.state === 'idle' &&
    lastShown?.kind === 'agent' &&
    isFreshAsk(lastShown);
  const templateFirstOpen =
    !agent.isMain &&
    agent.template !== undefined &&
    shown.length > 0 &&
    shown.every((m) => m.kind === 'note') &&
    agent.status.state === 'idle';
  /** A new agent's welcome is up and the user hasn't spoken: its own starters. */
  const firstOpen = !agent.isMain && agent.status.state === 'idle' && showsStarters(agent, shown);
  const livePeerLines = useMemo(() => newestPeerGroups(items), [items]);
  const similar = useMemo(() => approvalSeries(items), [items]);
  // Cards waiting in this chat. One shows as itself; two or more never stack:
  // they are one "Waiting on you" line where the newest was, and live in
  // Needs you (the owner, 17 Dec 2026: "there's 8 bazillion different things").
  const waitingHereCards = useMemo(
    () =>
      items.flatMap((item) =>
        item.type === 'message' &&
        item.message.kind === 'approval' &&
        item.message.approval?.status === 'pending'
          ? [item.message]
          : []
      ),
    [items]
  );
  const stacked =
    waitingHereCards.length > 1 || (needsInPanel && waitingHereCards.length > 0)
      ? waitingHereCards
      : null;
  // "Setting up your team", in the Chief's chat after an import. Its logins
  // are answered on it, so they aren't offered again as "Review X's request".
  const teamSetup = useTeamSetup();
  const setupHere = agent.isMain ? teamSetup : null;
  // First run's "bring your agents over", step by step in this chat.
  const guideLive = useImportGuide(agent.isMain);
  // The card sits where it was posted, like a message: everything said
  // after it comes below it (-1: above the lines loaded so far).
  const setupAt = useMemo(
    () => (setupHere ? setupItemIndex(items, setupAnchorTs(setupHere, listed), hasOlder) : -1),
    [setupHere, items, listed, hasOlder]
  );
  // These read only the turn's state and start, and a take-over's: not the
  // activity line that changes with every step.
  const turnState = agent.status.state;
  const turnSince = agent.status.since;
  const takeoverSince = agent.takeover?.since;
  // Your messages the turn took mid-turn: joined, so a new status with the
  // same ids doesn't rebuild everything that reads the turn.
  const handedKey = agent.status.work?.handed?.join('\n') ?? '';
  const heardKey = agent.status.work?.heard?.join('\n') ?? '';
  const turn = useMemo(
    () =>
      ({
        status: { state: turnState, since: turnSince },
        takeover: takeoverSince === undefined ? undefined : { since: takeoverSince },
        handed: handedKey ? handedKey.split('\n') : undefined,
        heard: heardKey ? heardKey.split('\n') : undefined,
      }) satisfies AgentTurn,
    [turnState, turnSince, takeoverSince, handedKey, heardKey]
  );
  const drivingId = useMemo(() => drivingBriefId(items, turn), [items, turn]);
  // Retry belongs to the newest failure only, and only if nothing was said
  // since. It sends that message again whole: its words and its files.
  const retrySource = useMemo(() => retrySourceFor(shown), [shown]);
  // Cut off and not picked up by itself: Continue instead.
  const continuing = useMemo(() => continuesFrom(shown), [shown]);
  const retryId = retrySource || continuing ? shown[shown.length - 1].id : null;
  // Mid-turn, what you send waits for the next turn. The newest waiting
  // message says so and offers to interrupt instead.
  const busy = agent.status.state !== 'idle';
  // Edit and resend, Fork from here, Rewind to here (`AgentGoBack`).
  const goBack = useMemo(
    () => ({ agentName: agent.name, working: busy, driven }),
    [agent.name, busy, driven]
  );
  /** The sent message being edited: sending goes back to just before it. */
  const [editing, setEditing] = useState<AgentMessage | null>(null);
  // Replying to a message: one at a time, shown above the box and sent with the words.
  const [replying, setReplying] = useState<ReplyRef | null>(null);
  const [goBackAsk, setGoBackAsk] = useState<GoBackAsk | null>(null);
  const [goingBack, setGoingBack] = useState(false);
  // "Also undo the code changes since then" (`rewind_code`): asked of the
  // Mac for the message being rewound to or edited, off until picked.
  const where = viewing ?? FIRST_CONVERSATION;
  const rewindCode = useUndoCode(
    agent.id,
    where,
    goBackAsk?.action === 'rewind' ? goBackAsk.messageId : null
  );
  const editCode = useUndoCode(agent.id, where, editing?.id ?? null);
  // Another conversation on screen: an edit or a confirm was about this one's message.
  useEffect(() => {
    setEditing(null);
    setGoBackAsk(null);
  }, [viewing]);
  const onGoBack = useStableEvent((action: GoBackAction, message: AgentMessage) => {
    if (action === 'edit') {
      setEditing(message);
      // The reply it answered goes again with the edit (the line shows it).
      setReplying(message.replyTo ?? null);
      typeStarter(message.text);
      return;
    }
    setGoBackAsk({ action, messageId: message.id, text: message.text });
  });
  const confirmGoBack = async () => {
    if (!goBackAsk) return;
    setGoingBack(true);
    try {
      if (goBackAsk.action === 'fork') await forkConversation(agent.id, where, goBackAsk.messageId);
      else await rewindConversation(agent.id, where, goBackAsk.messageId, rewindCode.undo);
      setGoBackAsk(null);
    } catch (error) {
      showToast(formatCommandError(asCommandError(error)), 'error');
    } finally {
      setGoingBack(false);
    }
  };
  // What a rewind passed over in the conversation on screen, folded.
  const conversationList = useAgentsSelector((s) => s.conversations[agent.id]);
  const rewinds = conversationList?.items.find((c) => c.id === viewing)?.rewinds;
  const rewound = useMemo(() => rewoundIds(rewinds), [rewinds]);
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFold = useCallback((id: string) => setOpenFolds((open) => openOneFold(open, id)), []);
  // Lines still on their way have no place in the log to go back to yet.
  const localIds = useMemo(() => new Set(pending.map((p) => p.key)), [pending]);
  // Your messages that can be gone back to, newest first: ⌘K's picker.
  const ownRecent = useMemo(() => {
    const out: AgentMessage[] = [];
    for (let i = shown.length - 1; i >= 0 && out.length < GO_BACK_PICK_MAX; i--) {
      const m = shown[i];
      if (m.kind === 'user' && !localIds.has(m.id) && !rewound.has(m.id)) out.push(m);
    }
    return out;
  }, [shown, localIds, rewound]);
  const lastOwn = ownRecent[0] ?? null;
  const [picking, setPicking] = useState(false);
  useEffect(() => setPicking(false), [viewing]);
  const pickGoBack = (action: GoBackAction, id: string) => {
    const m = ownRecent.find((x) => x.id === id);
    setPicking(false);
    if (m) onGoBack(action, m);
  };
  useCommands(
    () =>
      ownRecent.length > 0
        ? [
            {
              id: 'agents.goBack.pick',
              title: GO_BACK_MENU,
              subtitle: `Edit, fork or rewind, in your chat with ${agent.name}`,
              icon: GO_BACK_ICONS.rewind,
              category: 'action' as const,
              keywords: [
                'rewind',
                'fork',
                'edit',
                'resend',
                'undo',
                'branch',
                'go back',
                'earlier',
              ],
              run: () => setPicking(true),
            },
          ]
        : [],
    [ownRecent.length, agent.name]
  );
  useCommands(
    () =>
      lastOwn
        ? GO_BACK_ORDER.map((action) => ({
            id: `agents.goBack.${action}`,
            title: `${GO_BACK_LABELS[action]}: your last message to ${agent.name}`,
            icon: GO_BACK_ICONS[action],
            category: 'action' as const,
            keywords: ['rewind', 'fork', 'edit', 'resend', 'undo', 'branch', 'go back', 'retry'],
            when: () => goBackBlocked(action, goBack) === null,
            run: () => onGoBack(action, lastOwn),
          }))
        : [],
    [lastOwn, agent.name, goBack, onGoBack]
  );
  const queuedId = useMemo(() => {
    const waiting = shown.filter((m) => !failed.has(m.id) && isQueued(m, turn));
    return waiting[waiting.length - 1]?.id ?? null;
  }, [shown, failed, turn]);
  // A card left open after the turn ended is not "working": no dots, no Stop.
  const working = agent.status.state === 'working';
  // What waits on you, said on the working row with a real Review: it opens
  // Needs you on the first waiting card.
  const openNeedsYou = useOpenNeedsYou();
  const needsOk = useMemo(() => {
    const pending = (messages ?? []).filter((m) => m.approval?.status === 'pending');
    if (pending.length === 0) return undefined;
    return {
      line: needsOkLine(pending.map((m) => m.approval!)),
      onReview: () => openNeedsYou(pending[0].id),
    };
  }, [messages, openNeedsYou]);
  const waitingHere = agent.status.state === 'waiting' && !!needsOk;
  // The working line stays until the reply is there; it lands whole.
  // While the panel lists what waits, the chat keeps to its one quiet line.
  const indicator = usePresence(working || (waitingHere && !needsInPanel));
  const jump = usePresence(!atBottom);
  // What it's doing now goes above what's waiting: the indicator sits before
  // the run of queued messages at the end, not under them.
  const queuedFrom = useMemo(() => {
    let from = items.length;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.type === 'day') continue;
      if (item.type !== 'message' || !isQueued(item.message, turn)) break;
      from = i;
    }
    // Leave a day divider that opens the run above the indicator, with its day.
    while (from < items.length && items[from].type === 'day') from++;
    return from;
  }, [items, turn]);

  // Only lines that arrive while the chat is open animate in.
  const messageIds = useMemo(() => messages?.map((m) => m.id), [messages]);
  const isArrived = useArrivals(messageIds);
  const arrivedAt = useCallback(
    function arrivedAt(index: number): boolean {
      const item = items[index];
      if (!item) return false;
      if (item.type === 'day') return arrivedAt(index + 1);
      return isArrived(item.type === 'message' ? item.message.id : item.messages[0].id);
    },
    [items, isArrived]
  );
  const newestArrived = arrivedAt(items.length - 1);

  const messagesRef = useRef<HTMLDivElement>(null);
  const { follow, isGliding, readerLeft } = useFollowBottom(scrollRef, messagesRef, atBottomRef);
  useRowAnchoring(scrollRef, messagesRef, atBottomRef);
  useNextLine(messagesRef);
  useMessageGaps(messagesRef);

  // Follow new content only if the reader was already at the bottom: glide
  // to a new line, land on the bottom (before paint) on first render. A reply
  // growing is not a new line: it stays pinned without a glide per word.
  const lastItem = items[items.length - 1];
  const lastKey = !lastItem
    ? ''
    : lastItem.type === 'day'
      ? `day-${lastItem.ts}`
      : lastItem.type === 'message'
        ? lastItem.message.id
        : lastItem.messages[0].id;
  const lastKeyRef = useRef(lastKey);
  // Only a new last line asks: anything that merely grows or shrinks (the
  // working line, a reply streaming, a card answered) is the ResizeObserver's
  // in `useFollowBottom`. Asking on every status change read the whole
  // history's layout inside the commit, which was most of a busy chat's cost.
  const newestArrivedRef = useRef(newestArrived);
  newestArrivedRef.current = newestArrived;
  useLayoutEffect(() => {
    const isNew = lastKeyRef.current !== lastKey;
    lastKeyRef.current = lastKey;
    if (atBottomRef.current) follow(newestArrivedRef.current && isNew);
  }, [lastKey, follow]);

  // A new card that asks, landing while you're near the newest line but not
  // on it (reading a little way up): bring its answers into view, once per
  // card. On the newest line the follow above already does; far up, it never
  // yanks you away from what you went back to read.
  const waitingCards = (messages ?? [])
    .filter((m) => m.approval?.status === 'pending')
    .map((m) => m.id)
    .join(' ');
  const hasRows = messages !== undefined && messages.length > 0;
  useEffect(() => {
    if (hasRows) markLaunchAfterPaint('first-chat');
  }, [hasRows]);
  const seenCardsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (messages === undefined) return;
    const ids = waitingCards ? waitingCards.split(' ') : [];
    const seen = seenCardsRef.current;
    seenCardsRef.current = new Set([...(seen ?? []), ...ids]);
    // The cards already waiting when the chat opened aren't new.
    if (!seen) return;
    const fresh = ids.filter((id) => !seen.has(id));
    const id = fresh[fresh.length - 1];
    const el = scrollRef.current;
    if (!id || !el || atBottomRef.current) return;
    const away = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (away > el.clientHeight * 1.5) return;
    const frame = requestAnimationFrame(() => {
      const row = messagesRef.current?.querySelector<HTMLElement>(
        `[data-message-ids~="${CSS.escape(id)}"]`
      );
      row?.scrollIntoView({ block: 'end', behavior: scrollMotion() });
    });
    return () => cancelAnimationFrame(frame);
  }, [waitingCards, messages]);

  // Older lines load above as you near the top. The line that was first stays
  // exactly where it was on screen: its offset in the content is taken before
  // the load and the scroll moved by however far it was pushed down.
  const anchorRef = useRef<{ firstId: string; el: HTMLElement; offset: number } | null>(null);
  const loadEarlier = useCallback(() => {
    const first = messagesRef.current?.querySelector<HTMLElement>('[data-message-ids]');
    const firstId = messages?.[0]?.id;
    if (!first || !firstId) return;
    // Everything loaded is mounted by now, and so will what arrives be.
    setMountFrom(null);
    anchorRef.current = { firstId, el: first, offset: first.offsetTop };
    // WebKit has no scroll anchoring; Chromium's would add its own correction
    // to ours, so it's off until the page is in.
    const el = scrollRef.current;
    if (el) el.style.overflowAnchor = 'none';
    if (!chatKey) return;
    void loadOlderMessages(chatKey).then(() =>
      // Nothing came (a failed read): stand down.
      requestAnimationFrame(() => {
        if (anchorRef.current?.firstId !== firstId) return;
        anchorRef.current = null;
        if (el) el.style.overflowAnchor = '';
      })
    );
  }, [chatKey, messages]);
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const el = scrollRef.current;
    // Only once the older lines are in: a reply landing meanwhile isn't it.
    if (!anchor || !el || messages?.[0]?.id === anchor.firstId) return;
    anchorRef.current = null;
    if (anchor.el.isConnected) el.scrollTop += anchor.el.offsetTop - anchor.offset;
    el.style.overflowAnchor = '';
  }, [messages]);

  // Lines already loaded but not yet mounted come in above the same way,
  // before anything is asked of the backend.
  const revealRef = useRef<{ el: HTMLElement; offset: number } | null>(null);
  const revealEarlier = useCallback(() => {
    if (revealRef.current) return;
    const first = messagesRef.current?.querySelector<HTMLElement>('[data-message-ids]');
    const el = scrollRef.current;
    if (!first || !el) return;
    revealRef.current = { el: first, offset: first.offsetTop };
    el.style.overflowAnchor = 'none';
    setMountFrom(newestFrom(items, items.length - startIndex + MOUNT_PAGE));
  }, [items, startIndex]);
  useLayoutEffect(() => {
    const anchor = revealRef.current;
    const el = scrollRef.current;
    if (!anchor || !el) return;
    revealRef.current = null;
    if (anchor.el.isConnected) el.scrollTop += anchor.el.offsetTop - anchor.offset;
    el.style.overflowAnchor = '';
  }, [startIndex]);

  // Back at the newest line after reading far up: once the reader has stayed
  // there a moment, the lines mounted on the way up are let go again, as a
  // reopened chat would be. They are still loaded, and scrolling up mounts
  // them again. A chat open all day, read back through once, held thousands
  // of rows (130,000 elements at 5,000 lines) until it was closed. Let go a
  // few rows at a time, oldest first: all at once was a two-second task
  // (removing rows is what costs: about 0.4 ms each in Chrome).
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const mountedCount = items.length - startIndex;
  const lettingGo = useRef(false);
  useEffect(() => {
    if (!atBottom) lettingGo.current = false;
    if (!atBottom || mountedCount <= MOUNT_PAGE * 2) return;
    const step = window.setTimeout(
      () => {
        if (!atBottomRef.current) return;
        lettingGo.current = true;
        const keep = Math.max(MOUNT_PAGE, mountedCount - LET_GO_STEP);
        setMountFrom(newestFrom(itemsRef.current, keep));
      },
      lettingGo.current ? LET_GO_STEP_MS : LET_GO_AFTER_MS
    );
    return () => window.clearTimeout(step);
  }, [atBottom, mountedCount]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || isGliding()) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
    // Following, and the reader didn't move it up: the page moved under it
    // (lines above drawn at their real height, a card's pictures loading).
    // Stay with the newest line.
    if (!bottom && atBottomRef.current && !readerLeft()) {
      follow(false);
      return;
    }
    atBottomRef.current = bottom;
    setAtBottom(bottom);
    if (el.scrollTop >= el.clientHeight * LOAD_AHEAD_SCREENS) return;
    if (startIndex > 0) revealEarlier();
    else if (hasOlder) loadEarlier();
  }, [isGliding, readerLeft, follow, hasOlder, loadEarlier, startIndex, revealEarlier]);

  // A search hit: bring its line to the middle and flash it. A line older
  // than what's loaded loads back to it first (once); one that's gone just stops.
  const jumpLoad = useRef<{ id: string; done: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!jumpTo || !messages) return;
    const target = messagesRef.current?.querySelector<HTMLElement>(
      `[data-message-ids~="${CSS.escape(jumpTo)}"]`
    );
    if (!target) {
      // Loaded, but above the lines mounted so far: mount from it.
      const at = itemIndexOf(items, jumpTo);
      if (at >= 0 && at < startIndex) {
        setMountFrom(jumpTo);
        return;
      }
      const load = jumpLoad.current;
      if (load?.id !== jumpTo && hasOlder) {
        const entry = { id: jumpTo, done: false };
        jumpLoad.current = entry;
        void loadOlderMessages(chatKey ?? agent.id, jumpTo).then(() => {
          entry.done = true;
        });
      } else if (load?.id !== jumpTo || load.done) {
        onJumped?.();
      }
      return;
    }
    // The scroll handler settles `atBottom`; until then, don't follow new lines.
    atBottomRef.current = false;
    // A tall row (a card) centred puts its answers below the fold: its bottom
    // edge goes to the bottom of the view instead.
    const view = scrollRef.current?.clientHeight ?? 0;
    const tall = view > 0 && target.offsetHeight > view * 0.6;
    target.scrollIntoView({ block: tall ? 'end' : 'center', behavior: scrollMotion() });
    // Restart the flash if it's already running (the same hit, clicked twice).
    target.removeAttribute('data-flash');
    void target.offsetWidth;
    target.setAttribute('data-flash', '');
    const clear = (e: AnimationEvent) => {
      if (e.animationName !== 'agents-motion-flash') return;
      target.removeAttribute('data-flash');
      target.removeEventListener('animationend', clear);
    };
    target.addEventListener('animationend', clear);
    // Typing goes on in this conversation, not into whatever was clicked.
    inputRef.current?.focus({ preventScroll: true });
    onJumped?.();
  }, [jumpTo, messages, hasOlder, agent.id, chatKey, onJumped, items, startIndex]);

  // Continue (the bar, ⌘K, What's in flight): go to the card where it was
  // posted, mounting or loading back to it first, and flash it.
  const setupReveal = useTeamSetupReveal(agent.isMain);
  const setupRevealed = useRef(0);
  useLayoutEffect(() => {
    const ask = setupReveal.ask;
    if (!ask || setupRevealed.current === ask || !setupHere) return;
    const row = messagesRef.current?.querySelector<HTMLElement>('[data-team-setup]');
    if (!row) {
      if (setupAt >= 0 && setupAt < startIndex) {
        const id = items.slice(setupAt).map(itemMessageId).find(Boolean);
        if (id) {
          setMountFrom(id);
          return;
        }
      }
      if (setupAt < 0 && hasOlder && chatKey) {
        void loadOlderMessages(chatKey);
        return;
      }
      setupRevealed.current = ask;
      setupReveal.done();
      return;
    }
    setupRevealed.current = ask;
    setupReveal.done();
    atBottomRef.current = false;
    row.scrollIntoView({ block: 'center', behavior: scrollMotion() });
    row.removeAttribute('data-flash');
    void row.offsetWidth;
    row.setAttribute('data-flash', '');
    const clear = (e: AnimationEvent) => {
      if (e.animationName !== 'agents-motion-flash') return;
      row.removeAttribute('data-flash');
      row.removeEventListener('animationend', clear);
    };
    row.addEventListener('animationend', clear);
  }, [setupReveal, setupHere, setupAt, startIndex, items, hasOlder, chatKey]);

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: scrollMotion() });
  };

  const staged = attachments.items;

  const interrupt = async (messageId: string, clicked = false) => {
    try {
      const accepted = await interruptAgent(agent.id, messageId);
      if (clicked) {
        showToast(
          accepted
            ? 'Stopping to read this now'
            : 'Nothing to stop. It may already be reading this.',
          'info'
        );
      }
    } catch (error) {
      showToast(formatCommandError(asCommandError(error)), 'error');
    }
  };

  /** `now`: interrupt the turn in progress once it has the message (⌘↵). */
  const deliver = async (entry: Pending, now = false) => {
    try {
      const ids = entry.mentions.map((m) => m.id);
      const message = await sendAgentMessage(
        agent.id,
        entry.text,
        entry.resend,
        ids,
        entry.revises?.id,
        entry.conversation ?? viewing,
        undefined,
        entry.replyTo?.id
      );
      setPending((list) => list.map((p) => (p.key === entry.key ? { ...p, id: message.id } : p)));
      upsertMessage(message);
      if (now) await interrupt(message.id);
    } catch (error) {
      setPending((list) => list.map((p) => (p.key === entry.key ? { ...p, failed: true } : p)));
      showToast(formatCommandError(asCommandError(error)), 'error');
    }
  };

  // Words alone appear at once and retry in place. Files have to be copied
  // into the agent's home first, so that send shows them as they were staged,
  // marked "Sending…", and a failure puts everything back in the composer.
  const sendWithFiles = async (
    typed: string,
    quoted: string[],
    files: typeof staged,
    now: boolean
  ) => {
    atBottomRef.current = true;
    const text = withQuotes(quoted, typed);
    const asked = revising;
    const replied = replying;
    const entry = newPending(text, mentionsIn(typed), {
      conversation: viewing,
      files,
      ...(asked ? { revises: asked } : {}),
      ...(replied ? { replyTo: replied } : {}),
    });
    setPending((list) => [...list, entry]);
    try {
      const outgoing = await toOutgoing(files);
      const ids = entry.mentions.map((m) => m.id);
      const message = await sendAgentMessage(
        agent.id,
        text,
        outgoing,
        ids,
        asked?.id,
        viewing,
        undefined,
        replied?.id
      );
      setPending((list) =>
        list.map((p) => (p.key === entry.key ? { ...p, id: message.id, files: undefined } : p))
      );
      upsertMessage(message);
      if (now) await interrupt(message.id);
    } catch (error) {
      setPending((list) => list.filter((p) => p.key !== entry.key));
      setDraft(typed);
      setQuotes(quoted);
      setRevising(asked);
      setReplying(replied);
      attachments.setItems(files);
      showToast(formatCommandError(asCommandError(error)), 'error');
    }
  };

  /** Words alone (or a retry's files, already here): on screen at once, and in the row. */
  const sendText = (text: string, now = false, extra: Partial<Pending> = {}) => {
    atBottomRef.current = true;
    const entry = newPending(text, extra.mentions ?? mentionsIn(text), {
      conversation: viewing,
      ...extra,
    });
    setPending((list) => [...list, entry]);
    markSent(agent.id, text);
    void deliver(entry, now);
  };

  /** A starter: sent, and the composer ready for the answer to whatever it asks back. */
  const sendStarter = (text: string) => {
    sendText(text);
    inputRef.current?.focus();
  };

  /** Words in the composer, caret at the end, for the user to finish and send. */
  const typeStarter = (text: string) => {
    setDraft(text);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(text.length, text.length);
    });
  };

  /**
   * How a block's answer goes back (`blocks/blockReply.tsx`): sent as your
   * message, or typed into the composer when the blocks came from a turn
   * reading outside text. Kept stable, so a new message doesn't redraw
   * every chart.
   */
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const replyApi = useMemo<ReplyApi>(
    () => ({
      reply: (m) => {
        setReplying(replyTargetOf(m, agent.name));
        requestAnimationFrame(() => inputRef.current?.focus());
      },
      cancel: () => setReplying(null),
      has: (id) => shownRef.current.some((m) => m.id === id),
      jump: (id) => {
        const row = messagesRef.current?.querySelector<HTMLElement>(
          `[data-message-ids~="${CSS.escape(id)}"]`
        );
        if (!row) return false;
        row.scrollIntoView({ block: 'center', behavior: scrollMotion() });
        row.setAttribute('data-flash', '');
        window.setTimeout(() => row.removeAttribute('data-flash'), 700);
        return true;
      },
    }),
    // inputRef and messagesRef are stable refs.

    [agent.name]
  );
  const replySend = useStableEvent((text: string) => sendStarter(text));
  const replyStage = useStableEvent((text: string) => typeStarter(text));
  const blockReply = useMemo<BlockReply>(
    () => ({
      send: replySend,
      stage: replyStage,
      answerOf: (id) => answerAfter(shownRef.current, id),
      newest: () => newestSaid(shownRef.current),
    }),
    // A message arriving can answer a block: re-read then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [replySend, replyStage, shown.length]
  );

  /** An idea for the Chief: its brief typed out for the user to finish, nothing sent. */
  // The brief goes in with its blank at the end and the caret on it; until
  // something is written there, it can't be sent (`unfilled`).
  const startIdea = (idea: ChiefIdea) => {
    setUnfilled(idea.text);
    setPickedIdea(idea);
    typeStarter(idea.text);
  };
  const chiefStarters = (
    <ChiefStarters onIdea={startIdea} onMore={onMoreIdeas} picked={pickedIdea} />
  );
  const template = agent.isMain ? null : templateOf(agent);
  const templateStarters = template && (
    <TemplateStarters
      template={template}
      engine={agent.engine}
      onStarter={(s) => (s.send ? sendStarter(s.text) : typeStarter(s.text))}
      onOpenApps={onOpenApps}
    />
  );

  const retryFailed = () => {
    if (continuing) {
      sendText(CONTINUE_TEXT);
      return;
    }
    if (!retrySource) return;
    sendText(retrySource.text, false, retryExtras(agent, retrySource));
  };

  /** "Retry at 3:00 PM": a one-time check-in at the reset, carrying what was asked and its files. */
  const retryAt = async (at: number) => {
    // A check-in carries words only: its files are named by where they are.
    const files = retrySource ? resendable(agent, retrySource).flatMap((f) => f.path ?? []) : [];
    try {
      await createCheckIn(agent.id, whenAt(at), retryNote(retrySource?.text ?? '', files));
      await refreshAgents();
    } catch (error) {
      showToast(formatCommandError(asCommandError(error)), 'error');
    }
  };

  /** `now`: rather than queue behind the turn in progress, interrupt it. */
  const send = useStableEvent((asked: boolean = false) => {
    // Waiting on a card: a message is the answer. It goes now (the turn
    // waiting on the card is interrupted and the card closes as moved on),
    // rather than waiting behind a question nobody must answer.
    const now = asked || (agent.status.state === 'waiting' && !agent.takeover);
    const draft = getDraft();
    const canSend = draft.trim().length > 0 || staged.length > 0 || quotes.length > 0;
    if (!canSend || dictating) return;
    const typed = draft.trim();
    dictation.noteSent(typed);
    // Edit and resend: back to just before the message, then this goes there.
    if (editing) {
      const target = editing;
      const files = staged;
      const quoted = quotes;
      const replied = replying ?? target.replyTo ?? null;
      setEditing(null);
      setReplying(null);
      setDraft('');
      setQuotes([]);
      if (files.length) attachments.setItems([]);
      void rewindConversation(
        agent.id,
        viewing ?? FIRST_CONVERSATION,
        target.id,
        editCode.undo
      ).then(
        () => {
          if (files.length) void sendWithFiles(typed, quoted, files, false);
          else sendText(withQuotes(quoted, typed), false, replied ? { replyTo: replied } : {});
        },
        (error: unknown) => {
          setEditing(target);
          setReplying(replied);
          setDraft(typed);
          setQuotes(quoted);
          if (files.length) attachments.setItems(files);
          showToast(formatCommandError(asCommandError(error)), 'error');
        }
      );
      return;
    }
    setDraft('');
    setQuotes([]);
    setRevising(null);
    setReplying(null);
    if (staged.length > 0) {
      atBottomRef.current = true;
      attachments.setItems([]);
      void sendWithFiles(typed, quotes, staged, now && busy);
      return;
    }
    sendText(withQuotes(quotes, typed), now && busy, {
      ...(revising ? { revises: revising } : {}),
      ...(replying ? { replyTo: replying } : {}),
    });
  });

  // Stable, for the memoised rows.
  const retry = useStableEvent((key: string) => {
    const entry = pending.find((p) => p.key === key);
    if (!entry) return;
    setPending((list) => list.map((p) => (p.key === key ? { ...p, failed: false } : p)));
    void deliver(entry);
  });
  const interruptNow = useStableEvent((id: string) => void interrupt(id, true));
  const cancelEditing = useCallback(() => {
    setEditing(null);
    setReplying(null);
    setDraft('');
  }, [setDraft]);
  const askForChanges = useStableEvent((ref: ResultRef) => {
    setRevising(ref);
    inputRef.current?.focus();
  });
  const retryLast = useStableEvent(retryFailed);
  const retryLater = useStableEvent(retryAt);
  const onAnswer = useStableEvent(
    async (requestId: string, allow: boolean, always?: boolean, note?: string, choice?: number) => {
      try {
        await answerApproval(agent.id, requestId, allow, always, note, choice);
        return true;
      } catch (error) {
        showToast(formatCommandError(asCommandError(error)), 'error');
        // A draft card keeps the person's words and says so.
        return false;
      }
    }
  );

  const onStop = useStableEvent(async () => {
    try {
      await stopAgent(agent.id);
    } catch (error) {
      showToast(formatCommandError(asCommandError(error)), 'error');
    }
  });
  const stopNow = useStableEvent(() => void onStop());
  const clearRevising = useCallback(() => setRevising(null), []);
  // A result card's own Ask for changes field sends here, revising that result.
  const sendChanges = useStableEvent((ref: ResultRef, text: string) =>
    sendText(text, false, { revises: ref })
  );
  const resultChat = useMemo(
    () => ({ versionsOf: (id: string) => versionsByResult.get(id), sendChanges }),
    [versionsByResult, sendChanges]
  );

  // A narrow window's header (compact): the agent switcher's button is the
  // quiet name row too — key, name, hint dot — never the description, and no
  // conversation button beside it (spec-header-dropdown.md). The role is the
  // name's tooltip.
  const role = agent.role ? roleWithoutPath(agent.role) : '';
  const compactDot = hintDot(agent);
  const title = (
    <>
      <AgentKey
        id={agent.id}
        name={agent.name}
        color={agent.color}
        state={agentKeyState(agent)}
        size="sm"
      />
      <h2 className="agent-chat__name" title={role || undefined}>
        {agent.name}
      </h2>
      {compactDot && (
        <span className="agent-chat__hint-dot" data-dot={compactDot} aria-hidden="true" />
      )}
    </>
  );

  // The history, memoised: typing, or a status line changing, re-renders none
  // of it, and a growing reply re-renders only its own bubble.
  const rowsPaused = agent.status.state === 'idle';
  const checkIns = agent.checkIns;
  // Mid-import the bar above the composer says what's happening: the
  // working line keeps its dots and doesn't repeat it.
  const importTalking = agent.isMain && isImportInterviewActivity(agent.status.activity);
  // Our one-time note (`ChiefAnnouncement`): the Chief's chat, once the user
  // has typed there, never with the import question open or a turn running.
  const announcementPending = useAnnouncementPending(ANNOUNCEMENT.id);
  const announcing = announcementShows({
    isMain: agent.isMain,
    engineReady,
    pending: announcementPending,
    busy,
    importTalking,
    importChoice,
    messages: shown,
  });
  const activity = importTalking ? null : plainActivity(agent.status.activity);
  const work = agent.status.work;
  const history = useMemo(
    () =>
      items.slice(startIndex).map((item, at) => {
        const index = startIndex + at;
        if (item.type === 'day')
          return <DayDivider key={`day-${item.ts}`} ts={item.ts} arrived={arrivedAt(index)} />;
        const arrived = arrivedAt(index);
        if (item.type === 'room') {
          return (
            <RoomFoldLine
              key={item.messages[0].id}
              roomId={item.roomId}
              messages={item.messages}
              arrived={arrived}
              onOpenRoom={onOpenAgent}
            />
          );
        }
        if (item.type === 'peer-group') {
          return (
            <PeerGroup
              key={item.messages[0].id}
              peer={item.peer}
              messages={item.messages}
              onOpenPeer={onOpenAgent}
              arrived={arrived}
              reveal={Boolean(jumpTo && item.messages.some((p) => p.id === jumpTo))}
              live={livePeerLines.has(item.messages[0].id)}
              driving={item.messages[0].id === drivingId}
            />
          );
        }
        const m = item.message;
        switch (m.kind) {
          case 'user':
            return (
              <UserBubble
                key={aliases.get(m.id) ?? m.id}
                message={m}
                agent={rowAgent}
                arrived={arrived}
                failed={failed.has(m.id)}
                sending={sending.get(m.id)}
                tidying={m.id === HELD_ID}
                onRetry={retry}
                queued={m.id === queuedId && !localIds.has(m.id) && m.id !== HELD_ID}
                handed={m.id === queuedId && isHanded(m, turn)}
                heard={isHeard(m, turn)}
                onInterrupt={interruptNow}
                driven={driven}
                colorwayOf={colorwayOf}
                onRemember={setRemembering}
                goBack={localIds.has(m.id) ? undefined : goBack}
                onGoBack={onGoBack}
              />
            );
          case 'agent':
            if (m.result) {
              return (
                <ResultCardView
                  key={m.id}
                  message={m}
                  card={m.result}
                  agent={rowAgent}
                  newest={newestResult.has(m.id)}
                  onAskForChanges={askForChanges}
                  onPreview={projectsCtx?.openProject}
                  arrived={arrived}
                  work={m.work}
                />
              );
            }
            if (m.decide?.length) {
              return (
                <div key={m.id} className="agent-decide-message">
                  {/* A copy with no words of its own: just the cards. */}
                  {!wordsSayNothing(m.text) && (
                    <AgentBubble
                      message={m}
                      arrived={arrived}
                      agent={rowAgent}
                      onRemember={setRemembering}
                    />
                  )}
                  <DecideCards message={m} />
                </div>
              );
            }
            // An old blank or "[nothing new]" line: never an empty bubble.
            if (isEmptyAgentLine(m)) return null;
            return (
              <AgentBubble
                key={m.id}
                message={m}
                arrived={arrived}
                agent={rowAgent}
                onRemember={setRemembering}
                scripted={chiefScripts && !m.work && (m.id === firstShownId || isGuideLine(m))}
              />
            );
          case 'approval':
            if (stacked?.some((c) => c.id === m.id)) {
              return m.id === stacked[stacked.length - 1].id ? (
                <WaitingLine key={m.id} cards={stacked} arrived={arrived} inPanel={needsInPanel} />
              ) : null;
            }
            return (
              <ApprovalCard
                key={m.id}
                message={m}
                agentName={rowAgent.name}
                // Only a card still waiting says it paused the turn.
                paused={rowsPaused && m.approval?.status === 'pending'}
                onAnswer={onAnswer}
                arrived={arrived}
                series={similar.get(m.id)}
              />
            );
          case 'error':
            return (
              <ErrorLine
                key={m.id}
                message={m}
                arrived={arrived}
                agent={rowAgent}
                engine={agent.engine}
                onSignIn={onSignIn}
                onInstall={onInstallEngine ?? onSetUpEngine}
                onRetry={m.id === retryId ? retryLast : undefined}
                onRetryAt={retryLater}
                retryScheduled={Boolean(
                  m.failure?.resetsAt && retryScheduledAt(checkIns, m.failure.resetsAt)
                )}
              />
            );
          case 'check_in':
            return <CheckInLine key={m.id} message={m} arrived={arrived} />;
          case 'from_agent':
          case 'sent_to_agent':
            // Only an import conversation's lines stand alone (`buildChatItems`).
            return <ConnectorBubble key={m.id} message={m} arrived={arrived} />;
          case 'note':
            return (
              <NoteLine
                key={m.id}
                message={m}
                arrived={arrived}
                agent={rowAgent}
                onOpenPeer={m.peer && existing.has(m.peer.id) ? onOpenAgent : undefined}
              />
            );
          case 'changes':
            return (
              <ChangeCard
                key={m.id}
                message={m}
                arrived={arrived}
                agent={m.id === liveCopyCard ? copyAgent : undefined}
                live={m.id === liveCopyCard}
                owner={rowAgent}
                newestResult={newestResult.has(m.id)}
                onAskForChanges={askForChanges}
              />
            );
          case 'session':
            return <SessionCard key={m.id} message={m} agent={rowAgent} arrived={arrived} />;
          default:
            return null;
        }
      }),
    [
      items,
      startIndex,
      chiefScripts,
      firstShownId,
      agent.engine,
      projectsCtx?.openProject,
      arrivedAt,
      existing,
      onOpenAgent,
      livePeerLines,
      similar,
      stacked,
      needsInPanel,
      jumpTo,
      drivingId,
      aliases,
      rowAgent,
      failed,
      sending,
      retry,
      queuedId,
      turn,
      interruptNow,
      driven,
      colorwayOf,
      rowsPaused,
      onAnswer,
      onSignIn,
      onInstallEngine,
      onSetUpEngine,
      retryId,
      retryLast,
      retryLater,
      checkIns,
      liveCopyCard,
      copyAgent,
      newestResult,
      askForChanges,
      goBack,
      onGoBack,
      localIds,
    ]
  );
  // A routine's runs that each gave the same short answer read as one line.
  const quietRuns = useMemo(() => quietRunGroups(items), [items]);
  const folded = useMemo(
    () =>
      foldQuietRuns(
        foldRows(history, items.slice(startIndex), rewound, chatItemIds, openFolds, toggleFold),
        quietRuns,
        startIndex,
        openFolds,
        toggleFold
      ),
    [history, items, startIndex, rewound, openFolds, toggleFold, quietRuns]
  );
  // The working line goes in after: what it's doing changes every step, and
  // must not rebuild the history around it.
  // "Setting up your team", at its place in the history (never pinned under
  // the newest line), then the working line.
  const setupRow = guardRow(
    (setupHere && setupAt >= startIndex && (
      <TeamSetupCard
        key="team-setup"
        view={setupHere}
        chief={agent.name}
        onOpenAgent={onOpenAgent}
      />
    )) ||
      null
  );
  // One line that fails to draw is one muted line, not a blank window.
  const guarded = useGuardedRows(folded);
  const withSetup = withIndicatorAt(setupAt - startIndex, guarded, setupRow);
  const workingAt = Math.max(0, queuedFrom - startIndex);
  const rows = withIndicatorAt(
    setupRow && setupAt - startIndex <= workingAt ? workingAt + 1 : workingAt,
    withSetup,
    // The working line draws what the engine reports mid-turn: in a boundary
    // like any history row, so an odd step can't take the chat down.
    indicator.mounted &&
      guardRow(
        <WorkingIndicator
          key="working"
          activity={activity}
          work={work}
          agent={rowAgent}
          bare={importTalking}
          needsOk={needsOk}
          place={
            inRoom ? (
              <RoomWorkingPlace roomId={inRoom} onOpenRoom={onOpenAgent} />
            ) : elsewhere ? (
              <span className="agent-conversations__elsewhere">in another conversation</span>
            ) : undefined
          }
          entering={indicator.entering}
          leaving={indicator.leaving}
          onExited={indicator.onExited}
        />
      )
  );

  return (
    <AccentScopeProvider scope={accentScope}>
      <ReplyContext.Provider value={replyApi}>
        <AgentGalleryProvider messages={shown} agentOf={galleryAgentOf}>
          <ResultChatProvider value={resultChat}>
            <BlockReplyContext.Provider value={blockReply}>
              <div className="agent-chat-dock" ref={dockRef}>
                <ActivityProvider value={activityPanel.api}>
                  <section
                    ref={sectionRef}
                    className="agent-chat"
                    data-color={agent.color}
                    data-colorway={agentColorway(agent)}
                    data-dropping={dropping || undefined}
                    aria-label={`Conversation with ${agent.name}`}
                    {...accentScope}
                    style={{ ...accentScope.style, ...bubbleVars }}
                    {...dropHandlers}
                  >
                    <ChatAnnouncer chatId={agent.id} messages={messages} agentName={agent.name} />
                    <header className="agent-chat__header" data-window-drag>
                      {compact && (
                        <CompactModeToggle
                          mode="agents"
                          onProjects={compact.onGoProjects}
                          className="agent-chat__mode"
                        />
                      )}
                      {compact ? (
                        <LiveAgentSwitcher
                          currentId={agent.id}
                          title={title}
                          label={`${agent.name}. Switch agent`}
                          onOpenAgent={onOpenAgent}
                          onGoHome={compact.onGoHome}
                        />
                      ) : (
                        <div className="agent-chat__title">{quietTitle}</div>
                      )}
                      <div className="agent-chat__actions">
                        {/* Compact: the title is the agent menu, so it sits with the actions. */}
                        {/* Narrow: no conversation button; ⋯ → Conversations opens its list here. */}
                        {compact && (
                          <span className="agent-chat__conversations-anchor">
                            {conversationSwitcher}
                          </span>
                        )}
                        <ConversationPagePin agent={agent} conversation={viewing} />
                        {/* Nothing to schedule or pick a model for until Claude Code is here. */}
                        {engineReady && (
                          <span className="agent-chat__anchors" aria-hidden="true">
                            <AgentUsageRing
                              agent={agent}
                              open={usageOpen}
                              onOpenChange={setUsageOpen}
                            />
                            <AgentSchedulePopover
                              agent={agent}
                              open={scheduleOpen}
                              onOpenChange={openSchedule}
                              startWhen={scheduleWhen}
                              startEditing={scheduleRoutine}
                            />
                          </span>
                        )}
                        <AgentMenu
                          agent={agent}
                          engineReady={engineReady}
                          onTasks={() => setTasksOpen(true)}
                          onUsage={() => setUsageOpen(true)}
                          onRoutines={() => setScheduleOpen(true)}
                          onConversations={viewing ? () => setConversationsOpen(true) : undefined}
                          onModel={() => actions.onEdit(agent)}
                          onApps={openReach ? () => openReach(agent.id) : undefined}
                          teamIndependence={teamIndependence}
                          actions={actions}
                          onPause={(a, paused) => void setAgentPaused(a.id, paused)}
                          onFiles={() => setFilesOpen(true)}
                        />
                        <AgentFilesModal
                          agent={agent}
                          isOpen={filesOpen}
                          onClose={() => setFilesOpen(false)}
                        />
                        <RememberModal
                          key={remembering?.id ?? 'none'}
                          agent={agent}
                          message={remembering}
                          onClose={() => setRemembering(null)}
                        />
                      </div>
                    </header>

                    {/* This conversation's living page, kept current by the agent. */}
                    <ConversationPage agent={agent} conversation={viewing} />

                    {/* Focusable, so the history scrolls with the keyboard (arrows, Page Up). */}
                    <div
                      className="agent-chat__scroll"
                      ref={scrollRef}
                      onScroll={onScroll}
                      onKeyDown={typeIntoComposer}
                      tabIndex={0}
                      role="region"
                      aria-label="Messages"
                    >
                      <ImportGuideProvider value={guideLive}>
                        <div
                          className="agent-chat__messages"
                          ref={messagesRef}
                          data-fade={fadeIn || undefined}
                          data-greeting={(greetingOnly && engineReady) || undefined}
                        >
                          {/* Asked once, for an install that never answered it. On a
              first run it comes after the greeting and its starters (below),
              so the Chief speaks first. */}
                          {agent.isMain && engineReady && !greetingOnly && <ImportGuideAsk />}
                          {/* Its lines aren't in yet: quiet rows where they'll be, never
              the welcome (that is only for a chat known to be empty). */}
                          {body === 'loading' ? (
                            <ChatLoading />
                          ) : body === 'unreadable' ? (
                            <div className="agent-chat__empty" role="status">
                              <p className="agent-chat__empty-hint">
                                Couldn’t read this conversation from this Mac.
                              </p>
                              <TextButton
                                tabIndex={0}
                                onClick={() => chatKey && void loadMessages(chatKey)}
                              >
                                Try again
                              </TextButton>
                            </div>
                          ) : items.length === 0 ? (
                            <div className="agent-chat__empty">
                              <AgentKey
                                id={agent.id}
                                name={agent.name}
                                color={agent.color}
                                size="lg"
                              />
                              <p className="agent-chat__empty-name">{agent.name}</p>
                              {agent.isMain ? (
                                <>
                                  <p className="agent-chat__empty-role">
                                    Tell me what you’re working on and I’ll put a team together. I
                                    create agents, hand them the work, and bring you what comes
                                    back.
                                  </p>
                                  {engineReady && chiefStarters}
                                </>
                              ) : (
                                <>
                                  {agent.role && (
                                    <p className="agent-chat__empty-role">{agent.role}</p>
                                  )}
                                  <p className="agent-chat__empty-hint">
                                    It remembers what you tell it. Anything risky comes to you
                                    first, for you to Allow or Deny.
                                  </p>
                                  <TextButton tabIndex={0} onClick={() => actions.onEdit(agent)}>
                                    View instructions
                                  </TextButton>
                                  {engineReady && templateStarters}
                                  {engineReady && !template && (
                                    <div className="agent-chat__starters">
                                      {AGENT_STARTERS.map((text) => (
                                        <Button
                                          key={text}
                                          tabIndex={0}
                                          variant="secondary"
                                          onClick={() => sendStarter(text)}
                                        >
                                          {text}
                                        </Button>
                                      ))}
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          ) : (
                            // What it said on the way, for the steps under the rows.
                            <TurnChatterContext.Provider value={chatterLines}>
                              {rows}
                            </TurnChatterContext.Provider>
                          )}
                          {/* The Chief spoke first (its stored greeting); the ways in sit
              under it until the user says something. */}
                          {/* The Chief asks where their agents are first; its starters
              are the other way in, under it. */}
                          {greetingOnly && engineReady && <ImportGuideAsk />}
                          {/* The first question is only about bringing agents over;
              the starters come once it's answered ("I'm starting fresh"
              asks what to do and puts them under that). */}
                          {((greetingOnly && importChoice !== 'undecided') || freshAsked) &&
                            engineReady &&
                            chiefStarters}
                          {/* Mogbot for Chrome: missing or not connected, and only once the
              newest turn reached for the user's Chrome; never after a plain reply. */}
                          {engineReady && !busy && reachedForChrome(shown) && <ChromeNotice />}
                          {/* Our one-time note after an update; ahead of the phone offer, which
              then waits for the next launch. */}
                          {announcing && <ChiefAnnouncement chiefId={agent.id} />}
                          {/* The phone, offered once the first thing asked for is back. */}
                          {agent.isMain &&
                            engineReady &&
                            onSetUpPhone &&
                            !busy &&
                            !announcementPending &&
                            !announcementAnsweredThisLaunch() &&
                            importChoice !== 'undecided' &&
                            importChoice !== 'bringing' &&
                            reachedFirstResult(shown) && <ChiefPhoneOffer onSetUp={onSetUpPhone} />}
                          {/* A ready-made agent the Chief just made: only "Created by" so
              far, so its own starters sit under it until the user speaks. */}
                          {templateFirstOpen && engineReady && !firstOpen && templateStarters}
                          {/* A new agent's welcome, then three things it can do now. */}
                          {firstOpen && engineReady && (
                            <AgentStarters starters={agent.starters ?? []} onSend={sendStarter} />
                          )}
                          {items.length > 0 && (
                            <FreshHint
                              agent={agent}
                              onStartFresh={() => actions.onStartFresh(agent)}
                            />
                          )}
                          {items.length === 0 && indicator.mounted && (
                            <WorkingIndicator
                              activity={activity}
                              work={agent.status.work}
                              agent={rowAgent}
                              bare={importTalking}
                              entering={indicator.entering}
                              leaving={indicator.leaving}
                              onExited={indicator.onExited}
                            />
                          )}
                        </div>
                      </ImportGuideProvider>
                    </div>

                    <div className="agent-chat__footer">
                      {jump.mounted && (
                        <IconButton
                          tabIndex={0}
                          className="agent-chat__jump"
                          data-leaving={jump.leaving || undefined}
                          onAnimationEnd={jump.leaving ? jump.onExited : undefined}
                          icon={<ArrowDownIcon size={14} />}
                          onClick={scrollToBottom}
                          aria-label="Jump to latest"
                          title="Jump to latest"
                        />
                      )}

                      {/* This conversation's state, in one stack in a fixed order: you're
              driving it, an import, what its engine can't do, a key in the
              draft, dictation blocked. Two at most; the rest fold. A bar that
              fails to draw leaves the composer and the history working. */}
                      <AreaBoundary where="agent-bars" resetKey={agent.id}>
                        <ConversationBars
                          bars={[
                            // The phone is driving a tab in this Mac's Chrome: said in every conversation.
                            { id: 'phoneSignin', node: <PhoneSigninBar /> },
                            {
                              id: 'needsYou',
                              // The panel beside the chat lists them: no bar as well.
                              node: engineReady && !needsInPanel && (
                                <NeedsYouBar agentId={agent.id} here={waitingHereCards.length} />
                              ),
                            },
                            { id: 'import', node: agent.isMain && <ImportTalkBar /> },
                            {
                              // What the import left to do opens its checklist: those
                              // logins are on the card, not in Needs you.
                              id: 'setup',
                              node: setupHere && !setupHere.complete && (
                                <ConversationBar
                                  state="waiting"
                                  data-testid="team-setup-bar"
                                  title={SETUP_BAR_TITLE}
                                  detail={progressLine(setupHere)}
                                  actions={
                                    <Button
                                      size="compact"
                                      variant="secondary"
                                      onClick={showTeamSetup}
                                    >
                                      Continue
                                    </Button>
                                  }
                                />
                              ),
                            },
                            {
                              id: 'engine',
                              node: engineReady && cantAsk && (
                                <ConversationBar
                                  data-testid="agent-cant-ask"
                                  title={`${ENGINE_LABEL[agent.engine]} can’t stop to ask you here`}
                                  detail={`Anything that needs your OK is refused instead. Updating ${ENGINE_LABEL[agent.engine]} fixes this.`}
                                />
                              ),
                            },
                            {
                              id: 'secret',
                              node: engineReady && (
                                <LiveSecretHint agentId={agent.id} agentName={agent.name} />
                              ),
                            },
                            {
                              // Its open lines from the old task list, once (`old_todos`).
                              id: 'oldTodos',
                              node: engineReady && !busy && (
                                <OldTodosCard key={agent.id} agentId={agent.id} />
                              ),
                            },
                            {
                              id: 'dictation',
                              node: blocked && (
                                <ConversationBar
                                  role="alert"
                                  state="waiting"
                                  title={
                                    dictation.preparing === null
                                      ? blocked.message
                                      : `${blocked.message} ${Math.round(dictation.preparing * 100)}%`
                                  }
                                  actions={
                                    <>
                                      <TextButton onClick={dictation.dismissBlocked}>
                                        Dismiss
                                      </TextButton>
                                      {blocked.settings && (
                                        <Button
                                          size="compact"
                                          variant="secondary"
                                          onClick={() => {
                                            const url = blocked.settings;
                                            if (url) void openPrivacySettings(url);
                                          }}
                                        >
                                          Open System Settings
                                        </Button>
                                      )}
                                    </>
                                  }
                                />
                              ),
                            },
                          ]}
                        />
                      </AreaBoundary>

                      {engineReady ? (
                        <AgentComposer
                          agentId={agent.id}
                          agentName={agent.name}
                          inputRef={inputRef}
                          micRef={micRef}
                          dictation={composerDictation}
                          mentionSet={mentionSet}
                          staged={staged}
                          onRemoveStaged={attachments.remove}
                          onPaste={attachments.onPaste}
                          quotes={quotes}
                          onRemoveQuote={removeQuote}
                          revising={revising}
                          onClearRevising={clearRevising}
                          replying={replying}
                          onCancelReplying={() => setReplying(null)}
                          editing={editing?.text ?? null}
                          onCancelEditing={cancelEditing}
                          editingCode={editCode}
                          busy={busy}
                          working={working}
                          onEscape={onEscape}
                          onStop={stopNow}
                          onSend={send}
                          onPickFiles={pickFiles}
                          unfilled={unfilled}
                          lastSent={lastSent}
                        />
                      ) : (
                        <div className="agent-composer agent-composer--blocked" role="status">
                          <InfoIcon size={14} className="agent-composer__blocked-icon" />
                          <span className="agent-composer__blocked-text">
                            {engineInstalled
                              ? `${agent.name} runs on ${ENGINE_LABEL[agent.engine]}, which is signed out on ${THIS_COMPUTER}.`
                              : `${agent.name} runs on ${ENGINE_LABEL[agent.engine]}, which isn’t installed on ${THIS_COMPUTER} yet.`}
                          </span>
                          <Button tabIndex={0} variant="primary" onClick={onSetUpEngine}>
                            {engineInstalled ? 'Sign in' : `Set up ${ENGINE_LABEL[agent.engine]}`}
                          </Button>
                        </div>
                      )}
                    </div>

                    {quoting.anchor && (
                      <Button
                        size="compact"
                        className="agent-chat__quote"
                        style={{ top: quoting.anchor.top, left: quoting.anchor.left }}
                        // Keep the selection: a mousedown here would otherwise clear it.
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => quoting.quote()}
                      >
                        Quote <kbd className="agent-chat__kbd">⌘L</kbd>
                      </Button>
                    )}

                    <GoBackPicker
                      open={picking}
                      messages={ownRecent}
                      state={goBack}
                      onPick={pickGoBack}
                      onClose={() => setPicking(false)}
                    />
                    <GoBackConfirm
                      ask={goBackAsk}
                      agentName={agent.name}
                      project={
                        agent.project ? agent.project.split('/').filter(Boolean).pop() : null
                      }
                      page={livingPage?.title}
                      code={rewindCode}
                      busy={goingBack}
                      onCancel={() => setGoBackAsk(null)}
                      onConfirm={() => void confirmGoBack()}
                    />

                    <div className="agent-chat__drop" aria-hidden={!dropping}>
                      <div className="agent-chat__drop-label">
                        <span className="agent-chat__drop-icon">
                          <PaperclipIcon size={18} />
                        </span>
                        Drop files for {agent.name}
                      </div>
                    </div>
                  </section>
                  <TurnChatterContext.Provider value={chatterLines}>
                    <ActivityDock
                      target={activityPanel.target}
                      messages={owned}
                      chat={agent}
                      onStop={stopNow}
                      needsOk={needsOk}
                      onOpenMessage={onOpenMessage}
                      onOpenAgent={onOpenAgent}
                      onClose={activityPanel.close}
                    />
                  </TurnChatterContext.Provider>
                </ActivityProvider>
                {tasksOpen && (
                  <AgentTasksPanel
                    agentId={agent.id}
                    counts={agent.tasks}
                    onClose={() => setTasksOpen(false)}
                  />
                )}
              </div>
            </BlockReplyContext.Provider>
          </ResultChatProvider>
        </AgentGalleryProvider>
      </ReplyContext.Provider>
    </AccentScopeProvider>
  );
});

/** A one-time check-in already waits for that reset: the retry is scheduled. */
function retryScheduledAt(checkIns: Agent['checkIns'], at: number): boolean {
  return (checkIns ?? []).some((c) => !c.repeat && !c.paused && Math.abs(c.nextAt - at) < 120_000);
}

/** The rows, with `extra` (if any) slotted in before row `at`. */
function withIndicatorAt(at: number, rows: ReactNode[], extra: ReactNode): ReactNode[] {
  if (!extra) return rows;
  return [...rows.slice(0, at), extra, ...rows.slice(at)];
}

function guideItems(m: AgentMessage) {
  return (m.blocks as { items?: Array<{ kind?: string; step?: string }> } | undefined)?.items;
}

/** The Chief's "what do you want me to do?" after "I'm starting fresh" (`agents::guide::fresh`). */
function isFreshAsk(m: AgentMessage): boolean {
  return !!guideItems(m)?.some((b) => b.kind === 'guide' && b.step === 'fresh');
}

/** One of the Chief's scripted first-run lines (`agents::guide`). */
function isGuideLine(m: AgentMessage): boolean {
  return !!guideItems(m)?.some((b) => b.kind === 'guide');
}
