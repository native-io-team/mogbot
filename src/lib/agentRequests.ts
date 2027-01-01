/**
 * One agent's open cards as a group, and the line What's in flight's Needs
 * you row says for it. Pure, so the counts are tested.
 *
 * Counted only from what is known: the cards in each agent's loaded lines,
 * and the registry's `pendingApprovals` for cards older than the lines
 * loaded. Nothing is estimated.
 *
 * @module lib/agentRequests
 */

import { secretTitle } from './agentSecrets';
import type { Agent, AgentMessage } from './agents';

export interface RequestGroup {
  agent: Agent;
  /** Its cards this chat doesn't already show: pending, or kept to show what they resolved to. */
  cards: AgentMessage[];
  /** Pending, of those cards. */
  pending: number;
  /**
   * Pending cards the registry counts that aren't in its loaded lines (they
   * are further back in its chat). Answered there, never guessed at here.
   */
  older: number;
  /** Pending login cards (and secure input cards from before them). */
  logins: number;
}

const isPending = (m: AgentMessage) => m.approval?.status === 'pending';
/** A login: a login card (`request_login`), or a secure input card from before them. */
const isLogin = (m: AgentMessage) => Boolean(m.approval?.login || m.approval?.secret);

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Up to `max` names, then "…": the line under an agent's name. */
const list = (names: string[], max = 2) =>
  names.length > max ? `${names.slice(0, max).join(', ')}…` : names.join(', ');

/**
 * One agent's line in the panel: "4 logins: Slack bot token, Slack user
 * token…", the one request's own title, or "3 requests, 1 of them a login".
 * "Answered" once nothing is left.
 */
export function groupLine(group: RequestGroup): string {
  const open = group.pending + group.older;
  if (open === 0) return 'Answered';
  const pendingCards = group.cards.filter(isPending);
  if (group.older === 0 && group.logins === open) {
    const names = pendingCards.map((m) =>
      m.approval!.login ? m.approval!.login.title : secretTitle(m.approval!.secret!.name)
    );
    return `${count(open, 'login')}: ${list(names)}`;
  }
  if (open === 1 && pendingCards.length === 1) {
    const a = pendingCards[0].approval!;
    // What it does and why, in words, when the card says (`admin::summary_for`).
    return a.prompt?.question ?? a.summary ?? a.title;
  }
  if (group.logins === 0) return count(open, 'request');
  return `${count(open, 'request')}, ${group.logins} of them ${group.logins === 1 ? 'a login' : 'logins'}`;
}

/**
 * One agent's cards as a group, for a list that already holds them (What's
 * in flight): so its folded row says what the review panel's would.
 */
export function cardsGroup(agent: Agent, cards: AgentMessage[]): RequestGroup {
  const pending = cards.filter(isPending);
  return {
    agent,
    cards,
    pending: pending.length,
    older: Math.max(0, (agent.pendingApprovals ?? 0) - pending.length),
    logins: pending.filter(isLogin).length,
  };
}

/** When the newest of a group's open cards arrived; none open, undefined. */
export function newestCardAt(cards: AgentMessage[]): number | undefined {
  const open = cards.filter(isPending);
  return open.length > 0 ? Math.max(...open.map((m) => m.ts)) : undefined;
}
