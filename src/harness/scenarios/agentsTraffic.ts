/**
 * Agent traffic in your chat (1.1.3, Designer's spec-agent-traffic.md): a
 * turn that answers only another agent keeps its reply as a line to that
 * agent (`sent_to_agent` with `answer`, `runner::as_answer`), folded as
 * "Replied to <agent>" under the agent's message; a routine with nothing new
 * posts nothing. `-before` is the same chat as an older Mac wrote it: the
 * reply a plain bubble to you, the routine's "Checked · nothing new" line.
 *
 * In Acme Site's chat: the Chief's own chat folds all agent traffic into one
 * "N agents reported" row (agentsChiefVoice.ts), so "Replied to" is shown
 * where it still is the design, in any other agent's chat.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, msg, overview } from './agents';

const LEAD = { id: 'leadgen', name: 'Lead Gen' };
const ASK = 'Draft intros for the 12 leads from Native OS. Don’t send anything yet.';
const FROM_LEAD =
  'Two of the 12 (Globex and Initech) already have a thread with you from last month. Skip them, or write to them again?';
const REPLY = 'Globex and Initech are already in a thread. Skip them.';
const LONG_REPLY =
  'Skip Globex and Initech: they’re already in a thread from last month, and a second intro would read as a mass mail.\n\nFor the other ten, keep it to three lines, name the page of theirs you looked at, and end on one question.\n\nDrafts only; nothing goes out until Robin says so.';

/** The reply as the Mac now keeps it, or as an older one did (a bubble to you). */
const reply = (after: boolean, text: string, minutesAgo: number) =>
  after
    ? msg('sent_to_agent', text, minutesAgo, { peer: LEAD, answer: true })
    : msg('agent', text, minutesAgo);

const replied = (after: boolean) => [
  msg('user', ASK, 6),
  msg('from_agent', FROM_LEAD, 5, { peer: LEAD }),
  reply(after, REPLY, 5),
];

const longReply = () => [
  msg('user', ASK, 6),
  msg('from_agent', FROM_LEAD, 5, { peer: LEAD }),
  reply(true, LONG_REPLY, 5),
];

/** The user and Lead Gen in one turn: the reply is the user's; Lead Gen got its own. */
const batch = (after: boolean) => [
  msg('user', ASK, 6),
  msg('from_agent', FROM_LEAD, 5, { peer: LEAD }),
  after
    ? msg('sent_to_agent', 'Skip Globex and Initech, they’re in a thread.', 5, {
        peer: LEAD,
        answer: true,
      })
    : msg('agent', 'Skip Globex and Initech, they’re in a thread.', 5),
  msg('agent', 'I’ve told Lead Gen. 10 intros are waiting for your OK.', 4),
];

const withCard = (after: boolean) => [
  ...replied(after),
  msg('approval', '', 4, {
    approval: {
      requestId: 'traffic-send',
      title: 'Send 10 intros?',
      detail: 'Lead Gen sends them at 9:00 am. Nothing goes out until you allow it.',
      status: 'pending',
    },
  }),
];

/** A routine with nothing new: an older Mac left a quiet line; now nothing. */
const nothingNew = (after: boolean) => [
  msg('user', ASK, 70),
  msg('agent', 'Drafted all 10. They’re in Lead Gen’s chat for your OK.', 68),
  msg('check_in', 'Sweep the inbox for replies', 6, {
    checkIn: { id: 'sweep', note: 'Sweep the inbox for replies', repeats: true },
  }),
  ...(after ? [] : [msg('note', 'Checked · nothing new', 5)]),
];

const scene = (
  id: string,
  title: string,
  looksRightWhen: string,
  chat: Record<string, unknown>[],
  extra: Partial<Scenario> = {}
): Scenario => ({
  id,
  title,
  looksRightWhen,
  openSelector: AGENTS_TAB,
  requires: '.agent-chat__header',
  commands: {
    agents_overview: overview(),
    agents_messages: (args: Record<string, unknown>) =>
      args.agentId === 'acme' ? chat.map((m) => ({ ...m, agentId: 'acme' })) : [],
  },
  ...extra,
  steps: [{ click: '[data-agent-id="acme"]' }, { wait: 300 }, ...(extra.steps ?? [])],
});

const BEFORE =
  'Without this change (an older Mac wrote this chat): nothing here is the new design.';

export const agentsTrafficScenarios: Scenario[] = [
  scene(
    'agents-traffic-replied-before',
    'Agents — Acme Site answers Lead Gen only (before)',
    `${BEFORE} Your request, “Message from Lead Gen”, then Acme Site’s answer to Lead Gen as a bubble to you: “Globex and Initech are already in a thread. Skip them.”`,
    replied(false)
  ),
  scene(
    'agents-traffic-replied',
    'Agents — Acme Site answers Lead Gen only: Replied to Lead Gen',
    'Your request, then “Message from Lead Gen” and under it a small centred pill “› Replied to Lead Gen”. No bubble from Acme Site: the answer was for Lead Gen.',
    replied(true)
  ),
  scene(
    'agents-traffic-replied-open',
    'Agents — Replied to Lead Gen, opened',
    'The pill’s chevron points down and the answer shows under it as a quiet line with a rule on its left, smaller and greyer than a bubble, no panel: “Globex and Initech are already in a thread. Skip them.”',
    replied(true),
    { steps: [{ click: '.agent-peer[data-answer] .agent-peer__toggle' }, { wait: 400 }] }
  ),
  scene(
    'agents-traffic-replied-long',
    'Agents — Replied to Lead Gen, a long answer opened',
    'Opened, the answer shows its first two lines and then “Show more”.',
    longReply(),
    { steps: [{ click: '.agent-peer[data-answer] .agent-peer__toggle' }, { wait: 400 }] }
  ),
  scene(
    'agents-traffic-batch-before',
    'Agents — you and Lead Gen in one turn (before)',
    `${BEFORE} Two Acme Site bubbles: the answer meant for Lead Gen, then the one meant for you.`,
    batch(false)
  ),
  scene(
    'agents-traffic-batch',
    'Agents — you and Lead Gen in one turn',
    '“Message from Lead Gen”, then the pill “Replied to Lead Gen”, then one Acme Site bubble for you: “I’ve told Lead Gen. 10 intros are waiting for your OK.”',
    batch(true)
  ),
  scene(
    'agents-traffic-card-before',
    'Agents — a reply to Lead Gen and a card for you (before)',
    `${BEFORE} The answer to Lead Gen as a bubble, then the “Send 10 intros?” card.`,
    withCard(false)
  ),
  scene(
    'agents-traffic-card',
    'Agents — a reply to Lead Gen and a card for you',
    '“Replied to Lead Gen” as a pill, then the “Send 10 intros?” card in full with Deny and a neutral Allow (never the accent).',
    withCard(true)
  ),
  scene(
    'agents-traffic-nothing-new-before',
    'Agents — a routine with nothing new (before)',
    `${BEFORE} The routine’s line, then a quiet “Checked · nothing new” under it.`,
    nothingNew(false)
  ),
  scene(
    'agents-traffic-nothing-new',
    'Agents — a routine with nothing new',
    'The routine’s line, and nothing after it: no “Checked · nothing new”. (Its history in the routine’s popover says “Nothing new”.)',
    nothingNew(true)
  ),
];
