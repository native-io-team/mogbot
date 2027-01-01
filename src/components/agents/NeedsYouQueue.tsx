/**
 * Needs you: everything waiting on the user, in one calm queue, one card at a
 * time (docs/agents.md, "Needs you"). Opened from the bar at the foot of every
 * chat, a chat's "Waiting on you" line, the sidebar's Needs you row, the bell,
 * ⌘K and a notification for a card.
 *
 * It only shows cards: each is the card the chat would draw (`ApprovalCard`),
 * answered through the same command (`answerApproval`), so answering here is
 * answering there. A sign-in finishes on its own and leaves the queue the
 * same way. After an answer the next one comes up; Skip sends one to the back
 * without answering it; at the end it says nothing is waiting and closes.
 *
 * @module components/agents/NeedsYouQueue
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ModalFrame } from '../primitives/ModalFrame';
import { Button } from '../primitives/Button';
import { TextButton } from '../primitives/TextButton';
import { ConversationBar } from './AgentCard';
import { AgentKey } from './AgentKey';
import { ApprovalCard } from './AgentChatItems';
import { useRecentLines, useRoomCards } from './AgentsTeamView';
import { useOpenCards } from './useOpenCards';
import { useModal, useOpenModal } from '../../contexts/ModalContext';
import { useOptionalToast } from '../../contexts/ToastContext';
import { answerApproval, summarizeTeam, type AgentMessage } from '../../lib/agents';
import { useAgentsSelector } from '../../lib/agentsStore';
import { asCommandError, formatCommandError } from '../../lib/errors';
import { formatAgo } from '../../lib/formatAgo';
import { useResumableTeamSetup, useTeamSetup } from '../../lib/teamSetup';
import {
  queueJobs,
  queueLine,
  queueOrder,
  withRoomCards,
  waitingLine,
  type QueueJob,
} from '../../lib/needsYouQueue';
import {
  agentsNeedingYou,
  needsYouRequests,
} from '../../../packages/companion-protocol/src/attention';

/** How long "Nothing is waiting on you" stays before the queue closes. */
const CLOSE_AFTER_MS = 1400;

/** The card to open on next time the queue opens (a chat line, a notification). */
let startAt: string | null = null;

/** Opens the queue, on the card `messageId` when it's waiting. */
export function useOpenNeedsYou(): (messageId?: string) => void {
  const openModal = useOpenModal();
  return useCallback(
    (messageId?: string) => {
      startAt = messageId ?? null;
      openModal('needsYou');
    },
    [openModal]
  );
}

/** Every card waiting on the user, grouped by job, read only while the queue is open. */
function useQueueJobs(): QueueJob[] {
  const agents = useAgentsSelector((s) => s.agents);
  const messages = useAgentsSelector((s) => s.messages);
  const rooms = useAgentsSelector((s) => s.rooms);
  const recent = useRecentLines(agents, messages);
  // Cards further up a long chat than what's loaded are in the queue too.
  const lines = useOpenCards(agents, recent);
  const roomCards = useRoomCards(agents, rooms, messages);
  // The setup checklist answers its own logins: they aren't asked twice.
  const setup = useResumableTeamSetup();
  const held = useMemo(
    () => new Set((setup?.steps ?? []).flatMap((s) => (s.logins ?? []).map((l) => l.requestId))),
    [setup]
  );
  return useMemo(() => {
    const team = summarizeTeam(agents, lines);
    return queueJobs(withRoomCards(team.needsYou, roomCards), lines, held);
  }, [agents, lines, roomCards, held]);
}

export function NeedsYouQueue({
  onOpenMessage,
}: {
  onOpenMessage: (
    agentId: string,
    messageId: string,
    conversation?: string,
    roomId?: string
  ) => void;
}) {
  const modal = useModal('needsYou');
  return (
    <ModalFrame
      isOpen={modal.isOpen}
      onClose={modal.close}
      title="Needs you"
      showCloseButton
      className="needs-you"
    >
      {modal.isOpen && <Queue onClose={modal.close} onOpenMessage={onOpenMessage} />}
    </ModalFrame>
  );
}

