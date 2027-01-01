/**
 * Needs you: every card waiting on the user, in one queue, one at a time
 * (`components/agents/NeedsYouQueue.tsx`). Pure so the order is tested.
 *
 * A card belongs to a job: the conversation it was raised in (or the room).
 * Jobs that hold a go-live / plan card come first (one yes covers many
 * steps), then a job whose agent is stopped on it right now (a fresh card
 * someone waits on never sits under days-old ones: 17 Dec 2026, two live
 * cards buried under 90), then the rest, oldest first; inside a job its plan
 * card leads, then its cards oldest first. So eight cards from three jobs
 * read as three jobs.
 *
 * @module lib/needsYouQueue
 */

import type { Agent, AgentMessage } from './agents';

export interface QueueItem {
  /** The card's message id. */
  key: string;
  agent: Agent;
  message: AgentMessage;
  ts: number;
  /** The job it belongs to: `<agent>:<conversation>` or `room:<id>`. */
  job: string;
}

export interface QueueJob {
  key: string;
  agent: Agent;
  /** The user's own ask that started it, in a few words; absent when unknown. */
  title?: string;
  items: QueueItem[];
}

/** One agent's waiting cards, as the team summary groups them. */
export interface CardGroup {
  agent: Agent;
  approvals: AgentMessage[];
}

const isPlan = (m: AgentMessage) => Boolean(m.approval?.plan);

export function jobKey(m: AgentMessage): string {
  return m.room ? `room:${m.room}` : `${m.agentId}:${m.conversation ?? ''}`;
}

/**
 * The cards waiting in rooms (read from each room's thread, by the agent that
 * asked) added to that agent's group, each once, oldest first. A request made
 * in a room isn't in the agent's own chat.
 */
export function withRoomCards<G extends CardGroup>(
  groups: G[],
  roomCards: Map<string, AgentMessage[]>
): G[] {
  return groups.map((g) => {
    const cards = roomCards.get(g.agent.id);
    if (!cards?.length) return g;
    const known = new Set(g.approvals.map((m) => m.id));
    const approvals = [...g.approvals, ...cards.filter((m) => !known.has(m.id))].sort(
      (a, b) => a.ts - b.ts
    );
    return { ...g, approvals };
  });
}

/** A line cut to `max` characters, at a word where it can be. */
export function cut(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  const head = one.slice(0, max - 1);
  const space = head.lastIndexOf(' ');
  return `${(space > max / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

/**
 * What a card asks for, in a few words: the plan's first action ("Push the
 * homepage branch +1 more"), else the card's own summary up to its reason,
 * else its title.
 */
export function cardTitle(m: AgentMessage): string {
  const a = m.approval;
  if (!a) return '';
  const first = (s: string | undefined) =>
    (s ?? '')
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  if (a.plan?.actions.length) {
    const more = a.plan.actions.length - 1;
    const what = cut(first(a.plan.actions[0].summary), 64);
    return more > 0 ? `${what} +${more} more` : what;
  }
  const said = first(a.summary).replace(/^\d+[.)]\s+/, '');
  if (said && !/^[{[]/.test(said)) {
    const action = said.split(' — ')[0].trim();
    return cut(action || said, 72);
  }
  return a.title;
}

/**
 * The user's own ask behind a job: their last message in that conversation
 * before its first card, cut to a few words. Unknown (not loaded, a room, an
 * agent's own routine) is `undefined`, never guessed.
 */
export function jobTitle(lines: readonly AgentMessage[] | undefined, first: AgentMessage) {
  if (!lines || first.room) return undefined;
  const conversation = first.conversation ?? '';
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i];
    if (m.ts > first.ts || m.kind !== 'user' || (m.conversation ?? '') !== conversation) continue;
    const said = m.text.trim();
    return said ? cut(said, 60) : undefined;
  }
  return undefined;
}

/**
 * Every waiting card as one queue, grouped by job (see the module comment).
 * `held` is request ids another surface owns (the setup checklist's logins).
 */
export function queueJobs(
  groups: readonly CardGroup[],
  lines: Record<string, readonly AgentMessage[] | undefined>,
  held: ReadonlySet<string> = new Set()
): QueueJob[] {
  const jobs = new Map<string, QueueJob>();
  const seen = new Set<string>();
  for (const g of groups) {
    for (const m of g.approvals) {
      const a = m.approval;
      if (a?.status !== 'pending' || held.has(a.requestId) || seen.has(m.id)) continue;
      seen.add(m.id);
      const key = jobKey(m);
      const job = jobs.get(key) ?? { key, agent: g.agent, items: [] };
      job.items.push({ key: m.id, agent: g.agent, message: m, ts: m.ts, job: key });
      jobs.set(key, job);
    }
  }
  const out = [...jobs.values()];
  for (const job of out) {
    job.items.sort((a, b) => Number(isPlan(b.message)) - Number(isPlan(a.message)) || a.ts - b.ts);
    const oldest = job.items.reduce((a, b) => (b.ts < a.ts ? b : a));
    job.title = jobTitle(lines[job.agent.id], oldest.message);
  }
  // The job holding a waiting agent's newest card is the one its turn is stopped on.
  const newest = new Map<string, QueueItem>();
  for (const i of out.flatMap((j) => j.items)) {
    const was = newest.get(i.agent.id);
    if (!was || i.ts > was.ts) newest.set(i.agent.id, i);
  }
  const live = (j: QueueJob) =>
    j.agent.status?.state === 'waiting' && newest.get(j.agent.id)?.job === j.key;
  const hasPlan = (j: QueueJob) => j.items.some((i) => isPlan(i.message));
  const oldest = (j: QueueJob) => Math.min(...j.items.map((i) => i.ts));
  return out.sort(
    (a, b) =>
      Number(hasPlan(b)) - Number(hasPlan(a)) ||
      Number(live(b)) - Number(live(a)) ||
      oldest(a) - oldest(b)
  );
}

/** The queue in the order it is gone through, with what was skipped at the back. */
export function queueOrder(jobs: readonly QueueJob[], skipped: readonly string[]): QueueItem[] {
  const all = jobs.flatMap((j) => j.items);
  const at = new Map(skipped.map((k, i) => [k, i]));
  return [
    ...all.filter((i) => !at.has(i.key)),
    ...all.filter((i) => at.has(i.key)).sort((a, b) => at.get(a.key)! - at.get(b.key)!),
  ];
}

/** "7 things from 3 jobs", "1 thing". */
export function queueLine(jobs: readonly QueueJob[]): string {
  const things = jobs.reduce((n, j) => n + j.items.length, 0);
  const what = `${things} ${things === 1 ? 'thing' : 'things'}`;
  return jobs.length > 1 ? `${what} from ${jobs.length} jobs` : what;
}

/** The chat's one line for its waiting cards: "Waiting on you: Push … and 2 more". */
export function waitingLine(cards: readonly AgentMessage[]): string {
  if (cards.length === 0) return '';
  const first = cards.find(isPlan) ?? cards[0];
  const more = cards.length - 1;
  return `Waiting on you: ${cardTitle(first)}${more > 0 ? ` and ${more} more` : ''}`;
}
