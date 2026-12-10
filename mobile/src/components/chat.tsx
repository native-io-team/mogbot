/**
 * The rows of a conversation. Yours are neutral bubbles on the right; the
 * agent's replies are bubbles on the left, a quieter fill (as on the desktop);
 * everything else is a Line or a Card (`surfaces.tsx`): one quiet centred
 * sentence for what happened, one card anatomy for what wants a decision or
 * holds a result.
 */

import {
  CONTINUE_TEXT,
  failureFix,
  failureFixAtMac,
  failureFixLabel,
  revisingLabel,
  splitQuotes,
  viaLabel,
  checkInHead,
  draftOf,
  attachmentsOutsideBlocks,
  readBlocks,
  STEP_IN_RETIRED_LINE,
  type Agent,
  type AgentMessage,
  type ResultRef,
} from '@shipstudio/companion-protocol';
import { memo, useEffect, useState, type ReactNode } from 'react';
import {
  type LayoutChangeEvent,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { arriving } from './Arrive';
import { useRouter } from 'expo-router';
import { engineName, failureLine, folderName, formatClock, isHanded, isHeard } from '../lib/agents';
import { drivenWait } from '../lib/bars';
import { haptic } from '../lib/haptics';
import {
  canCall,
  describeError,
  discardPending,
  editPending,
  interruptNow,
  resend,
  revokePermission,
  send,
} from '../lib/session';
import type { PendingSend } from '../lib/sync';
import {
  keySize,
  composer,
  fonts,
  iconSize,
  lineHeight,
  READ_LINE,
  space,
  type,
  PRESSED,
  radius,
} from '../lib/theme';
import { makeStyles, useColors } from '../lib/appearance';
import { Attachments, BubbleImage } from './attachments';
import { inlineImages, type Segment } from '../lib/inlineImages';
import { LocalLinks } from './localLinks';
import { useReveal } from '../lib/reveal';
import { BubbleSize, Markdown } from './Markdown';
import { CheckedReply } from './replyPaths';
import { useUserBubble } from '../lib/userBubble';
import { REPLY, doneCheckWord, type DoneCheck } from '@shipstudio/companion-protocol';
import { replyRefFor } from '../lib/reply';
import { ReplyPill, SwipeReply, useReplyActions } from './Reply';
import { Blocks } from './blocks/Blocks';
import { Card, FINISHED_FLAT, Line, TextAction } from './surfaces';
import { Button, Icon, T } from './ui';
import { AgentKey } from './AgentKey';
import { RepliedRow } from './agentTraffic';
import { TypingDots } from './TypingDots';
import {
  ApprovalCard,
  DecideCards,
  PhoneReviewCard,
  PlaybackCard,
  ReviewOnMacCard,
} from './ApprovalCard';
import { PromptCard } from './PromptCard';
import { DeadlineCard } from './DeadlineCard';
import { SecretCard } from './SecretCard';
import { DraftCard } from './DraftCard';
import { LoginCard } from './LoginCard';
import { servesLogins } from '../lib/logins';
import { useTaskName } from './session';
import { LiveStep, WorkLine } from './work';
import { liveCallShown } from '../lib/work';
import { useClock } from '../lib/useClock';
import { CopyCard } from './copy';
import { ResultCardView, useCanRevise } from './result';
import { setComposer } from '../lib/drafts';
import { getApp, useApp, useServed } from '../lib/store';
import { useComputer } from '../lib/computer';
import { pairedKind } from '../lib/computer';

/**
 * "Sending…" only once a send is slow. On a quick link the Mac answers
 * before it could be read, and a line that shows for a beat and goes moved
 * the bubble down a line and the rest of the list with it.
 */
export const SENDING_AFTER_MS = 900;

/**
 * Around a row of yours, pending or confirmed: the send rises in once, as it
 * goes. The confirmed copy keeps the row (same key) and this wrapper, so the
 * Mac answering mid-rise neither restarts nor cuts it.
 */
export function SendRise({ rise, children }: { rise: boolean; children: ReactNode }) {
  return <Animated.View entering={rise ? arriving() : undefined}>{children}</Animated.View>;
}

const MessageRowBody = memo(function MessageRowBody({
  message,
  agent,
  queued,
  liveCopy,
  newestResult = true,
  latestFailure = false,
  reply = false,
  onAskForChanges,
  onError,
  onLongPress,
  doneCheck,
}: {
  message: AgentMessage;
  agent: Agent;
  queued: boolean;
  /** The last reply to an ask: what done means for it (`doneCheckReplies`). */
  doneCheck?: DoneCheck;
  /** An answer to another agent: folded as "Replied to …", never a row to you. */
  reply?: boolean;
  /** The newest change card of the agent's open copy: it offers Keep / Discard. */
  liveCopy?: boolean;
  /** This message carries the newest version of its result card. */
  newestResult?: boolean;
  /** The failure that ended the agent's last turn, nothing since. */
  latestFailure?: boolean;
  /**
   * Where "Ask for changes" goes. By default the request is staged in the
   * agent's own composer, which is this chat; a room passes its own (the
   * member's chat opens with it staged, since a room message can't revise).
   */
  onAskForChanges?: (agentId: string, ref: ResultRef) => void;
  onError: (text: string) => void;
  /** Copy, Quote, Select text: words only, so only user and agent messages. */
  onLongPress?: (message: AgentMessage) => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const look = useUserBubble(agent);
  // Only a screen wider than the cap (a tablet) needs one; a phone's bubble is bound by its column.
  const wide = useWindowDimensions().width > composer.replyMax + 2 * space.lg;
  const hold = onLongPress && message.text.trim() ? () => onLongPress(message) : undefined;
  const canRevise = useCanRevise();
  const askForChanges = canRevise
    ? (ref: ResultRef) =>
        onAskForChanges
          ? onAskForChanges(message.agentId, ref)
          : setComposer(message.agentId, { revising: ref })
    : undefined;
  if (message.result && (message.kind === 'agent' || message.kind === 'changes')) {
    const copy = liveCopy ? message.changes?.copy : undefined;
    return (
      <View style={styles.agentRow}>
        <ResultCardView
          message={message}
          card={message.result}
          agent={agent}
          newest={newestResult || !!copy}
          onAskForChanges={newestResult ? askForChanges : undefined}
          copy={
            copy && message.changes
              ? {
                  agent,
                  copy,
                  project: message.changes.project,
                  leftOut: message.changes.leftOut,
                  warning: message.changes.warning,
                  stats: <ChangeStats message={message} />,
                  onError,
                }
              : undefined
          }
          onError={onError}
        >
          {message.changes && !copy && newestResult && <SystemLine message={message} />}
        </ResultCardView>
        {message.work && <WorkLine message={message} work={message.work} onError={onError} />}
      </View>
    );
  }
  switch (message.kind) {
    case 'user': {
      // Pictures put among the words sit there; the rest stay above (issue 111).
      const placed = inlineImages(message.text, message.attachments ?? []);
      return (
        <View style={styles.userRow}>
          {!!placed.rest.length && (
            <Attachments
              // A room's own line has no agent: its files are in every
              // member's home, so the member drawing it serves them.
              agentId={message.agentId || agent.id}
              attachments={placed.rest}
              align="right"
              onError={onError}
            />
          )}
          {!!message.text && (
            <Pressable
              onLongPress={hold}
              delayLongPress={300}
              accessibilityRole="text"
              accessibilityHint={hold ? 'Hold for Copy, Quote and Select text' : undefined}
              style={({ pressed }) => [
                styles.userBubble,
                { backgroundColor: look.fill },
                pressed && styles.held,
              ]}
            >
              {message.revises && (
                <View
                  style={[
                    styles.bubbleQuote,
                    { marginBottom: space.xs, borderLeftColor: look.ink },
                  ]}
                >
                  <T variant="small" color={look.ink} numberOfLines={2}>
                    {revisingLabel(message.revises)}
                  </T>
                </View>
              )}
              <Bubble
                text={message.text}
                ink={look.ink}
                pictures={
                  placed.segments
                    ? {
                        segments: placed.segments,
                        draw: (n) => (
                          <BubbleImage
                            agentId={message.agentId || agent.id}
                            file={placed.image(n)}
                          />
                        ),
                      }
                    : undefined
                }
              />
            </Pressable>
          )}
          {!!viaLabel(message.via) && (
            <T variant="caption" color={colors.textSecondary} style={styles.meta}>
              {viaLabel(message.via)}
            </T>
          )}
          {queued && (
            // One quiet word: it's next. Send now sits beside it, not in a
            // sentence of its own (the bubble, one working line, nothing else).
            <View style={styles.queuedLine}>
              <T variant="caption" color={colors.textSecondary}>
                {agent.takeover
                  ? `Waiting · ${drivenWait(agent.name)}`
                  : isHanded(message, agent)
                    ? 'Next'
                    : 'Next · after this one'}
              </T>
              {!agent.takeover && !isHanded(message, agent) && (
                <TextAction
                  label="Send now"
                  onPress={() => {
                    haptic.light();
                    interruptNow(agent.id).catch((e: unknown) => onError(describeError(e)));
                  }}
                />
              )}
            </View>
          )}
          {!queued && isHeard(message, agent) && (
            <T variant="caption" color={colors.textSecondary} style={styles.meta}>
              Read
            </T>
          )}
        </View>
      );
    }
    case 'agent': {
      // Blocks (`show`): drawn from data; the text is their plain version.
      const set = readBlocks(message);
      const files = attachmentsOutsideBlocks(message.attachments, set);
      // A card copied from another agent's chat has no words of its own.
      const bare = !!message.decide?.length && !message.text.trim();
      return (
        <Pressable
          onLongPress={hold}
          delayLongPress={300}
          // One element to VoiceOver only while it's just words: grouped, the
          // buttons in its links, choices, files and timeline were out of reach.
          accessible={
            !set &&
            !message.localLinks?.length &&
            !message.decide?.length &&
            !message.attachments?.length &&
            !message.work
          }
          accessibilityRole="text"
          accessibilityHint={hold ? 'Hold for Copy, Quote and Select text' : undefined}
          style={({ pressed }) => [styles.agentRow, pressed && styles.heldProse]}
        >
          {set ? (
            <Blocks message={message} set={set} />
          ) : bare ? null : (
            // A bubble, as yours is, on the other side: a quieter fill and the
            // small corner toward the agent.
            // Paths in it are checked on the Mac: images drawn under it,
            // missing ones struck through, ones it may not open plain text.
            <CheckedReply agentId={message.agentId} text={message.text} onError={onError}>
              <View style={[styles.agentBubble, wide && { maxWidth: composer.replyMax }]}>
                <BubbleSize.Provider value>
                  <Prose id={message.id} text={message.text} />
                </BubbleSize.Provider>
              </View>
            </CheckedReply>
          )}
          {!!message.localLinks?.length && (
            <LocalLinks
              agentId={message.agentId}
              messageId={message.id}
              links={message.localLinks}
              onError={onError}
            />
          )}
          {!!message.decide?.length && <DecideCards message={message} onError={onError} />}
          {!!files.length && (
            <Attachments agentId={message.agentId} attachments={files} onError={onError} />
          )}
          {message.work && <WorkLine message={message} work={message.work} onError={onError} />}
          {/* A stopped turn ends in a Line, as every turn that didn't finish does. */}
          {message.stopped && <Line text="Stopped" />}
          {doneCheck && <DoneCheckRow check={doneCheck} />}
        </Pressable>
      );
    }
    case 'approval':
      // A login card, from a Mac that serves its methods. (One that doesn't
      // never sends `login`; if it did, the plain card's Allow starts its
      // first way in on the Mac.)
      if (message.approval?.login && servesLogins(getApp().welcome)) {
        return (
          <LoginCard
            message={message}
            approval={message.approval}
            login={message.approval.login}
            agent={agent}
            onError={onError}
          />
        );
      }
      if (message.approval?.secret) {
        return (
          <SecretCard
            message={message}
            approval={message.approval}
            request={message.approval.secret}
            agent={agent}
            onError={onError}
          />
        );
      }
      if (message.approval?.connector?.kind === 'playback') {
        return <PlaybackCard message={message} approval={message.approval} onError={onError} />;
      }
      if (message.approval?.connector?.kind === 'review') {
        return canCall('agents.import.review') ? (
          <PhoneReviewCard
            message={message}
            approval={message.approval}
            chiefName={agent.name}
            onError={onError}
          />
        ) : (
          <ReviewOnMacCard approval={message.approval} />
        );
      }
      if (message.approval?.deadline) {
        return (
          <DeadlineCard
            message={message}
            approval={message.approval}
            ask={message.approval.deadline}
            agent={agent}
            onError={onError}
          />
        );
      }
      if (message.approval?.prompt) {
        return (
          <PromptCard
            message={message}
            approval={message.approval}
            prompt={message.approval.prompt}
            agent={agent}
            onError={onError}
          />
        );
      }
      // One message to send as you, still waiting: a draft to edit, discard or send.
      if (message.approval?.status === 'pending' && draftOf(message.approval)) {
        return <DraftCard message={message} agent={agent} onError={onError} />;
      }
      // A card from the old agent browser's Step in: one muted line, nothing to answer.
      if (message.approval?.stepIn) return <Line text={STEP_IN_RETIRED_LINE} />;
      return message.approval ? (
        <ApprovalCard
          message={message}
          approval={message.approval}
          agent={agent}
          onError={onError}
        />
      ) : null;
    case 'error': {
      // A usage limit isn't an error (it resets by itself): a line. A real
      // failure is a card, with the error mark.
      const limited = message.failure?.kind === 'usage_limit';
      const words = message.failure
        ? failureLine(message.failure, message.text, engineName(agent))
        : message.text;
      const row = limited ? (
        <Line text={words} icon="clock" />
      ) : (
        <FailureCard message={message} agent={agent} title={words} latest={latestFailure} />
      );
      if (!message.work) return row;
      return (
        <View style={styles.agentRow}>
          {row}
          <WorkLine message={message} work={message.work} onError={onError} />
        </View>
      );
    }
    case 'session':
      return message.session ? <SessionCard message={message} onError={onError} /> : null;
    case 'note':
      // "Remembered: Lead Gen can always …": Undo while the rule is in force.
      if (message.remembered) return <RememberedLine message={message} onError={onError} />;
      // "Started fresh · memory kept", a take-over that closed: something that happened.
      return <Line text={message.text} />;
    case 'sent_to_agent':
    case 'from_agent':
      if (reply && message.kind === 'sent_to_agent' && message.peer)
        return <RepliedRow message={message} onError={onError} />;
      if (message.peer) return <PeerRow message={message} />;
      return <SystemLine message={message} />;
    case 'check_in':
      if (!message.work) return <Line text={checkInText(message)} />;
      return (
        <View style={styles.agentRow}>
          <Line text={checkInText(message)} />
          <WorkLine message={message} work={message.work} onError={onError} />
        </View>
      );
    default:
      if (liveCopy && message.changes?.copy) {
        return (
          <View style={styles.agentRow}>
            <CopyCard
              agent={agent}
              copy={message.changes.copy}
              project={message.changes.project}
              leftOut={message.changes.leftOut}
              warning={message.changes.warning}
              stats={<ChangeStats message={message} />}
              onError={onError}
            />
            {message.work && <WorkLine message={message} work={message.work} onError={onError} />}
          </View>
        );
      }
      if (message.work) {
        return (
          <View style={styles.agentRow}>
            <SystemLine message={message} />
            <WorkLine message={message} work={message.work} onError={onError} />
          </View>
        );
      }
      return <SystemLine message={message} />;
  }
});

type MessageRowProps = Parameters<typeof MessageRowBody>[0];

/**
 * A message in the chat. Yours and the agent's can be dragged right to reply
 * (`SwipeReply`); a reply shows its quote as a pill above the bubble, outside
 * it. A room, which has no replies, draws the plain row.
 */
export const MessageRow = memo(function MessageRow(props: MessageRowProps) {
  const actions = useReplyActions();
  const { message, agent } = props;
  const body = <MessageRowBody {...props} />;
  const plain = message.kind !== 'user' && message.kind !== 'agent';
  if (!actions || plain || message.room || message.result) return body;
  const pill = message.replyTo ? (
    <ReplyPill to={message.replyTo} mine={message.kind === 'user'} parties={['you', agent.name]} />
  ) : null;
  const ref = replyRefFor(message, agent.name);
  if (!ref) return body;
  return (
    <SwipeReply label={REPLY.action} onReply={() => actions.onReply(message.id)} above={pill}>
      {body}
    </SwipeReply>
  );
});

/** Your words, with any quoted passages set off above them. */
function Bubble({
  text,
  ink,
  pictures,
}: {
  text: string;
  ink: string;
  /** Pictures placed among the words (`[Image N]`, issue 111): drawn where each marker sits. */
  pictures?: { segments: Segment[]; draw: (n: number) => ReactNode };
}) {
  const styles = useStyles();
  if (pictures) {
    return (
      <View style={{ gap: space.sm }}>
        {pictures.segments.map((s, i) =>
          s.kind === 'image' ? (
            <View key={`image-${s.n}`} testID={`bubble-image:${s.n}`}>
              {pictures.draw(s.n)}
            </View>
          ) : (
            <Bubble key={i} text={s.text} ink={ink} />
          )
        )}
      </View>
    );
  }
  const parts = splitQuotes(text);
  if (parts.length === 1 && parts[0].kind === 'text') {
    return (
      <T color={ink} style={styles.bubbleText}>
        {text}
      </T>
    );
  }
  return (
    <View style={{ gap: space.xs }}>
      {parts.map((p, i) =>
        p.kind === 'quote' ? (
          <View key={i} style={[styles.bubbleQuote, { borderLeftColor: ink }]}>
            <T variant="small" color={ink} numberOfLines={4}>
              {p.text}
            </T>
          </View>
        ) : (
          <T key={i} color={ink} style={styles.bubbleText}>
            {p.text}
          </T>
        )
      )}
    </View>
  );
}

/** "Today 2:40 PM": where the day changes or the talk picks up after a pause. A Line. */
export function DaySeparator({ label }: { label: string }) {
  return <Line text={label} header />;
}

/**
 * What an agent did in one of a project's tasks, as the desktop shows it: a
 * line for "started" and "sent", a card with the task's reply, and preview
 * screenshots inline. A task that still exists opens read-only.
 */
function SessionCard({
  message,
  onError,
}: {
  message: AgentMessage;
  onError: (text: string) => void;
}) {
  const colors = useColors();
  const router = useRouter();
  const mark = message.session!;
  const project = useApp(
    (s) => s.projects?.find((p) => p.path === mark.project)?.name ?? folderName(mark.project)
  );
  const tab = useTaskName(mark.sessionId);
  const open = mark.sessionId
    ? () => {
        router.push({
          pathname: '/session/[id]',
          params: {
            id: mark.sessionId!,
            project,
            tab,
            ...(mark.event === 'reply' ? { reply: message.text } : {}),
          },
        });
      }
    : undefined;

  if (mark.event === 'started' || mark.event === 'sent') {
    return (
      <Line
        icon="terminal"
        text={
          mark.event === 'started' ? `Started a task in ${project}` : `Sent to a task in ${project}`
        }
        onPress={open}
        pressHint={open ? 'Opens the task' : undefined}
      />
    );
  }

  const reply = mark.event === 'reply';
  return (
    <Card
      icon={reply ? 'terminal' : 'photo'}
      // A task's reply or its preview picture is finished work: flat, like a result card.
      style={FINISHED_FLAT}
      testID="session-card"
      // What it is in the title, where in the source: the same as every card.
      title={reply ? tab : message.text || 'Preview'}
      meta={formatClock(message.ts)}
      source={`In ${project}`}
      actions={open && <Button title={`Open in ${project}`} variant="outline" onPress={open} />}
    >
      {reply ? (
        <T color={colors.textBody} numberOfLines={8}>
          {message.text}
        </T>
      ) : (
        message.attachments && (
          <Attachments
            agentId={message.agentId}
            attachments={message.attachments}
            width={176}
            onError={onError}
          />
        )
      )}
    </Card>
  );
}

/** A routine's line: what found it (a "When…" routine), or that it ran by hand. */
function checkInText(message: AgentMessage): string {
  // Worded once with the desk: "Routine · late, was due today at 9:00 AM".
  return `${checkInHead(message.checkIn)} · ${message.text}`;
}

/** What changed, in a line of its own: "Changed 2 files in acme-site · +3 −1", opening the diff. */
function SystemLine({ message }: { message: AgentMessage }) {
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  // The Mac's last answer while it's away: offline it stays, disabled.
  const canDiff = useServed('agents.changeDiff');
  const online = useApp((s) => !!s.welcome);
  const changes = message.kind === 'changes' ? message.changes : undefined;
  const text = changes
    ? `Changed ${changes.fileCount} file${changes.fileCount === 1 ? '' : 's'} in ${
        changes.copy ? 'a copy of ' : ''
      }${changes.project.split('/').pop()}`
    : message.kind === 'sent_to_agent' && message.peer
      ? `To ${message.peer.name}: ${message.text}`
      : message.kind === 'from_agent' && message.peer
        ? `From ${message.peer.name}: ${message.text}`
        : message.text;
  const opens = !!changes && canDiff && online;
  // No clock of its own: the chat's time lines say when (and the long-press menu, exactly).
  return (
    <Line
      icon={changes ? 'doc.text' : undefined}
      text={text}
      trail={
        changes && (
          <>
            {' · '}
            <T variant="caption" color={colors.diffAdd} style={styles.count}>
              +{changes.added}
            </T>{' '}
            <T variant="caption" color={colors.diffDel} style={styles.count}>
              −{changes.removed}
            </T>
          </>
        )
      }
      onPress={
        opens
          ? () =>
              router.push({
                pathname: '/diff',
                params: { agentId: message.agentId, messageId: message.id },
              })
          : undefined
      }
      pressHint={opens ? 'Shows what changed in each file' : undefined}
    />
  );
}

/**
 * What changed, inside a copy's card (its note), so the card and a line above
 * it don't say the same thing twice: "2 files · +3 −1", and Review changes.
 */
export function ChangeStats({ message }: { message: AgentMessage }) {
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  // The Mac's last answer while it's away: offline it stays, disabled.
  const canDiff = useServed('agents.changeDiff');
  const online = useApp((s) => !!s.welcome);
  const changes = message.changes;
  if (!changes) return null;
  return (
    <View style={styles.stats}>
      <T variant="caption" color={colors.textMuted} style={{ flexShrink: 1 }}>
        {`${changes.fileCount} file${changes.fileCount === 1 ? '' : 's'} · `}
        <T variant="caption" color={colors.diffAdd} style={styles.count}>
          +{changes.added}
        </T>{' '}
        <T variant="caption" color={colors.diffDel} style={styles.count}>
          −{changes.removed}
        </T>
      </T>
      {canDiff && (
        <TextAction
          label="Review changes"
          disabled={!online}
          onPress={() =>
            router.push({
              pathname: '/diff',
              params: { agentId: message.agentId, messageId: message.id },
            })
          }
        />
      )}
    </View>
  );
}

/**
 * A real failure, on the card anatomy: what happened, what it ran on and
 * where, the Mac's own words when they say more, and what to do about it.
 */
function FailureCard({
  message,
  agent,
  title,
  latest,
}: {
  message: AgentMessage;
  agent: Agent;
  title: string;
  /** The agent's last turn: only then is "send a message" the way forward. */
  latest: boolean;
}) {
  const colors = useColors();
  const router = useRouter();
  // The one fix, by kind, in the desk's words (`failures.ts`).
  const fix = failureFix(message.failure?.kind);
  const engine = engineName(agent);
  const atMac = failureFixAtMac(fix, engine, pairedKind());
  const project = agent.project ? folderName(agent.project) : null;
  // What Retry sends again: the words before this line, when they were
  // only words (files can't be sent again from here).
  const source = useApp((s) => {
    const lines = s.chats[agent.id]?.messages ?? [];
    const at = lines.findIndex((m) => m.id === message.id);
    for (let i = at - 1; i >= 0; i--) {
      const m = lines[i];
      if (m.kind !== 'user') continue;
      return m.attachments?.length ? null : m.text.trim() || null;
    }
    return null;
  });
  // The Mac's words, when they say more than the title already does. A
  // failure the title can only summarise ("<reason> · didn't finish") is
  // headed by its state and said once, in full, under it: the reason and
  // its fix ("… Retry once this Mac is back online."), never twice.
  const said = message.text.trim();
  const heading = fix === 'retry' && said ? 'Didn’t finish' : title;
  const more = !!said && !heading.includes(said.replace(/[.:!?]+$/, ''));
  const retry = fix === 'retry' && latest && source ? source : null;
  return (
    <Card
      icon="exclamationmark.circle"
      tone="error"
      title={heading}
      meta={formatClock(message.ts)}
      // The message doesn't record what it ran on, and the agent may have
      // switched engines since: only where, which doesn't change.
      source={project ? `In ${project}` : undefined}
      note={
        !latest
          ? undefined
          : (atMac ?? (fix === 'continue' || retry ? undefined : 'Send a message to try again.'))
      }
      actions={
        atMac ? (
          <Button
            title="Connection details"
            variant="outline"
            onPress={() => router.push('/connection')}
          />
        ) : fix === 'continue' && latest ? (
          // Cut off part-way: Continue carries on in the same conversation
          // (never the request again, which could redo it).
          <Button
            title={failureFixLabel('continue', engine)}
            variant="outline"
            onPress={() => void send(agent.id, CONTINUE_TEXT).catch(() => {})}
          />
        ) : retry ? (
          <Button
            title={failureFixLabel('retry', engine)}
            variant="outline"
            onPress={() => void send(agent.id, retry).catch(() => {})}
            testID="failure-retry"
          />
        ) : undefined
      }
    >
      {!atMac && more && (
        <T variant="small" color={colors.textSecondary} numberOfLines={6}>
          {said}
        </T>
      )}
    </Card>
  );
}

/**
 * One agent writing to another: set off from the conversation (the other
 * agent's face, "Messaged Ops" / "From Ops", the words under a rule), so it never
 * reads as part of a reply to you. Long briefs fold to four lines.
 */
function PeerRow({ message }: { message: AgentMessage }) {
  const colors = useColors();
  const styles = useStyles();
  const peer = message.peer!;
  const color = useApp(
    (s) => s.overview?.agents.find((a) => a.id === peer.id)?.color ?? colors.textMuted
  );
  const [open, setOpen] = useState(false);
  const to = message.kind === 'sent_to_agent';
  const label = `${to ? 'Messaged' : 'From'} ${peer.name}`;
  const long = message.text.length > 220 || message.text.split('\n').length > 4;
  return (
    <Pressable
      disabled={!long}
      onPress={() => setOpen((o) => !o)}
      accessibilityRole={long ? 'button' : 'text'}
      accessibilityLabel={`${label}: ${message.text}`}
      accessibilityState={long ? { expanded: open } : undefined}
      style={({ pressed }) => [styles.peer, pressed && PRESSED]}
      testID="peer-row"
    >
      <AgentKey id={peer.id} name={peer.name} color={color} size={keySize.sm} />
      <View style={styles.peerBody}>
        <View style={styles.peerHead}>
          <Icon
            name={to ? 'arrow.turn.up.right' : 'arrow.turn.down.left'}
            size={iconSize.inline}
            color={colors.textMuted}
          />
          <T variant="label" color={colors.textMuted} style={{ fontFamily: fonts.medium }}>
            {label}
          </T>
        </View>
        <T variant="small" color={colors.textMuted} numberOfLines={open || !long ? undefined : 4}>
          {message.text}
        </T>
        {long && (
          <T variant="caption" color={colors.textMuted}>
            {open ? 'Show less' : 'Show all'}
          </T>
        )}
      </View>
    </Pressable>
  );
}

export function PendingRow({ pending }: { pending: PendingSend }) {
  const comp = useComputer();
  const colors = useColors();
  const styles = useStyles();
  const macName = useApp((s) => s.credentials?.name) ?? comp.your;
  const pendingAgent = useApp((s) => s.overview?.agents.find((a) => a.id === pending.agentId));
  const look = useUserBubble(pendingAgent);
  const dim = pending.failed || pending.waiting || pending.tidying;
  const slow = useSlow(pending.ts);
  const shown = (pending.attachments ?? []).map((a) => ({ ...a, path: '', localUri: a.uri }));
  // While it sends, pictures already sit where the words put them (issue 111).
  const placed = inlineImages(pending.text, shown);
  return (
    <View style={styles.userRow}>
      {!!placed.rest.length && (
        <View style={dim && { opacity: 0.6 }}>
          <Attachments agentId={pending.agentId} align="right" attachments={placed.rest} />
        </View>
      )}
      {!!pending.replyTo && !!pending.text && (
        <ReplyPill to={pending.replyTo} mine parties={['you', pendingAgent?.name ?? '']} />
      )}
      {!!pending.text && (
        <View style={[styles.userBubble, { backgroundColor: look.fill }, dim && { opacity: 0.6 }]}>
          <Bubble
            text={pending.text}
            ink={look.ink}
            pictures={
              placed.segments
                ? {
                    segments: placed.segments,
                    draw: (n) => <BubbleImage agentId={pending.agentId} file={placed.image(n)} />,
                  }
                : undefined
            }
          />
        </View>
      )}
      {pending.refused && !!pending.reason && (
        // Why the Mac said no, where it happened, not only in a passing toast.
        <T variant="caption" color={colors.textSecondary} style={styles.refusedReason}>
          {pending.reason}
        </T>
      )}
      {pending.tidying ? (
        // Sent while the computer tidies the dictated words: it goes once they're in.
        // Typed behind one that is: dimmed and nothing more, it goes right after (issue 77).
        pending.behind ? null : (
          <T variant="caption" color={colors.textSecondary} style={styles.meta}>
            Tidying…
          </T>
        )
      ) : pending.failed || pending.waiting ? (
        <View style={styles.failedLine}>
          <T
            variant="caption"
            color={pending.failed ? colors.accentErrorLight : colors.textSecondary}
            style={{ flexShrink: 1 }}
          >
            {pending.failed ? 'Not sent' : `Waiting for ${macName}`}
          </T>
          {pending.refused ? (
            // A refusal is final: sending it again is refused again. Edit puts it back.
            <TextAction
              label="Edit"
              onPress={() => {
                haptic.light();
                editPending(pending);
              }}
            />
          ) : (
            pending.failed && (
              <TextAction
                label="Send"
                onPress={() => {
                  haptic.light();
                  void resend(pending).catch(() => {});
                }}
              />
            )
          )}
          <TextAction
            label="Discard"
            muted
            onPress={() => discardPending(pending.agentId, pending.clientId)}
          />
        </View>
      ) : (
        slow && (
          <T variant="caption" color={colors.textSecondary} style={styles.meta}>
            Sending…
          </T>
        )
      )}
    </View>
  );
}

/** Whether `SENDING_AFTER_MS` has passed since `ts`: re-renders once, when it does. */
function useSlow(ts: number): boolean {
  const left = ts + SENDING_AFTER_MS - Date.now();
  const [slow, setSlow] = useState(left <= 0);
  useEffect(() => {
    if (slow) return;
    const t = setTimeout(() => setSlow(true), Math.max(0, left));
    return () => clearTimeout(t);
    // Once per row: `left` only shrinks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slow, ts]);
  return slow;
}

/** A reply being written: revealed at the display's own pace (`useReveal`). */
export function DraftRow({
  id,
  text,
  onHeight,
}: {
  id: string;
  text: string;
  onHeight?: (height: number) => void;
}) {
  const styles = useStyles();
  return (
    <View
      style={styles.agentRow}
      onLayout={onHeight && ((e: LayoutChangeEvent) => onHeight(e.nativeEvent.layout.height))}
    >
      <View style={styles.agentBubble}>
        <Prose id={id} text={text} streaming />
      </View>
    </View>
  );
}

/**
 * An agent's words. While they're still being revealed (streaming, or the
 * finished message catching up with where its draft had got to) they go
 * through the streaming renderer; once caught up, the plain one.
 */
function Prose({ id, text, streaming = false }: { id: string; text: string; streaming?: boolean }) {
  const shown = useReveal(id, text, streaming);
  // A reply's first frame reveals nothing yet: hold its first line's height,
  // or the working line goes, the list drops a line, and comes back up.
  if (streaming && !shown) return <Markdown text={'\u200b'} />;
  return shown.length < text.length || streaming ? (
    <Markdown text={shown} streaming />
  ) : (
    <Markdown text={text} />
  );
}

/**
 * The working row: one line that opens into the turn's steps so far
 * (`LiveStep`). Mid-import (no words) the bar says it: just the dots.
 */
export function WorkingRow({
  label,
  agent,
  onError,
  bare,
  needsOk,
}: {
  label: string;
  agent?: Agent;
  onError?: (text: string) => void;
  /** Under a speaker's name in a room: no second key cap. */
  bare?: boolean;
  /** Waiting on a card of this chat: "Needs your OK on N" with a real Review, no status. */
  needsOk?: { onReview: () => void };
}) {
  const colors = useColors();
  const styles = useStyles();
  const work = agent?.status.work;
  const live = label ? liveCallShown(work, agent?.status.activity) : undefined;
  const ticking = !!label && (work != null || live != null);
  const now = useClock(ticking);
  if (needsOk && agent) {
    return (
      <Animated.View entering={FadeIn.duration(250)} style={styles.working}>
        <View style={styles.needsOkRow} testID="needs-ok-row">
          <AgentKey id={agent.id} name={agent.name} color={agent.color} size={keySize.sm} />
          <T
            variant="small"
            color={colors.textSecondary}
            numberOfLines={1}
            style={styles.needsOkText}
          >
            {label}
          </T>
          <Button title="Review" variant="outline" size="compact" onPress={needsOk.onReview} />
        </View>
      </Animated.View>
    );
  }
  return (
    <Animated.View entering={FadeIn.duration(250)} style={styles.working}>
      {agent && label ? (
        <LiveStep
          agentId={agent.id}
          agent={agent}
          work={work}
          call={live}
          label={label}
          now={now}
          activity={agent.status.activity}
          onError={onError}
          bare={bare}
        />
      ) : (
        <View style={styles.workingRow}>
          {/* No words (mid-import, when the bar says it): the dots speak. */}
          <TypingDots label={label ? undefined : 'Working'} />
          {!!label && (
            <T variant="small" color={colors.textSecondary} numberOfLines={1}>
              {label}
            </T>
          )}
        </View>
      )}
    </Animated.View>
  );
}

const useStyles = makeStyles((colors) => ({
  userRow: { alignItems: 'flex-end', gap: space.xs },
  // The reading size (17) on a 24 line, a little tighter than a reply's so a
  // short bubble stays a pill; 14×10 inside, the composer's 18 corner that
  // stays 18 however many lines, and never wider than 80% of the column.
  userBubble: {
    maxWidth: '80%',
    backgroundColor: colors.surfaceBubbleUser,
    borderRadius: composer.corner,
    borderBottomRightRadius: composer.tail,
    paddingHorizontal: composer.replyPadH,
    paddingVertical: composer.replyPadV,
  },
  // Both bubbles are the reading size (17) on the reading line.
  bubbleText: { fontSize: type.bubble, lineHeight: lineHeight(type.bubble, READ_LINE) },
  held: { opacity: 0.85 },
  heldProse: { opacity: 0.7 },
  bubbleQuote: {
    borderLeftWidth: 2,
    borderLeftColor: 'transparent',
    paddingLeft: space.sm,
  },
  meta: { marginRight: space.xs },
  queuedLine: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginRight: space.xs },
  refusedReason: { maxWidth: '78%', marginRight: space.xs, textAlign: 'right' },
  failedLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    marginRight: space.xs,
  },
  agentRow: { gap: space.sm },
  doneCheck: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: space.xs,
    rowGap: space['2xs'],
    paddingHorizontal: space.xs,
  },
  doneCheckTag: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderDefault,
    borderRadius: radius.pill,
    paddingHorizontal: space.tight,
  },
  agentBubble: {
    alignSelf: 'flex-start',
    // A percentage, never a pixel width alone: a wide table or code line inside would grow a
    // bubble capped only in points past the screen, and a table measuring its own bubble never stacks.
    maxWidth: '100%',
    // 4% of the reading ink over the page in dark, 6% in light.
    backgroundColor: colors.surfaceBubbleAgent,
    borderRadius: composer.corner,
    borderBottomLeftRadius: composer.tail,
    paddingHorizontal: composer.replyPadH,
    paddingVertical: composer.replyPadV,
  },

  count: { fontVariant: ['tabular-nums'] },
  stats: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.md },
  peer: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  // A system line, not a message: no fill, no rule, the muted ink.
  peerBody: { flex: 1, gap: space['2xs'] },
  peerHead: { flexDirection: 'row', alignItems: 'center', gap: space.tight },
  working: { paddingVertical: space['2xs'] },
  // Waiting on you: the key, the words, a real Review; the button wraps under the words when narrow.
  needsOkRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 40,
  },
  needsOkText: { flexShrink: 1 },
  workingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    // One line tall with or without words, so the row never jumps.
    minHeight: lineHeight(type.small),
  },
}));

