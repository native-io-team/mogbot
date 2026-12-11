/**
 * The one request first in line across the team: the oldest open card of the
 * first agent (sidebar order) waiting on you. Catch up, the review bar, the
 * ⌘K Allow / Deny commands and the Chief's live review slot all read it from
 * here, so they always name the same request (designs/needs-you-one/spec.md).
 *
 * @module components/agents/useTopRequest
 */

import { useEffect } from 'react';
import { needsYou, sortAgents, type Agent, type AgentMessage } from '../../lib/agents';
import { getAgentsSnapshot, loadMessages, useAgentsSelector } from '../../lib/agentsStore';
import { useResumableTeamSetup, withoutHeldLogins } from '../../lib/teamSetup';

export interface TopRequest {
  /** Who is first in line (null: nobody waits). */
  waitingOn: Agent | null;
  /** Its oldest open card, once its messages are in. */
  topCard: AgentMessage | undefined;
}

/** First waiting agent, sidebar order; hidden agents and held setup logins never supply it. */
export function firstWaiting(listed: Agent[]): Agent | null {
  return sortAgents(listed).find((a) => !a.hidden && needsYou(a)) ?? null;
}

/** Its oldest open card. */
export function oldestOpenCard(lines: AgentMessage[] | undefined): AgentMessage | undefined {
  return (lines ?? []).find((m) => m.approval?.status === 'pending');
}

export function useTopRequest(agents: Agent[]): TopRequest {
  // Logins "Setting up your team" holds live in its one card, not here.
  const setup = useResumableTeamSetup();
  const waitingOn = firstWaiting(withoutHeldLogins(agents, setup));
  const topCard = useAgentsSelector((s) =>
    waitingOn ? oldestOpenCard(s.messages[waitingOn.id]) : undefined
  );
  // Its cards are in its own chat: read them once.
  useEffect(() => {
    if (waitingOn && !getAgentsSnapshot().messages[waitingOn.id]) void loadMessages(waitingOn.id);
  }, [waitingOn?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return { waitingOn, topCard };
}
