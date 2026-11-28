/**
 * The Chief's decisions, one at a time (`agents/chief_decisions.rs`; mocks
 * 121-chief-flow-*): a quiet "1 of 3", the Chief's plain words, the real
 * pictures, then one card "Chief needs a choice · for <agent>" with its pick
 * first, selected and marked, and why. A pick, or the user's own words, go to that agent; the Chief's
 * chat says "Sent to <agent>". Not now parks one and sends nothing.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, msg, overview } from './agents';

const shot = (name: string, size: number) => ({
  name,
  path: `attachments/m-att1/${name}`,
  mime: 'image/jpeg',
  size,
});

const picture = (name: string, size: number, caption: string) => ({
  kind: 'image',
  summary: caption,
  caption,
  file: shot(name, size),
});

const choices = (
  owner: { id: string; name: string },
  decision: string,
  question: string,
  options: Record<string, unknown>[]
) => ({
  kind: 'choices',
  summary: question,
  question,
  owner: owner.id,
  ownerName: owner.name,
  decision,
  options,
});

const NATIVE = { id: 'native', name: 'Native App' };
const ACME = { id: 'acme', name: 'Acme Site' };
const LEAD = { id: 'leadgen', name: 'Lead Gen' };

const card = (
  id: string,
  text: string,
  minutesAgo: number,
  items: Record<string, unknown>[],
  attachments: Record<string, unknown>[] = []
) => msg('agent', text, minutesAgo, { id, blocks: { v: 1, intro: text, items }, attachments });

const sent = (owner: { id: string; name: string }, words: string, minutesAgo: number) =>
  msg('note', `Sent to ${owner.name}: “${words}”`, minutesAgo, { peer: owner });

const STAGING = card(
  'card1',
  'Where should the staging site live? Vercel is the simplest for Native App. It already runs there, and each push gives you a preview link you can open from your phone.',
  9,
  [
    choices(NATIVE, 'd1', 'Where should the staging site live?', [
      {
        label: 'Vercel',
        reply: 'Vercel',
        description: 'Example: each push gives you a preview link on your phone.',
        why: 'Native App already runs there.',
        recommended: true,
      },
      {
        label: 'Netlify',
        reply: 'Netlify',
        description: 'Example: works, but needs a second login and setup.',
      },
    ]),
  ]
);

const WHICH_FIRST = card(
  'card2',
  'Three fixes from tonight, each with what it looks like now. Which first?',
  7,
  [
    picture('Pricing on mobile.jpg', 40_266, 'A · Pricing at Wide (#89)'),
    picture('Footer links.jpg', 36_471, 'B · Footer links (#94)'),
    picture('Hero at phone width.jpg', 36_047, 'C · Hero crop (#101)'),
    choices(ACME, 'd2', 'Which fix first?', [
      {
        label: 'A · Pricing at Wide',
        reply: 'Start with the pricing cards at Wide.',
        description: 'Example: the three plans sit side by side again.',
        why: 'It is the page clients open first.',
        recommended: true,
      },
      {
        label: 'B · Footer links',
        reply: 'Start with the footer links.',
        description: 'Example: the two dead links go to the new pages.',
      },
      {
        label: 'C · Hero crop',
        reply: 'Start with the hero crop.',
        description: 'Example: the photo keeps its faces at phone width.',
      },
    ]),
  ],
  [
    shot('Pricing on mobile.jpg', 40_266),
    shot('Footer links.jpg', 36_471),
    shot('Hero at phone width.jpg', 36_047),
  ]
);

const FOLLOW_UP = card(
  'card3',
  'What should Lead Gen say in the follow-up? You can tap one, or type your own. Your own words go to Lead Gen exactly as you wrote them.',
  4,
  [
    choices(LEAD, 'd3', 'What should the follow-up say?', [
      {
        label: 'Keep it short',
        reply: 'Keep it short.',
        description: 'Example: two lines, one question at the end.',
        why: 'Their last two replies were one line.',
        recommended: true,
      },
      {
        label: 'Mention a case study',
        reply: 'Mention a case study.',
        description: 'Example: one line about a client they already know.',
      },
    ]),
  ]
);

const TYPED = 'Lead with Globex, mention their June launch';

function chiefChat(state: 'flow' | 'first' | 'answered' | 'repeat') {
  if (state === 'answered' || state === 'repeat') {
    const base = [
      msg('user', 'What needs me today?', 3000),
      msg('note', '1 of 3', 2999),
      STAGING,
      msg('user', 'Vercel', 2998, { answers: 'card1' }),
      sent(NATIVE, 'Vercel', 2998),
      msg('user', 'What is open for Native App?', 4),
    ];
    return state === 'answered'
      ? base
      : [...base, msg('note', 'Already answered: Vercel (2 days ago, in Chief of Staff)', 3)];
  }
  if (state === 'first') {
    return [msg('user', 'What needs me today?', 11), msg('note', '1 of 3', 10), STAGING];
  }
  return [
    msg('user', 'What needs me today?', 11),
    msg('note', '1 of 3', 10),
    STAGING,
    msg('user', 'Vercel', 8, { answers: 'card1' }),
    sent(NATIVE, 'Vercel', 8),
    msg('note', '2 of 3', 7),
    WHICH_FIRST,
    // Not now on 2 of 3: parked, still open, nothing sent.
    msg('note', '3 of 3', 5),
    FOLLOW_UP,
    msg('user', TYPED, 2, { answers: 'card3' }),
    sent(LEAD, TYPED, 2),
  ];
}

function scenario(
  id: string,
  title: string,
  looksRightWhen: string,
  state: 'flow' | 'first' | 'answered' | 'repeat',
  extra: Partial<Scenario> = {}
): Scenario {
  const chief = chiefChat(state);
  return {
    id,
    title,
    looksRightWhen,
    openSelector: AGENTS_TAB,
    requires: '.agent-chief-choice__eyebrow',
    commands: {
      agents_overview: overview(),
      agents_messages: (args: Record<string, unknown>) =>
        String(args.agentId) === 'chief' ? chief : [],
      agents_decision_later: true,
    },
    ...extra,
  };
}

export const agentsChiefFlowScenarios: Scenario[] = [
  scenario(
    'agents-chief-flow',
    'Agents — the Chief’s decisions, one at a time',
    'The Chief’s chat: a quiet “1 of 3”, the Chief’s words, then a card headed “CHIEF NEEDS A CHOICE · FOR NATIVE APP” and its question, shown answered (Vercel ticked), no “Vercel” bubble; a quiet line “Sent to Native App: “Vercel””. Then “2 of 3”, the words, three pictures with their captions, and an open card “CHIEF NEEDS A CHOICE · FOR ACME SITE”, “Pick one. Chief’s pick is first.”, radio rows with A first, selected, marked “Chief’s pick”, its example and its why, B and C under it, the “Other: type your own answer” field last, then a quiet Not now and a neutral Choose at the right. Then “3 of 3” for Lead Gen, its card ticked with the user’s own words, their bubble, and “Sent to Lead Gen: …”. The typed answer keeps the user’s bubble above its Sent line; a tapped one (Vercel) shows only the Sent line. The three pictures are the same height, each a real page, their captions on one line. No accent fills; both themes legible.',
    'flow',
    // Tall, so every item is in one picture, as in the mock.
    { viewport: { width: 1280, height: 2300 } }
  ),
  scenario(
    'agents-chief-flow-first',
    'Agents — the Chief’s first queued decision, open',
    'Only “1 of 3” and the first card, open: “CHIEF NEEDS A CHOICE · FOR NATIVE APP”, the question, “Pick one. Chief’s pick is first.”, Vercel first and selected with “Chief’s pick”, its example and why, Netlify, the Other field last, a quiet Not now and a neutral Choose at the right.',
    'first'
  ),
  scenario(
    'agents-chief-flow-parked',
    'Agents — Not now on the Chief’s question',
    'The first card after Not now: still open (its options still selectable), a quiet “Parked” where Not now was, Choose beside it. Nothing was sent: no user bubble, no Sent line.',
    'first',
    { steps: [{ click: '.agent-chief-choice__actions button', text: 'Not now' }] }
  ),
  scenario(
    'agents-answered-before',
    'Agents — a question answered days ago, nothing repeated',
    'The Chief’s chat: the staging card answered (Vercel ticked), the quiet Sent line, then the user’s next message. No second card.',
    'answered'
  ),
  scenario(
    'agents-answered-line',
    'Agents — a repeat refused, one quiet line',
    'The same chat, then one quiet note line: “Already answered: Vercel (2 days ago, in Chief of Staff)”. No new card; the line is the same weight as “Sent to …”.',
    'repeat'
  ),
];
