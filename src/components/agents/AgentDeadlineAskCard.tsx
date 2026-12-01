/**
 * The Chief's "can't make it" card (`agents/deadline_ask.rs`): a goal with
 * the user's time that can't be hit even after the Chief re-planned. It
 * leads with the number and the reason, then the ways out, each label the
 * words it says: Use more usage (…), Cut to <scope>, Move to <day time>,
 * Hold off. Every way out is the user's call, so all are drawn alike and
 * neutral; none is marked as the pick. A tap sends the option's index and
 * the Mac acts on it at once; answered, the card is one line.
 *
 * @module components/agents/AgentDeadlineAskCard
 */

import { useState } from 'react';
import { RoutineIcon } from '@/components/icons';
import { Button } from '../primitives/Button';
import { AgentCard } from './AgentCard';
import { useCardGuard } from './useCardGuard';
import type { AgentMessage } from '../../lib/agents';
import { deadlineOutcome } from '../../../packages/companion-protocol/src/deadlineAsk';

export function DeadlineAskCard({
  message,
  onAnswer,
  arrived,
  compact,
}: {
  message: AgentMessage;
  onAnswer: (requestId: string, choice: number) => Promise<unknown>;
  arrived?: boolean;
  compact?: boolean;
}) {
  const approval = message.approval;
  const pending = approval?.status === 'pending';
  const [openedPending] = useState(pending);
  const [busy, setBusy] = useState(false);
  const { guard, keyProps } = useCardGuard(pending);
  const ask = approval?.deadline;
  if (!approval || !ask) return null;
  const pick = async (index: number) => {
    setBusy(true);
    try {
      await onAnswer(approval.requestId, index);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="agent-chat__row agent-chat__row--agent agent-chat__row--card"
      data-arrived={arrived || undefined}
      data-message-ids={message.id}
    >
      <AgentCard
        className="agent-approval agent-deadline-ask"
        data={{ status: approval.status }}
        icon={<RoutineIcon size={14} />}
        title={approval.title}
        source={`${ask.owner.name} · ${ask.title}`}
        wrapActions
        actions={
          pending ? (
            <>
              {ask.options.map((option, index) => (
                <Button
                  key={index}
                  tabIndex={0}
                  variant="secondary"
                  size={compact ? 'compact' : undefined}
                  className="agent-approval__choice"
                  data-deadline-act={option.act.kind}
                  disabled={busy}
                  {...keyProps}
                  onClick={guard(() => void pick(index))}
                >
                  {option.label}
                </Button>
              ))}
            </>
          ) : undefined
        }
        outcome={
          pending
            ? undefined
            : approval.status === 'expired'
              ? approval.setAside
              : (deadlineOutcome(approval.status, approval.choice) ?? undefined)
        }
        outcomeTone={approval.status === 'allowed' ? 'done' : undefined}
        resolved={openedPending && !pending}
      >
        <p className="agent-approval__detail agent-approval__detail--prose">{ask.text}</p>
      </AgentCard>
    </div>
  );
}
