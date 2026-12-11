/**
 * The Chief's live review slot on the phone (designs/needs-you-one/spec.md,
 * "Phone"): the one request first in line, from Catch up's own list and
 * order, shown at the newest end of the Chief's chat; the rest counted as
 * "N more in Catch up". The desk's `ChiefTopRequest` is the same idea.
 */

import type { Agent, AgentMessage, Approval } from '@shipstudio/companion-protocol';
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
 * The first ask in Catch up's list that belongs to another agent and is
 * still open; null when there's none (the Chief's own cards are in its
 * chat already, and so is any card copied into it).
 */
export function topRequest(
  items: readonly FeedItem[],
  agents: readonly Agent[],
  chats: Chats,
  chiefId: string
): TopRequest | null {
  const copied = new Set(
    (chats[chiefId]?.messages ?? []).flatMap((m) => [
      ...(m.approval ? [m.approval.requestId] : []),
      ...(m.decide ?? []).map((d) => d.approval.requestId),
    ])
  );
  for (const item of items) {
    if (item.kind !== 'ask' || item.offer || !item.messageId || item.agentId === chiefId) continue;
    const agent = agents.find((a) => a.id === item.agentId);
    const message = chats[item.agentId]?.messages.find((m) => m.id === item.messageId);
    const approval = message?.approval;
    if (!agent || !message || !approval || approval.status !== 'pending') continue;
    if (copied.has(approval.requestId)) continue;
    return {
      agent,
      message,
      approval,
      ownScreen: Boolean(approval.secret || approval.login || approval.connector),
      more: Math.max(0, waitingCount(items) - 1),
    };
  }
  return null;
}

/** "1 more in Catch up" / "3 more in Catch up". */
export const moreLine = (n: number) => `${n} more in Catch up`;
