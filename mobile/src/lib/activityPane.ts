/**
 * What the Activity pane lists (`components/ActivityPane.tsx`), as plain
 * data: what needs you, in its scope. The Chief of Staff's scope is the
 * whole team, any other agent's is that agent, as on the desk
 * (`src/lib/teamPanel.ts`). Now and Done are the desk's own lists
 * (`companion-protocol/teamPanel`). Only what the phone already holds: a
 * card is a pending card in a chat it has read, never one it guesses at.
 * Pure, so tested.
 */

import { agentNeedsYou, setupHold } from '@shipstudio/companion-protocol';
import type { Agent, AgentMessage, TeamSetupView } from '@shipstudio/companion-protocol';
import { askingLine, failedTurn, needsLine, subtitle } from './agents';
import { stillWaiting, waitingCards } from './needsYou';

export type NeedItem =
  /** A card waiting in a chat this phone has read: drawn as the chat draws it. */
  | { kind: 'card'; key: string; agent: Agent; message: AgentMessage; offer: boolean }
  /** It needs you with no card here (a failed turn, a card not read yet): one line, and its chat. */
  | { kind: 'open'; key: string; agent: Agent; text: string };

type Chats = Record<string, { messages: AgentMessage[]; loaded?: boolean } | undefined>;

/**
 * What waits on the user in scope: `scope` an agent's id, or null for the
 * team. `ownKey` is the store key of the chat the pane sits beside (a
 * conversation), read for that agent instead of its first chat. Cards oldest
 * first, as the desk lists them; offers that hold nobody up after them.
 */
export function paneNeeds(
  agents: readonly Agent[],
  chats: Chats,
  scope: string | null,
  setup?: TeamSetupView | null,
  own?: { agentId: string; key: string | null }
): NeedItem[] {
  const hold = setupHold(setup);
  const cards: Extract<NeedItem, { kind: 'card' }>[] = [];
  const open: NeedItem[] = [];
  for (const agent of agents) {
    if (agent.hidden || hold.quiet.has(agent.id)) continue;
    if (scope !== null && agent.id !== scope) continue;
    const key = own && own.agentId === agent.id && own.key ? own.key : agent.id;
    const chat = chats[key];
    const messages = chat?.messages;
    let asks = 0;
    // A room's thread holds its other members' cards too: only this agent's.
    const mine = messages ? waitingCards(messages).filter((c) => c.m.agentId === agent.id) : [];
    // A chat read from the Mac this session is kept current by its events, and
    // is what the chat page beside this draws: every pending card in it waits
    // (a request, a login, a key, a question, a review). Only a chat from the
    // phone's cache is trimmed by the Mac's fresher count (`stillWaiting`), so
    // a card answered while the phone was away isn't offered again.
    for (const { m, card } of chat?.loaded ? mine : stillWaiting(mine, agent)) {
      cards.push({ kind: 'card', key: m.id, agent, message: m, offer: !!card.skill });
      if (!card.skill) asks++;
    }
    if (asks) continue;
    const failed = failedTurn(agent);
    const stuck =
      (failed !== null && failed.kind !== 'usage_limit') ||
      ((agent.pendingApprovals ?? 0) > 0 && agentNeedsYou(agent, hold)) ||
      agent.status.state === 'waiting';
    if (stuck) {
      open.push({
        kind: 'open',
        key: `open:${agent.id}`,
        agent,
        text: needsLine(agent, messages),
      });
    }
  }
  cards.sort(
    (a, b) => Number(a.offer) - Number(b.offer) || a.message.ts - b.message.ts
  );
  return [...cards, ...open];
}

/** A waiting item in one line, for the rows under the open card. */
export function needText(item: NeedItem): string {
  if (item.kind === 'open') return item.text;
  const approval = item.message.approval;
  return (approval && askingLine(approval)) || approval?.title || subtitle(item.agent);
}

/** What the Activity page's count says: what holds an agent up, never an offer. */
export function needsCount(items: readonly NeedItem[]): number {
  return items.filter((i) => i.kind === 'open' || !i.offer).length;
}

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/**
 * The teammates whose chats the team's pane reads once, in the background:
 * one waiting on you whose card isn't here yet, or one that did something
 * today (its finished turn is a line of its chat). A chat already read is
 * kept current by events and never read again.
 */
export function chatsToRead(agents: readonly Agent[], chats: Chats, now: number): string[] {
  return agents
    .filter(
      (a) =>
        !a.hidden &&
        !chats[a.id]?.loaded &&
        ((a.pendingApprovals ?? 0) > 0 || sameDay(a.lastActivityAt, now))
    )
    .map((a) => a.id);
}
