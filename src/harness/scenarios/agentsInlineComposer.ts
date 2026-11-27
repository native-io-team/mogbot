/**
 * Pictures put among your words, in the message box (#111, lib/inlineImages):
 * a real paste into the real composer, where the caret was. Each picture's
 * `[Image N]` lands at the caret and its chip carries the same number;
 * Backspace against a marker takes the marker and its picture, and the rest
 * are numbered again. A video attached beside them never takes a number.
 */

import type { Scenario, ScenarioStep } from '../types';
import { AGENTS_TAB, messagesFor, overview } from './agents';

const MB = 1024 * 1024;
const DIR = '/harness/agents-demo/attachments';
const PRICING = `${DIR}/m-att1/Pricing on mobile.jpg`;
const FOOTER = `${DIR}/m-att1/Footer links.jpg`;
const CLIP = `${DIR}/m-video/launch-demo.mp4`;
const INPUT = '.agent-composer__input';
const WORDS =
  'On mobile the pricing cards still touch the edges, and the footer needs the same 24px gutters.';

/** Typed, then a screenshot pasted after "pricing cards" and another after "the footer". */
const TWO_PASTED: ScenarioStep[] = [
  { click: '[data-agent-id="acme"]' },
  { fill: INPUT, value: WORDS },
  { caret: INPUT, value: 'the pricing cards' },
  { paste: INPUT, files: [PRICING] },
  { caret: INPUT, value: 'and the footer' },
  { paste: INPUT, files: [FOOTER] },
  { wait: 300 },
];

const scene = (
  id: string,
  title: string,
  looksRightWhen: string,
  steps: ScenarioStep[],
  requires: string
): Scenario => ({
  id: `agents-inline-composer-${id}`,
  title: `Agents — pictures in the message box: ${title}`,
  looksRightWhen,
  openSelector: AGENTS_TAB,
  requires,
  steps,
  commands: {
    agents_overview: overview(),
    agents_messages: messagesFor,
    'plugin:dialog|open': [CLIP],
    agents_inspect_files: () => [
      { path: CLIP, name: 'launch-demo.mov', size: 38 * MB, mime: 'video/quicktime' },
    ],
  },
});

export const agentsInlineComposerScenarios: Scenario[] = [
  scene(
    'two',
    'two pasted mid-sentence',
    'Acme Site’s message box reads “On mobile the pricing cards [Image 1] still touch the edges, and the footer [Image 2] needs the same 24px gutters.”, each marker where the caret was, one space either side. Above the words two picture chips in that order: the pricing screenshot with a small “1” on its lower left, the footer screenshot with “2”. The caret sits just after “[Image 2] ”.',
    TWO_PASTED,
    '.agent-attachment-chip__number'
  ),
  scene(
    'deleted',
    'one deleted with Backspace',
    'After two pastes, Backspace just after “[Image 1]”: the whole marker went with one space, and the pricing chip with it. The box reads “On mobile the pricing cards still touch the edges, and the footer [Image 1] needs the same 24px gutters.”: the footer’s marker is numbered down to 1, and its chip, now the only picture, says “1”. No half marker, no double space.',
    [...TWO_PASTED, { caret: INPUT, value: '[Image 1]' }, { key: 'Backspace' }, { wait: 200 }],
    '.agent-attachment-chip__number'
  ),
  scene(
    'video',
    'a video beside them',
    'As the two-pasted state, plus a video picked with the +: its 64 px tile (a sky, dark ground, a sun, “0:42”) sits after the two picture chips with “launch-demo.mov” and “0:42 · 38 MB”. The pictures still say 1 and 2, the video has no number, and nothing new went into the words: still only “[Image 1]” and “[Image 2]”.',
    [...TWO_PASTED, { click: '.agent-composer__attach' }, { wait: 1500 }],
    '.agent-video-chip[data-stage="ready"] .agent-video-chip__poster'
  ),
];
