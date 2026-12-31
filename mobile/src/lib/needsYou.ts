/**
 * What waits on you, for the Catch up tab: every card across every agent,
 * in one list. The phone's one place for it (the tab's badge counts these
 * rows, so the number matches the list; `lib/catchUpTab.ts` groups them by
 * agent); a tapped alert leads here.
 * Agents' rows only label theirs (docs/agents.md, "Needs you: one place per
 * surface").
 *
 * An item is one of:
 * - **ask**: a card still waiting that this phone can answer: an approval,
 *   a plan, "OK to go on?", a key, a login, a session's question. A short
 *   plain one the Mac marked low-risk is answered on its row (Deny · Allow,
 *   `answersInPlace`); the rest open in full first.
 * - **keep**: a task copy with changes, waiting on Keep or Discard.
 * - **stuck**: an agent that needs you with no card this phone has (a failed
 *   turn only you can fix, or a card its chat hasn't loaded yet).
 * - **mac**: a card only the Mac can answer (an import to review).
 * - **setup**: "Setting up your team" while it's open.
 *
 * A skill offer ("Save … as a skill?") is an ask marked `offer`: it never
 * blocks an agent, so it is listed after everything that does and never
 * counted (`waitingCount`), as the Mac's own count (`count_pending`), the
 * desk's bell and its badge leave it out. The headline says "And 1 offer
 * that can wait" instead.
 *
 * One import is one row: its stages (consent, playback, review) are cards of
 * one `connector.talkId`, and only the newest still waiting is listed and
 * counted, as the desk shows one card that replaces the last.
 *
 * Order: what blocks an agent first, then the rest; newest first within
 * each, so what just arrived is on top. Answered cards leave by themselves:
 * the list is rebuilt from the store on every change.
 *
 * Pure, so the rules are tested without a screen (`__tests__/needsYou.test.ts`).
 */

import { agentNeedsYou, setupHold } from '@shipstudio/companion-protocol';
import type { Agent, AgentMessage, Approval, TeamSetupView } from '@shipstudio/companion-protocol';
import { answerableHere, failedTurn } from './agents';
import { askAction, type AskAction } from './catchUp';
import { shows } from './teamSetup';

export type FeedKind = 'ask' | 'keep' | 'stuck' | 'mac' | 'setup';

export interface FeedItem {
  key: string;
  kind: FeedKind;
  agentId: string;
  /** The card (an ask, a review on the Mac) or the change card (a keep). */
  messageId?: string;
  /** When it started waiting. */
  ts: number;
  /** A skill offer: listed last, never counted. */
  offer?: true;
}

/** What blocks an agent, counted: every row but the offers. */
export function waitingCount(items: readonly FeedItem[]): number {
  return items.filter((i) => !i.offer).length;
}

/** The offers listed after what blocks. */
export function offerCount(items: readonly FeedItem[]): number {
  return items.filter((i) => i.offer).length;
}

type Chats = Record<string, { messages: AgentMessage[] } | undefined>;

/** Lower is more urgent: an agent blocked on you before anything that can wait. */
const TIER: Record<FeedKind, number> = { ask: 0, stuck: 1, keep: 2, setup: 3, mac: 4 };

const pendingCard = (m: AgentMessage) =>
  m.kind === 'approval' && m.approval?.status === 'pending' ? m.approval : null;

/** The change card a task copy's Keep / Discard lives on, while that copy is open. */
export function keepCard(agent: Agent, messages: AgentMessage[] | undefined) {
  const copy = agent.copy;
  if (!copy || !messages) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const c = messages[i].changes;
    if (c?.copy?.id === copy.id) return c.fileCount > 0 ? messages[i] : undefined;
  }
  return undefined;
}

/**
 * A chat's waiting cards, in order: only the newest stage of each import.
 * Kept per `messages` array, which the store replaces whenever the chat
 * changes, so a store change elsewhere (a draft, the link, another chat)
 * never rescans every loaded chat. The tab bar's badge reads this on every
 * store change.
 */
const cardsCache = new WeakMap<AgentMessage[], { m: AgentMessage; card: Approval }[]>();

/**
 * The cached cards the Mac still counts as waiting. A card that expired or
 * was answered while this phone was away stays "pending" in its cached chat,
 * and tapping it said "Already answered: Closed" (Julian, 2026-11-17). The
 * agent list is fresher than a chat, so its count wins: none waiting, none
 * shown; fewer than cached, the newest that many.
 */
export function stillWaiting<T extends { card: Approval }>(cards: T[], agent: Agent): T[] {
  const count = agent.pendingApprovals;
  // Skill offers aren't in the Mac's count (`count_pending`): they stay.
  const asks = cards.filter((c) => !c.card.skill);
  if (typeof count !== 'number' || asks.length <= count) return cards;
  const kept = new Set(count <= 0 ? [] : asks.slice(-count));
  return cards.filter((c) => c.card.skill || kept.has(c));
}

export function waitingCards(messages: AgentMessage[]): { m: AgentMessage; card: Approval }[] {
  const hit = cardsCache.get(messages);
  if (hit) return hit;
  // An import's newest waiting stage, per talk: the others aren't listed.
  const newestStage = new Map<string, string>();
  const pending: { m: AgentMessage; card: Approval }[] = [];
  for (const m of messages) {
    const card = pendingCard(m);
    if (!card) continue;
    pending.push({ m, card });
    const talk = card.connector?.talkId;
    if (talk) newestStage.set(talk, m.id);
  }
  const out = pending.filter(
    ({ m, card }) => !card.connector?.talkId || newestStage.get(card.connector.talkId) === m.id
  );
  cardsCache.set(messages, out);
  return out;
}

