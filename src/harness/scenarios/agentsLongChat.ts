/**
 * A long chat heavy with pictures, the way Julian's run (1.1.3, "when I
 * re-enter chats it's way up high, and Jump to latest takes ten clicks"):
 * 1,200 lines, every fourth reply naming two screenshots that are drawn
 * under it. `scripts/chat-bottom-check.mjs` serves those pictures late
 * (CDP), leaves the chat and comes back, and checks it lands on the newest
 * line and stays there while they load; then it scrolls far up and checks one
 * Jump to latest reaches the bottom and stays.
 */

import type { Scenario } from '../types';
import { AGENTS_TAB, messagesFor, overview } from './agents';

const N = 1200;
const MIN = 60_000;
const SERVED = '/harness/agents-demo/attachments/m-res1';

let log: Record<string, unknown>[] | null = null;
const chief = () =>
  (log ??= Array.from({ length: N }, (_, i) => {
    const ts = Date.now() - (N - i) * 5 * MIN;
    const base = { id: `l${i}`, agentId: 'chief', ts };
    if (i % 2 === 0) return { ...base, kind: 'user', text: `Check page ${i} again, please.` };
    if (i % 8 === 1)
      return {
        ...base,
        kind: 'agent',
        text: `Done. Before and after: ~/ShipStudio/acme/shots/p${i}-before.png and ~/ShipStudio/acme/shots/p${i}-after.png`,
      };
    // Every fifth reply is long (a dozen paragraphs): far taller than the
    // 120 px a row is guessed at before it is drawn.
    if (i % 10 === 5)
      return {
        ...base,
        kind: 'agent',
        text: Array.from(
          { length: 12 },
          (_, p) =>
            `${p + 1}. Page ${i}, section ${p + 1}: the copy matches the brief, the images are the right crops, and every link resolves to a live page.`
        ).join('\n\n'),
      };
    return {
      ...base,
      kind: 'agent',
      text: `Page ${i} checked. ${'The layout holds at every width and the links resolve. '.repeat(1 + (i % 5))}`,
    };
  }));

/** A code block `n` lines long. */
const code = (i: number, n: number) =>
  [
    '```ts',
    ...Array.from(
      { length: n },
      (_, l) => `export const page${i}_${l} = await check('/p/${i}', { width: ${320 + l * 8} });`
    ),
    '```',
  ].join('\n');

// 1.1.3: "I always start scrolling up and it jumps way too high". The same
// chat with code blocks in it: a reply drawn is anything from 60 px to over
// a thousand, against the 120 px a row stands in at before it is drawn.
let codeLog: Record<string, unknown>[] | null = null;
const chiefWithCode = () =>
  (codeLog ??= chief().map((m, i) => {
    if (m.kind !== 'agent' || i % 6 !== 3) return m;
    const n = [4, 12, 30, 60][((i / 6) % 4) | 0];
    return { ...m, text: `Here is what I ran for page ${i}:\n\n${code(i, n)}\n\nAll ${n} pass.` };
  }));

const page = (all: Record<string, unknown>[], args: Record<string, unknown>) => {
  const {
    limit = 150,
    before,
    through,
  } = args as {
    limit?: number;
    before?: string;
    through?: string;
  };
  const end = before ? all.findIndex((m) => m.id === before) : all.length;
  let start = Math.max(0, end - limit);
  const at = through ? all.findIndex((m) => m.id === through) : -1;
  if (at >= 0 && at < start) start = at;
  return all.slice(start, end);
};

/** Each screenshot its own address, so each loads (late) on its own. */
const checkPaths = (args: Record<string, unknown>) =>
  (args.paths as string[]).map((path) => ({
    path,
    kind: 'image',
    // Served 1.5 s late (the harness's `late`), each its own address.
    full: `${SERVED}/${path.includes('before') ? 'before' : 'after'}.jpg?late=1500&p=${encodeURIComponent(path)}`,
  }));

const base = {
  openSelector: AGENTS_TAB,
  requires: '.agent-chat .agent-bubble--agent',
  commands: {
    agents_overview: overview(),
    agents_messages: (args: Record<string, unknown>) =>
      args.agentId === 'chief' ? page(chief(), args) : messagesFor(args),
    agents_check_paths: checkPaths,
    agents_open_path: 'open',
  },
};

export const agentsLongChatScenarios: Scenario[] = [
  {
    id: 'agents-long-chat',
    title: 'Agents — a 1,200-line chat heavy with pictures',
    looksRightWhen:
      'The Chief’s chat opens on its newest line, pinned to the bottom: the last question at the foot of the chat, no Jump to latest button. Screenshots under every fourth reply.',
    steps: [{ click: '[data-agent-id="chief"]' }, { wait: 800 }],
    ...base,
  },
  {
    // The last launch left the Chief's chat read to a line 120 lines up (as a
    // restart after a new build does): it still opens on the newest line.
    id: 'agents-long-chat-after-restart',
    title: 'Agents — the long chat, after a restart that left it read to a line far up',
    looksRightWhen:
      'As agents-long-chat: the Chief’s chat opens on its newest line, pinned to the bottom, no Jump to latest button, though the last launch had it read to “Check page 1080” far up.',
    storage: {
      'shipstudio.agents.readTo': JSON.stringify({
        chief: { v: { id: 'l1080', offset: 40 }, at: 1 },
      }),
    },
    steps: [{ click: '[data-agent-id="chief"]' }, { wait: 800 }],
    ...base,
  },
  {
    // Scrolled up slowly (scripts/chat-scroll-up-check.mjs), what you read
    // moves by what you scrolled, tick for tick.
    id: 'agents-long-chat-code',
    title: 'Agents — the long chat with code blocks, pictures served late',
    looksRightWhen:
      'The Chief’s chat opens on its newest line. Scrolling up, the lines move by exactly what you scroll: code blocks of 4 to 60 lines and screenshots come in above without throwing the chat further up.',
    steps: [{ click: '[data-agent-id="chief"]' }, { wait: 800 }],
    ...base,
    commands: {
      ...base.commands,
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? page(chiefWithCode(), args) : messagesFor(args),
    },
  },
];
