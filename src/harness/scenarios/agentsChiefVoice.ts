/**
 * The Chief as the one voice (the 120 mocks, designs/chief-one-voice): in
 * the Chief's chat every line between agents since your last message is one
 * "5 agents reported" row (stacked keys, a count, a chevron; opened, a line
 * per agent with what it reported), finished work is a short FINISHED card
 * with Open, and a question is the choice card: "CHIEF NEEDS A CHOICE", the
 * pick first and selected, an example under each option, Other last, Not now
 * and Choose. Each scene also comes at 400 px (`-narrow`).
 */

import type { Scenario, ScenarioStep } from '../types';
import { agent, AGENTS_TAB, msg, overview, TEAM } from './agents';

const LEAD = { id: 'leadgen', name: 'Lead Gen' };
const MAIL = { id: 'mail', name: 'Mail' };
const SCOUT = { id: 'scout', name: 'Scout' };
const DESIGN = { id: 'design', name: 'Design' };
const BUILDER = { id: 'builder', name: 'Builder' };

const ROSTER = [
  ...TEAM,
  agent('mail', 'Mail', { shape: 3, color: 'amber', role: 'Reads and sorts the inbox.' }),
  agent('scout', 'Scout', { shape: 5, color: 'blue', role: 'Finds agencies to talk to.' }),
  agent('design', 'Design', { shape: 6, color: 'red', role: 'Specs and mocks.' }),
  agent('builder', 'Builder', { shape: 7, color: 'orange', role: 'Builds the app.' }),
];

const ASK = 'Get the Lead Gen intros ready and check the calendar.';

/**
 * Five reports. Scout's has no `summary` (an older Mac): its first sentence
 * stands in, cut near 40 characters.
 */
const REPORTS = (minutesAgo: number) => [
  msg('sent_to_agent', 'Draft intros for the 12 leads. Don’t send anything yet.', minutesAgo + 1, {
    peer: LEAD,
  }),
  msg(
    'from_agent',
    'Drafted 10 intros. Skipped Globex and Initech: they’re already in a thread.',
    minutesAgo,
    {
      peer: LEAD,
      summary: 'Drafted 10 intros, 2 skipped',
    }
  ),
  msg('from_agent', 'Three replies came in overnight, none urgent.', minutesAgo, {
    peer: MAIL,
    summary: '3 replies in',
  }),
  msg('from_agent', 'Found 30 agencies.', minutesAgo, { peer: SCOUT }),
  msg('from_agent', 'The specs for the pricing page are ready for your review.', minutesAgo, {
    peer: DESIGN,
    summary: 'Specs ready for review',
  }),
  msg('from_agent', 'Build 43 passed every check.', minutesAgo, {
    peer: BUILDER,
    summary: 'Build passed',
  }),
];

const FINISHED = msg('agent', 'The Lead Gen intros are ready.', 1, {
  id: 'finished1',
  result: {
    id: 'res-intros',
    version: 1,
    title: 'Lead Gen intros are ready',
    summary: '10 drafted, 2 skipped: Globex and Initech are already in a thread.',
  },
});

const CHOICE = msg('agent', '', 1, {
  id: 'choice1',
  blocks: {
    v: 1,
    items: [
      {
        kind: 'choices',
        summary: 'When should the 10 intros go out?',
        question: 'When should the 10 intros go out?',
        decision: 'd-intros',
        // Out of order on purpose: the pick is drawn first whatever order arrives.
        options: [
          {
            label: 'Hold until Monday',
            reply: 'Hold the intros until Monday.',
            example: 'Sent Monday at 9:00 am, after the weekend.',
          },
          {
            label: '9:00 am their time',
            reply: 'Send the intros at 9:00 am their time.',
            example: 'Globex gets it Tuesday at 9:00 am, their morning.',
            recommended: true,
          },
          {
            label: 'Tomorrow at 3 pm',
            reply: 'Send the intros tomorrow at 3 pm.',
            example: 'Sent tomorrow afternoon, your time.',
          },
        ],
      },
    ],
  },
});

type State = 'busy' | 'choice' | 'open';

function chiefChat(state: State) {
  const head = [msg('user', ASK, 12), ...REPORTS(6)];
  if (state === 'busy') return [...head, FINISHED];
  if (state === 'choice') return [...head, CHOICE];
  return head;
}