function Queue({
  onClose,
  onOpenMessage,
}: {
  onClose: () => void;
  onOpenMessage: (
    agentId: string,
    messageId: string,
    conversation?: string,
    roomId?: string
  ) => void;
}) {
  const fresh = useQueueJobs();
  // Jobs keep the place they had when first seen: answering a go-live card
  // never reshuffles the rest under you.
  const [seen, setSeen] = useState<string[]>([]);
  const unseen = fresh.filter((j) => !seen.includes(j.key)).map((j) => j.key);
  if (unseen.length > 0) setSeen([...seen, ...unseen]);
  const jobs = useMemo(() => {
    const at = (k: string) => {
      const i = seen.indexOf(k);
      return i < 0 ? seen.length + unseen.indexOf(k) : i;
    };
    return [...fresh].sort((a, b) => at(a.key) - at(b.key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh, seen]);
  const { showToast } = useOptionalToast();
  const [skipped, setSkipped] = useState<string[]>([]);
  // Answered here: gone from the queue at once, before the store's line catches up.
  const [answered, setAnswered] = useState<string[]>([]);
  const [current, setCurrent] = useState<string | null>(() => {
    const at = startAt;
    startAt = null;
    return at;
  });
  const order = useMemo(
    () => queueOrder(jobs, skipped).filter((i) => !answered.includes(i.key)),
    [jobs, skipped, answered]
  );
  const item = order.find((i) => i.key === current) ?? order[0];
  const total = answered.length + order.length;
  const position = answered.length + (item ? order.indexOf(item) : 0) + 1;
  const job = item ? jobs.find((j) => j.key === item.job) : undefined;
  const shownJobs = jobs
    .map((j) => ({ ...j, items: j.items.filter((i) => !answered.includes(i.key)) }))
    .filter((j) => j.items.length > 0);

  // Nothing (left) waiting: say so, then close.
  const empty = !item;
  useEffect(() => {
    if (!empty) return;
    const timer = window.setTimeout(onClose, CLOSE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [empty, onClose]);

  // Each card takes focus as it comes up, so its own keys (A, D) work; its
  // Allow keeps the short delay every card has.
  const cardRef = useRef<HTMLDivElement>(null);
  const shownKey = item?.key;
  useEffect(() => {
    if (!shownKey) return;
    const raf = requestAnimationFrame(() =>
      cardRef.current?.querySelector<HTMLElement>('[data-keys], [tabindex="-1"]')?.focus()
    );
    return () => cancelAnimationFrame(raf);
  }, [shownKey]);

  const answer = useCallback(
    async (
      message: AgentMessage,
      requestId: string,
      allow: boolean,
      always?: boolean,
      note?: string,
      choice?: number
    ) => {
      try {
        await answerApproval(message.agentId, requestId, allow, always, note, choice);
      } catch (error) {
        showToast(formatCommandError(asCommandError(error)), 'error');
        return false;
      }
      setAnswered((a) => [...a, message.id]);
      setCurrent(null);
      return true;
    },
    [showToast]
  );

  if (!item) {
    return (
      <div className="needs-you__empty" role="status">
        Nothing is waiting on you.
      </div>
    );
  }
  const { agent, message } = item;
  return (
    <div className="needs-you__body">
      <header className="needs-you__who">
        <AgentKey id={agent.id} name={agent.name} color={agent.color} size="md" />
        <span className="needs-you__text">
          <span className="needs-you__name">{agent.name}</span>
          <span className="needs-you__job">
            {job?.title ? `For “${job.title}” · ` : ''}
            {formatAgo(item.ts)}
          </span>
        </span>
        <span className="needs-you__count">{`${position} of ${total}`}</span>
      </header>
      <div className="needs-you__card" ref={cardRef} key={item.key}>
        <ApprovalCard
          message={message}
          agentName={agent.name}
          paused={agent.status.state === 'idle'}
          arrived={false}
          onAnswer={(requestId, allow, always, note, choice) =>
            answer(message, requestId, allow, always, note, choice)
          }
        />
      </div>
      <footer className="needs-you__foot">
        <TextButton
          tabIndex={0}
          onClick={() => {
            onClose();
            onOpenMessage(agent.id, message.id, message.conversation, message.room);
          }}
        >
          {message.room ? 'Open room' : 'Open chat'}
        </TextButton>
        <span className="needs-you__grow" />
        {order.length > 1 && (
          <Button
            tabIndex={0}
            variant="ghost"
            onClick={() => {
              setSkipped((s) => [...s.filter((k) => k !== item.key), item.key]);
              setCurrent(order[order.indexOf(item) + 1]?.key ?? null);
            }}
          >
            Skip
          </Button>
        )}
      </footer>
      {shownJobs.length > 1 && (
        <section className="needs-you__jobs" aria-label={queueLine(shownJobs)}>
          <h3>{queueLine(shownJobs)}</h3>
          {shownJobs.map((j) => (
            <button
              key={j.key}
              type="button"
              tabIndex={0}
              className="needs-you__job-row"
              aria-current={j.key === item.job || undefined}
              onClick={() => setCurrent(j.items[0].key)}
            >
              <AgentKey id={j.agent.id} name={j.agent.name} color={j.agent.color} size="sm" />
              <span className="needs-you__job-title">{j.title ?? j.agent.name}</span>
              <span className="needs-you__job-count">{j.items.length}</span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}

/**
 * A chat's waiting cards, when there is more than one: one line where they
 * would have stacked, "Waiting on you: Push … · 2 more · Review", opening the
 * queue on them. Answered, each leaves its usual record in the chat.
 */
export function WaitingLine({
  cards,
  arrived,
  inPanel,
}: {
  cards: readonly AgentMessage[];
  arrived?: boolean;
  /** The panel beside the chat has these open as cards: the line only says so. */
  inPanel?: boolean;
}) {
  const open = useOpenNeedsYou();
  const first = cards.find((m) => m.approval?.plan) ?? cards[0];
  return (
    <div
      className="agent-note agent-note--waiting"
      data-arrived={arrived || undefined}
      data-message-ids={cards.map((m) => m.id).join(' ')}
      data-testid="needs-you-line"
      data-in-panel={inPanel || undefined}
    >
      {waitingLine(cards)}
      {!inPanel && (
        <>
          {' · '}
          <TextButton className="agent-note__link" onClick={() => open(first?.id)}>
            Review
          </TextButton>
        </>
      )}
    </div>
  );
}

/**
 * The bar at the foot of a chat while anything waits on the user elsewhere:
 * how much and from whom, and Review, which opens the queue. `here` is how
 * many of those are already shown in this chat (its one inline card).
 */
export function NeedsYouBar({ agentId, here = 0 }: { agentId?: string; here?: number }) {
  const open = useOpenNeedsYou();
  const setup = useTeamSetup();
  const count = useAgentsSelector((s) => needsYouRequests(s.agents, setup));
  const names = useAgentsSelector((s) =>
    agentsNeedingYou(s.agents, setup)
      // This chat's agent only when it has more waiting than this chat shows.
      .filter((a) => (a.pendingApprovals ?? 0) > (a.id === agentId ? here : 0))
      .map((a) => a.name)
      .join('\n')
  );
  const n = count - here;
  if (n <= 0) return null;
  const who = names.split('\n').filter(Boolean);
  const detail =
    who.length > 2 ? `${who.slice(0, 2).join(', ')} +${who.length - 2}` : who.join(' and ');
  return (
    <ConversationBar
      state="waiting"
      data-testid="needs-you-bar"
      title={`${n}${here > 0 ? ' more' : ''} ${n === 1 ? 'thing needs' : 'things need'} you`}
      detail={detail}
      actions={
        <Button tabIndex={0} size="compact" variant="secondary" onClick={() => open()}>
          Review
        </Button>
      }
    />
  );
}
