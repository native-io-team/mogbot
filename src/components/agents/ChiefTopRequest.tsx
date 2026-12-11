/**
 * The Chief's live review slot: the one request first in line across the
 * team, above the composer, in place of the requests bar's summary
 * (designs/needs-you-one/spec.md). One real card, the asking agent's own,
 * answered here (one request id, one answer, so its own chat resolves too);
 * when it resolves the next one takes its place, and "N more in Catch up"
 * opens the rest. A card that needs its own screen (a secret, a login, a
 * connection) offers Open instead of answers.
 *
 * Nothing is copied into the Chief's chat: the slot reads the same
 * `useTopRequest` as Catch up and ⌘K's Allow / Deny, so all three always name
 * the same request. While that card is still loading, or when nobody but the
 * Chief waits, the requests bar shows as before (`fallback`).
 *
 * @module components/agents/ChiefTopRequest
 */

import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from '../primitives/Button';
import { TextButton } from '../primitives/TextButton';
import { AgentKey } from './AgentKey';
import { ApprovalCard } from './AgentChatItems';
import { useTopRequest } from './useTopRequest';
import { agentColorway, answerApproval, type Agent } from '../../lib/agents';
import { conversationOf } from '../../lib/agentConversations';
import { useAgentsSelector } from '../../lib/agentsStore';
import { useTeamSetup } from '../../lib/teamSetup';
import { needsYouCount as countNeedsYou } from '../../../packages/companion-protocol/src/attention';

/** "1 more in Catch up" / "3 more in Catch up". */
export const remainderLine = (n: number) => `${n} more in Catch up`;

const sameAgents = (a: Agent[], b: Agent[]) =>
  a.length === b.length && a.every((agent, i) => agent === b[i]);

interface ChiefTopRequestProps {
  /** The Chief, whose chat this sits in. */
  agent: Agent;
  /** Request ids whose cards are already in this chat (shown there, not here). */
  shownRequestIds: Set<string>;
  /** Go to a card in its own agent's conversation. */
  onOpenMessage?: (agentId: string, messageId: string, conversation?: string) => void;
  onOpenCatchUp?: () => void;
  /** What shows when there's no request to put here (the requests bar). */
  fallback: ReactNode;
}

export function ChiefTopRequest({
  agent,
  shownRequestIds,
  onOpenMessage,
  onOpenCatchUp,
  fallback,
}: ChiefTopRequestProps) {
  const agents = useAgentsSelector((s) => s.agents, sameAgents);
  const { waitingOn, topCard } = useTopRequest(agents);
  const setupView = useTeamSetup();
  const team = useAgentsSelector((s) => countNeedsYou(s.agents, setupView));
  const answeredHere = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const approval = topCard?.approval;
  const asker = waitingOn && waitingOn.id !== agent.id ? waitingOn : null;
  const show =
    agent.isMain &&
    asker !== null &&
    topCard !== undefined &&
    approval?.status === 'pending' &&
    !shownRequestIds.has(approval.requestId);

  // After an answer given here, the next card's heading takes focus; when
  // it changed elsewhere, focus stays where it is.
  const cardId = show ? topCard.id : null;
  useEffect(() => {
    if (!cardId) return;
    if (answeredHere.current) {
      answeredHere.current = false;
      rootRef.current?.querySelector<HTMLElement>('.agent-top-request__source')?.focus();
    }
  }, [cardId]);

  if (!show || !asker || !topCard || !approval) return <>{fallback}</>;

  // A secret, a login or a connection is entered in its own chat, not here.
  const needsOwnScreen = Boolean(approval.secret || approval.login || approval.connector);
  const more = Math.max(0, team - 1);
  const label = `${asker.name} asks: ${approval.title}`;
  const open = () => onOpenMessage?.(asker.id, topCard.id, conversationOf(topCard));

  return (
    <div
      ref={rootRef}
      className="agent-top-request"
      data-testid="chief-top-request"
      data-colorway={agentColorway(asker)}
    >
      {/* Said once per request: a status region speaks when its words change. */}
      <span className="sr-only" role="status">
        {label}
      </span>
      <div className="agent-top-request__source" tabIndex={-1}>
        <AgentKey id={asker.id} name={asker.name} color={asker.color} state="idle" size="sm" />
        <span>{`${asker.name} asks`}</span>
      </div>
      {needsOwnScreen ? (
        <div className="agent-top-request__open">
          <span className="agent-top-request__title">{approval.title}</span>
          <Button size="compact" variant="secondary" aria-label={`Open ${label}`} onClick={open}>
            Open
          </Button>
        </div>
      ) : (
        <ApprovalCard
          key={topCard.id}
          message={topCard}
          agentName={asker.name}
          paused={asker.status.state === 'idle'}
          compact
          arrived={false}
          // A failed answer throws: the card toasts it and stays answerable.
          onAnswer={async (requestId, allow, always, note, choice) => {
            await answerApproval(asker.id, requestId, allow, always, note, choice);
            answeredHere.current = true;
          }}
        />
      )}
      {more > 0 && onOpenCatchUp && (
        <TextButton className="agent-top-request__more" onClick={onOpenCatchUp}>
          {remainderLine(more)}
        </TextButton>
      )}
    </div>
  );
}
