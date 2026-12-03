/**
 * The welcome-back card (Active / Away, spec line 39): under the Chief's
 * "Welcome back" line while it is the newest in the chat, what waits on the
 * user as a review queue, one item at a time. Review opens Catch up on the
 * first item (the same queue, the same order); Later puts the card away for
 * this return. Nothing waits: no card, the Chief's line says the rest.
 *
 * @module components/agents/WelcomeBackCard
 */

import { useEffect, useMemo } from 'react';
import { Button } from '../primitives/Button';
import { AgentCard } from './AgentCard';
import { useRecentLines, useRoomCards } from './AgentsTeamView';
import { summarizeTeam } from '../../lib/agents';
import { useAgentsSelector } from '../../lib/agentsStore';
import { catchItems, withRoomCards } from '../../lib/catchUpDesk';
import { WELCOME_BACK_HEAD, welcomeCard } from '../../lib/welcomeBack';

/** How many waited when each return's card was first drawn, by its line's id. */
const firstCount = new Map<string, number>();

export function WelcomeBackCard({
  lineId,
  onShowing,
  onReview,
  onLater,
}: {
  lineId: string;
  /** Whether the card draws anything (an empty queue draws nothing). */
  onShowing: (showing: boolean) => void;
  onReview: () => void;
  /** Put away for this return (the chat keeps which line it was). */
  onLater: () => void;
}) {
  const agents = useAgentsSelector((s) => s.agents);
  const messages = useAgentsSelector((s) => s.messages);
  const rooms = useAgentsSelector((s) => s.rooms);
  const lines = useRecentLines(agents, messages);
  const team = useMemo(() => summarizeTeam(agents, lines), [agents, lines]);
  const roomCards = useRoomCards(agents, rooms, messages);
  const items = useMemo(
    () => catchItems(withRoomCards(team.needsYou, roomCards)),
    [team.needsYou, roomCards]
  );
  if (!firstCount.has(lineId) && items.length > 0) firstCount.set(lineId, items.length);
  const card = welcomeCard(items, firstCount.get(lineId) ?? items.length);
  const showing = card !== null;
  useEffect(() => {
    onShowing(showing);
    return () => onShowing(false);
  }, [showing, onShowing]);
  if (!card) return null;

  return (
    <AgentCard
      className="agent-welcome-back"
      data-testid="welcome-back-card"
      title={WELCOME_BACK_HEAD}
      source={card.sub}
      actions={
        <>
          {/* The mock's button row: where you are in the queue, left of Later. */}
          <span className="agent-welcome-back__queue">{card.meta}</span>
          <Button variant="secondary" size="compact" onClick={onLater}>
            Later
          </Button>
          <Button variant="strong" size="compact" onClick={onReview}>
            Review
          </Button>
        </>
      }
    />
  );
}