/**
 * "Remembered: Lead Gen can always … · Undo": a rule the agent recorded from
 * what the user said (`agents/remember.rs`). Undo takes it back, here or on
 * the desk; the line then says "Undone".
 */
/**
 * "Done means: …" under the reply to an ask: one quiet line, its tag inline
 * at the end ("Claimed" once the turn finished), never on a line of its
 * own. Words are laid out one by one so the tag flows after the last.
 */
function DoneCheckRow({ check }: { check: DoneCheck }) {
  const styles = useStyles();
  const colors = useColors();
  const word = doneCheckWord(check);
  const words = `Done means: ${check.text}`.split(/\s+/).filter(Boolean);
  return (
    <View
      style={styles.doneCheck}
      accessible
      accessibilityLabel={`Done means: ${check.text}${word ? `. ${word}` : ''}`}
    >
      {words.map((w, i) => (
        <T key={i} variant="caption" color={colors.textSecondary}>
          {w}
        </T>
      ))}
      {word && (
        <View style={styles.doneCheckTag}>
          <T variant="caption" color={colors.textSecondary}>
            {word}
          </T>
        </View>
      )}
    </View>
  );
}

function RememberedLine({
  message,
  onError,
}: {
  message: AgentMessage;
  onError: (text: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const rule = message.remembered!;
  if (!rule.active) return <Line text={`${message.text} · Undone`} />;
  const action =
    canCall('agents.revokePermission') && !busy
      ? {
          label: 'Undo',
          hint: 'It asks again before doing this',
          onPress: () => {
            setBusy(true);
            revokePermission(message.agentId, rule.ruleId)
              .then(() => haptic.warning())
              .catch((e: unknown) => {
                haptic.error();
                onError(describeError(e));
              })
              .finally(() => setBusy(false));
          },
        }
      : undefined;
  return <Line text={message.text} action={action} />;
}
