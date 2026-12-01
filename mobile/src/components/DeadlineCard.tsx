/**
 * The Chief's "can't make it" card (`deadline_ask`), as on the desk: the
 * number and the reason, then every way out as its own row (Use more usage
 * (…), Cut to …, Move to …, Hold off), each the words it says. All alike
 * and outlined: each is the user's call, so none is marked as the pick. A
 * tap sends the option's index through `agents.answerApproval`; the Mac
 * acts on it at once. Inert for a beat after it lands, like every card.
 */

import type { Agent, AgentMessage, Approval, DeadlineAsk } from '@shipstudio/companion-protocol';
import { deadlineOutcome } from '@shipstudio/companion-protocol';
import { useState } from 'react';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useLinkLive } from '../lib/linkLive';
import { cardOutcome } from '../lib/agents';
import { haptic } from '../lib/haptics';
import { useInFlight } from '../lib/once';
import { answerApproval, describeError } from '../lib/session';
import { CARD_TITLE_SCALE, space } from '../lib/theme';
import { useColors } from '../lib/appearance';
import { ARM_MS, useCardStyles, Receipt, useArmed } from './ApprovalCard';
import { ACTION_ROW, Card, offlineNote } from './surfaces';
import { Button, T } from './ui';

export function DeadlineCard({
  message,
  approval,
  ask,
  onError,
}: {
  message: AgentMessage;
  approval: Approval;
  ask: DeadlineAsk;
  agent: Agent;
  onError: (text: string) => void;
}) {
  const cardStyles = useCardStyles();
  const colors = useColors();
  const [busy, setBusy] = useState<number | null>(null);
  const pending = approval.status === 'pending';
  const armed = useArmed(pending, message.id);
  const connected = useLinkLive();
  const off = busy !== null || !connected;
  const once = useInFlight();
  const where = `${ask.owner.name} · ${ask.title}`;

  const choose = (index: number) =>
    once(async () => {
      if (!armed) return;
      setBusy(index);
      try {
        await answerApproval(message.agentId, approval.requestId, true, false, undefined, index);
        haptic.success();
      } catch (error) {
        haptic.error();
        onError(describeError(error));
      } finally {
        setBusy(null);
      }
    });

  const text = (
    <T variant="small" color={colors.textSecondary} maxFontSizeMultiplier={CARD_TITLE_SCALE}>
      {ask.text}
    </T>
  );

  if (!pending) {
    return (
      <Receipt
        status={approval.status}
        title={approval.title}
        outcome={deadlineOutcome(approval.status, approval.choice) ?? cardOutcome(approval)}
      >
        <T variant="caption" color={colors.textMuted}>
          {where}
        </T>
        {text}
      </Receipt>
    );
  }

  return (
    <Card
      icon="clock"
      title={approval.title}
      source={where}
      note={!connected ? offlineNote() : undefined}
      actions={
        <Animated.View
          entering={FadeIn.duration(ARM_MS)}
          exiting={FadeOut.duration(120)}
          pointerEvents={armed ? 'auto' : 'none'}
          accessibilityElementsHidden={!armed}
          importantForAccessibility={armed ? 'auto' : 'no-hide-descendants'}
          style={cardStyles.choices}
        >
          {ask.options.map((option, index) => (
            <Button
              key={index}
              title={option.label}
              variant="outline"
              lines={3}
              busy={busy === index}
              disabled={off}
              focusable={armed}
              onPress={() => void choose(index)}
              style={[ACTION_ROW, { justifyContent: 'flex-start', paddingHorizontal: space.lg }]}
            />
          ))}
        </Animated.View>
      }
    >
      {text}
    </Card>
  );
}
