/**
 * Video attachments in the message box (#101, spec-video-attachments.md).
 *
 * A real pick through the real composer: the picker returns a path, the Mac's
 * inspect says what it is, and the webview takes the frames from a real clip
 * (`harness/agents-demo/attachments/m-video/launch-demo.mp4`, made up: a sky,
 * the ground and a moving sun, 42 s). Sizes are the spec's; the clip itself
 * is small.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, messagesFor, overview } from './agents';
import { VIDEO_MAC_FULL } from '../../lib/agents';

const MB = 1024 * 1024;
const CLIP = '/harness/agents-demo/attachments/m-video/launch-demo.mp4';
/** A picture, not a video: what the webview can't read as one. */
const NOT_A_CLIP = '/harness/agents-demo/attachments/m-att1/Footer links.jpg';

const picked = (
  id: string,
  title: string,
  looksRightWhen: string,
  file: { path: string; name: string; size: number },
  requires: string
): Scenario => ({
  id: `agents-video-${id}`,
  title: `Agents — video in the message box: ${title}`,
  looksRightWhen,
  requires,
  openSelector: AGENTS_TAB,
  steps: [{ click: '[data-agent-id="acme"]' }, { click: '.agent-composer__attach' }],
  commands: {
    agents_overview: overview(),
    agents_messages: messagesFor,
    'plugin:dialog|open': [file.path],
    agents_inspect_files: () => [{ ...file, mime: 'video/quicktime' }],
  },
});

/** What the Mac sends when it has under 2 GB free: an Expected refusal, as it serializes. */
const macFull = () =>
  Promise.reject(Object.assign(new Error(VIDEO_MAC_FULL), { type: 'Other', expected: true }));

export const agentsVideoScenarios: Scenario[] = [
  picked(
    'picked',
    'picked, frames taken',
    'Acme Site’s message box holds one video: a 64 px tile with the clip’s first frame (blue sky, dark ground, a sun) and “0:42” on a dark tag at its lower left, a small × on its corner; beside it “launch-demo.mov” and “0:42 · 38 MB”. Send is on.',
    { path: CLIP, name: 'launch-demo.mov', size: 38 * MB },
    '.agent-video-chip[data-stage="ready"] .agent-video-chip__poster'
  ),
  picked(
    'too-big',
    'too big',
    'The tile is a file tile: “MOV” at its top, “2.1 GB” at its foot, no picture. Beside it “huge-recording.mov”, “2.1 GB”, and in red “Too big. Videos can be up to 200 MB and 10 minutes.” Only the × to remove it; Send is off.',
    { path: CLIP, name: 'huge-recording.mov', size: 2100 * MB },
    '.agent-video-chip[data-why="tooBig"]'
  ),
  picked(
    'cant-read',
    'can’t read it',
    'A file tile, “MOV” and “6.0 MB”. Beside it “clip-export.mov”, “6.0 MB”, and in red “Can’t read this video. Export it again as an mp4.” Only the ×; Send is off.',
    { path: NOT_A_CLIP, name: 'clip-export.mov', size: 6 * MB },
    '.agent-video-chip[data-why="cantRead"]'
  ),
  {
    id: 'agents-video-mac-full',
    title: 'Agents — video in the message box: the Mac had no room for it',
    looksRightWhen:
      'Finance’s message box after Send: the video tile is back with its poster dimmed under a circular-arrow mark; beside it “launch-demo.mov”, “0:42 · 38 MB”, in red “Not enough room on this Mac. Free up space, then try again.” and a Try again button. The typed words are back in the box. No toast.',
    requires: '.agent-video-chip[data-why="macFull"]',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="finance"]' },
      { click: '.agent-composer__attach' },
      { wait: 1500 },
      { fill: '.agent-composer__input', value: 'Cut this to 30 seconds.' },
      { click: '.agent-composer__send' },
    ],
    commands: {
      agents_overview: overview(),
      agents_messages: messagesFor,
      'plugin:dialog|open': [CLIP],
      agents_inspect_files: () => [
        {
          path: CLIP,
          name: 'launch-demo.mov',
          mime: 'video/quicktime',
          size: 38 * MB,
          kind: 'video',
        },
      ],
      agents_send: macFull,
    },
  },
];
