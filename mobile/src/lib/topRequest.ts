/**
 * The Chief's live review slot on the phone (designs/needs-you-one/spec.md,
 * "Phone"): the one request first in line, picked in the desk's order so
 * both name the same one, shown at the newest end of the Chief's chat; the
 * rest counted as "N more in Catch up". The desk's `ChiefTopRequest` is the
 * same idea.
 */

import type { Agent, AgentMessage, Approval } from '@shipstudio/companion-protocol';
import { needsYou, sortAgents } from './agents';
import { waitingCount, type FeedItem } from './needsYou';

export interface TopRequest {
  agent: Agent;
  message: AgentMessage;
  approval: Approval;
  /** A secret, a login or a connection: entered on its own screen, so the slot offers Open. */
  ownScreen: boolean;
  /** How many more Catch up holds (its count less this one). */
  more: number;
}

type Chats = Record<string, { messages: AgentMessage[] } | undefined>;

/**
 * The request first in line, picked as the desk picks it (`useTopRequest`):
 * the first agent in list order (pinned, then most recently active) that is
 * waiting on you and has a row in Catch up (hidden agents and the logins a
 * team setup holds have none), then its oldest open card. Null when that
 * agent is the Chief (its own cards are in its chat), when its card is
 * already copied into the Chief's chat, or when nobody waits.
 */
export function topRequest(
  items: readonly FeedItem[],
  agents: readonly Agent[],
  chats: Chats,
  chiefId: string
): TopRequest | null {
  const asking = new Set(items.filter((i) => i.kind === 'ask' && !i.offer).map((i) => i.agentId));
  const first = sortAgents([...agents]).find((a) => !a.hidden && needsYou(a) && asking.has(a.id));
  if (!first || first.id === chiefId) return null;
  const message = chats[first.id]?.messages.find((m) => m.approval?.status === 'pending');
  const approval = message?.approval;
  if (!message || !approval) return null;
  const copied = (chats[chiefId]?.messages ?? []).some(
    (m) =>
      m.approval?.requestId === approval.requestId ||
      (m.decide ?? []).some((d) => d.approval.requestId === approval.requestId)
  );
  if (copied) return null;
  return {
    agent: first,
    message,
    approval,
    ownScreen: Boolean(approval.secret || approval.login || approval.connector),
    more: Math.max(0, waitingCount(items) - 1),
  };
}

/** "1 more in Catch up" / "3 more in Catch up". */
export const moreLine = (n: number) => `${n} more in Catch up`;
