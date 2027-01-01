/**
 * Everything at once. Each Agents feature has its own scenario; these put the
 * ones that can coexist on one screen — an import going,
 * another agent's request, a nearly full conversation, a key in the draft —
 * so what's checked is whether they still read as one product: cards in the
 * conversation, one stack of bars above the composer, the header identity only.
 *
 * Also the per-agent palette: the commands that exist only with an agent
 * selected (Start fresh, Stop…), which the default-context palette
 * sweep never reaches.
 */

import type { Scenario } from '../types';
import {
  ACME_FULL,
  REVIEW,
  REVIEW_CARD,
  REVIEW_CHAT,
  TEAM,
  gateWith,
  messagesFor,
  overview,
} from './agents';

/** The Chief: its conversation 87% full, a review waiting. */
const chiefTeam = () =>
  overview(
    TEAM.map((a) =>
      a.id === 'chief'
        ? {
            ...a,
            ...ACME_FULL,
            pendingApprovals: 1,
          }
        : a
    )
  );

const chiefCommands = () => ({
  agents_overview: chiefTeam(),
  agents_messages: (args: Record<string, unknown>) =>
    args.agentId === 'chief' ? [...REVIEW_CHAT, REVIEW_CARD()] : messagesFor(args),
  agents_import_talk: gateWith({ state: 'review' }),
  agents_import_review_current: REVIEW,
  pty_session_attach: { buffer: [], pid: 1, alive: true, exitCode: null, endOffset: 0 },
  pty_session_detach: null,
  pty_session_resize: null,
  pty_session_write: null,
  pty_session_set_paused: null,
});

export const agentsStackScenarios: Scenario[] = [
  {
    id: 'agents-stack-chief-free',
    title: 'Agents — everything at once in the Chief’s chat, not driven',
    looksRightWhen:
      'The header identity only, the review card, then the quiet centred nudge “This conversation is getting long…” with its Start fresh link, wrapping rather than cut. Two bars above the composer: the import’s, then “Lead Gen needs your OK” with Review.',
    command: 'agents.open',
    requires: '.agent-fresh-hint',
    commands: chiefCommands(),
  },
];