const scene = (
  id: string,
  title: string,
  looksRightWhen: string,
  state: State,
  requires: string,
  steps: ScenarioStep[] = []
): Scenario => ({
  id: `agents-chief-voice-${id}`,
  title: `Agents — the Chief as one voice: ${title}`,
  looksRightWhen,
  openSelector: AGENTS_TAB,
  requires,
  steps: [{ click: '[data-agent-id="chief"]' }, { wait: 300 }, ...steps],
  commands: {
    agents_overview: overview(ROSTER),
    agents_messages: (args: Record<string, unknown>) =>
      String(args.agentId) === 'chief' ? chiefChat(state) : [],
    agents_decision_later: true,
    // Choose sends your message, as the composer does.
    agents_send: (args: Record<string, unknown>) => ({
      ...msg('user', String(args.text), 0, { answers: 'choice1' }),
      ts: Date.now(),
    }),
  },
});

const ROW =
  'under your message one centred pill: five small keys overlapping (teal, amber, blue, red, orange), “5 agents reported” and a chevron pointing right. No “Messaged Lead Gen” or “Message from …” rows.';

const WIDE: Scenario[] = [
  scene(
    'busy',
    'a busy hour, five reports and finished work',
    `The Chief’s chat: your message, then ${ROW} Under it a card, left-aligned on the Chief’s side: “FINISHED” small and grey in capitals, “Lead Gen intros are ready” in bold, “10 drafted, 2 skipped: Globex and Initech are already in a thread.” and an outlined Open at its lower right.`,
    'busy',
    '.agent-finished'
  ),
  scene(
    'finished-open',
    'Open on the finished card',
    'After Open the short card is the whole result card in its place: its title, “Finished”, the summary, and Ask for changes. The reports pill stays above it.',
    'busy',
    '.agent-result',
    [{ click: '.agent-finished__actions button', text: 'Open' }, { wait: 300 }]
  ),
  scene(
    'choice',
    'a choice, the Chief’s pick first',
    `Your message, ${ROW} Then a card: “CHIEF NEEDS A CHOICE” small and grey in capitals, “When should the 10 intros go out?” in bold, “Pick one. Chief’s pick is first.”, then four rows with a round radio each: “9:00 am their time” first (though it came second), its radio filled and its row’s border darker, a small grey “Chief’s pick” chip beside it and “Example: Globex gets it Tuesday at 9:00 am, their morning.” under it; “Hold until Monday” and “Tomorrow at 3 pm”, each with its example; last a row whose radio sits beside a field reading “Other: type your own answer”. At the lower right a quiet Not now and a dark Choose. No accent colour anywhere on the card.`,
    'choice',
    '.agent-chief-choice__eyebrow'
  ),
  scene(
    'choice-other',
    'typing your own answer',
    'As the choice, but the Other field holds “Tuesday at 9:30, Globex first” and its radio is the filled one; the pick’s radio is empty now. Choose is still enabled.',
    'choice',
    '.agent-chief-choice__eyebrow',
    [{ fill: '.agent-chief-choice__other', value: 'Tuesday at 9:30, Globex first' }, { wait: 150 }]
  ),
  scene(
    'choice-sent',
    'Choose',
    'After Choose with the pick selected: the card keeps its eyebrow and question and shows one ticked line, “9:00 am their time”, and your message “Send the intros at 9:00 am their time.” is sent.',
    'choice',
    '.agent-chief-choice[data-answered]',
    [{ click: '.agent-chief-choice__actions button', text: 'Choose' }, { wait: 400 }]
  ),
  scene(
    'open',
    'the reports row, opened',
    'The pill’s chevron points down, and under it, behind a thin rule on the left, five lines, each a small key, the name in the darker ink and what it reported in grey: Lead Gen “Drafted 10 intros, 2 skipped”, Mail “3 replies in”, Scout “Found 30 agencies” (its own first sentence; no summary came), Design “Specs ready for review”, Builder “Build passed”. The names line up in one column.',
    'open',
    '.agent-reports__list',
    [{ click: '.agent-reports__toggle' }, { wait: 400 }]
  ),
];

/** The same scene in a 400 px window, the sidebar folded away. */
const narrow = (s: Scenario): Scenario => ({
  ...s,
  id: `${s.id}-narrow`,
  title: `${s.title} (400 px window)`,
  looksRightWhen: `In a 400 px window, the sidebar folded away: ${s.looksRightWhen} Nothing is cut off or runs past the window.`,
  viewport: { width: 400, height: 860 },
  storage: { 'shipstudio.agents.selected': 'chief' },
  steps: (s.steps ?? []).slice(2),
});

export const agentsChiefVoiceScenarios: Scenario[] = [...WIDE, ...WIDE.map(narrow)];
