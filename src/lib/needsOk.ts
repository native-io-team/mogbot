import type { AgentMessage } from './agents';

/**
 * The cards in a chat that wait on the user, as the app counts them
 * (`count_pending` in store.rs): pending, and not a "Save … as a skill?"
 * offer, which says nothing waits on it. The app's own count
 * (`pendingApprovals`) has the last word: when it says none, nothing waits,
 * however old a card the loaded history still shows as pending.
 */
export function cardsWaitingOnYou(
  messages: readonly AgentMessage[],
  pendingApprovals: number
): AgentMessage[] {
  if (pendingApprovals <= 0) return [];
  return messages.filter((m) => m.approval?.status === 'pending' && !m.approval.skill);
}