/** The last answer, for the same inputs: the badge, the landing and the tab ask in turn. */
let last: {
  args: [Agent[], Chats, TeamSetupView | null | undefined, boolean];
  items: FeedItem[];
} | null = null;

export function feedItems(
  agents: Agent[],
  chats: Chats,
  setup: TeamSetupView | null | undefined,
  reviewHere = false
): FeedItem[] {
  if (
    last &&
    last.args[0] === agents &&
    last.args[1] === chats &&
    last.args[2] === setup &&
    last.args[3] === reviewHere
  ) {
    return last.items;
  }
  const items = buildFeed(agents, chats, setup, reviewHere);
  last = { args: [agents, chats, setup, reviewHere], items };
  return items;
}

function buildFeed(
  agents: Agent[],
  chats: Chats,
  setup: TeamSetupView | null | undefined,
  reviewHere: boolean
): FeedItem[] {
  const hold = setupHold(setup);
  const visible = agents.filter((a) => !a.hidden && !hold.quiet.has(a.id));
  const items: FeedItem[] = [];
  const chief = visible.find((a) => a.isMain);
  if (chief && shows(setup) && !setup.complete) {
    items.push({ key: 'setup', kind: 'setup', agentId: chief.id, ts: 0 });
  }
  for (const agent of visible) {
    const messages = chats[agent.id]?.messages;
    let asks = 0;
    for (const { m, card } of messages ? stillWaiting(waitingCards(messages), agent) : []) {
      const here = answerableHere(card, reviewHere);
      items.push({
        key: `${here ? 'ask' : 'mac'}:${m.id}`,
        kind: here ? 'ask' : 'mac',
        agentId: agent.id,
        messageId: m.id,
        ts: m.ts,
        ...(card.skill ? { offer: true as const } : {}),
      });
      // An offer doesn't hold the agent: whether it is stuck is still asked below.
      if (!card.skill) asks++;
    }
    // Keep / Discard waits once the turn is over; mid-turn the copy is still changing.
    const keep = agent.status.state === 'idle' ? keepCard(agent, messages) : undefined;
    if (keep) {
      items.push({
        key: `keep:${keep.id}`,
        kind: 'keep',
        agentId: agent.id,
        messageId: keep.id,
        ts: keep.ts,
      });
    }
    if (asks) continue;
    const failed = failedTurn(agent);
    const stuck =
      (failed !== null && failed.kind !== 'usage_limit') ||
      // Counted as waiting, but this phone hasn't loaded the card (yet).
      ((agent.pendingApprovals ?? 0) > 0 && agentNeedsYou(agent, hold)) ||
      agent.status.state === 'waiting';
    if (stuck) {
      items.push({
        key: `stuck:${agent.id}`,
        kind: 'stuck',
        agentId: agent.id,
        ts: agent.lastActivityAt,
      });
    }
  }
  return items.sort(
    (a, b) =>
      Number(!!a.offer) - Number(!!b.offer) ||
      TIER[a.kind] - TIER[b.kind] ||
      b.ts - a.ts ||
      a.key.localeCompare(b.key)
  );
}

/** How a row is answered: right there (Deny · Allow), or by opening it. */
export type RowAction = AskAction | { kind: 'open'; label: string };

export function rowAction(item: FeedItem, card: AgentMessage | undefined): RowAction {
  switch (item.kind) {
    case 'ask':
      return askAction(card);
    case 'keep':
      return { kind: 'open', label: 'Review changes' };
    case 'setup':
      return { kind: 'open', label: 'Continue' };
    case 'mac':
      return { kind: 'open', label: 'Open' };
    case 'stuck':
      return { kind: 'open', label: 'Open chat' };
  }
}

/**
 * Whether a card's whole content fits on its row (and on a notification):
 * a short detail, no list longer than a few items. A longer one opens in
 * full first, so nobody allows what they couldn't read.
 */
export const FITS_CHARS = 160;
export const FITS_LINES = 3;
export const FITS_STEPS = 3;

export function fitsWhole(message: AgentMessage | undefined): boolean {
  const a = message?.approval;
  if (!a) return false;
  if (a.plan) {
    const words = a.plan.actions.reduce((n, x) => n + x.summary.length + (x.text?.length ?? 0), 0);
    return a.plan.actions.length <= FITS_STEPS && words <= FITS_CHARS;
  }
  const text = (a.summary?.trim() || a.detail || '').trim();
  return text.length <= FITS_CHARS && text.split('\n').length <= FITS_LINES;
}

/**
 * Allow is risky, as the Mac decided it (`approval.risk`, from Bold's floor:
 * deleting for good, money, credentials, `sudo`, pushing, publishing,
 * sending, system files). Shown with the danger icon, and its Allow in the
 * danger style. Never worked out on the phone from a command's text.
 */
export const highRisk = (a: Approval | undefined): boolean => a?.risk === 'high';

/**
 * Whether a card may be answered without opening it: on its Catch up row,
 * or from a Lock Screen notification. Only what the Mac marked low-risk,
 * and only when the whole of it fits. A risky card, or one the Mac didn't
 * classify (an older Mac, a card from before it did), opens in full first.
 */
export function answersInPlace(message: AgentMessage | undefined): boolean {
  return message?.approval?.risk === 'low' && fitsWhole(message);
}
