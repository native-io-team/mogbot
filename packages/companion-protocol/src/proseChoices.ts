/**
 * The safety net under the engines' question tools: an agent's last reply
 * that ends on a question with an obvious small set of answers gets them as
 * quick replies, drawn by the ordinary choices block on desk and phone. No
 * model call; when the reading isn't obviously right, nothing.
 *
 * Three shapes: 2-4 short list items right before (or right after) the
 * question; "…: A or B?" with both sides short; and a direct "Want me to…?" /
 * "Should I…?" ask, which gets Yes / No.
 */

import type { BlockSet } from './blocks';
import type { AgentMessage } from './model';

const ITEM = /^\s*(?:[-*•]|\d+[.)]|[a-dA-D][.)])\s+(.*\S)\s*$/;
const YES_NO =
  /^(?:want me to|should i|shall i|do you want me to|would you like me to|can i|may i|ok to|okay to|ready for me to)\b/i;
const ASKS = /^(?:is|are|do|does|did|should|would|will|can|could|which|what|how|when|where|who)\b/i;
const plain = (s: string) => s.replace(/\*\*|__|`/g, '').trim();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The options the question at the end of `text` offers, or null. */
export function proseChoices(text: string): string[] | null {
  const lines = text.trimEnd().split('\n');
  const last = lines[lines.length - 1]?.trim() ?? '';
  const items = (from: number, step: number): [string[], number] => {
    const out: string[] = [];
    let i = from;
    while (i >= 0 && i < lines.length && ITEM.test(lines[i])) {
      out.push(plain(lines[i].match(ITEM)![1]));
      i += step;
    }
    return [step < 0 ? out.reverse() : out, i];
  };
  const fits = (xs: string[]) => xs.length >= 2 && xs.length <= 4 && xs.every((x) => x.length <= 60);
  // A list right after the question, to the end.
  if (ITEM.test(last)) {
    const [after, at] = items(lines.length - 1, -1);
    const asked = (lines[at] ?? '').trim();
    return fits(after) && /[?:]$/.test(asked) ? after.map((x) => x.replace(/\?$/, '')) : null;
  }
  if (!last.endsWith('?')) return null;
  const sentences = last.split(/(?<=[.!?])\s+/);
  // A list right before a question standing alone (a blank line between is fine).
  let above = lines.length - 2;
  while (above >= 0 && !lines[above].trim()) above--;
  const [before] = items(above, -1);
  if (before.length && sentences.length === 1) {
    return fits(before) && before.every((x) => !/[.:]$/.test(x)) ? before : null;
  }
  const sentence = plain(sentences.pop() ?? '').slice(0, -1);
  const ors = sentence.split(/\s+or\s+/i);
  if (ors.length === 2) {
    const a = ors[0].match(/[:—–]\s*([^:—–]+)$/)?.[1].trim().replace(/,$/, '');
    const b = ors[1].trim();
    const ok = (s: string) => s.length > 0 && s.length <= 40 && !s.includes(',');
    return a && ok(a) && ok(b) && !ASKS.test(a) ? [cap(a), cap(b)] : null;
  }
  if (ors.length > 2) return null;
  return YES_NO.test(sentence) && sentence.length <= 160 ? ['Yes', 'No'] : null;
}

/** The newest thing said in a chat (the user's or an agent's words), by id. */
export function newestSaid(messages: readonly Pick<AgentMessage, 'id' | 'kind'>[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].kind === 'agent' || messages[i].kind === 'user') return messages[i].id;
  }
  return null;
}

/**
 * The quick replies for an agent's reply, as a choices block under its
 * words: only its newest message, with no blocks of its own.
 */
export function proseChoiceBlocks(
  message: Pick<AgentMessage, 'kind' | 'text' | 'blocks'>,
  newest: boolean
): BlockSet | null {
  if (!newest || message.kind !== 'agent' || message.blocks) return null;
  const options = proseChoices(message.text ?? '');
  if (!options) return null;
  const summary = options.join(' / ');
  const choices = options.map((label) => ({ label, reply: label }));
  return { v: 1, intro: message.text, items: [{ kind: 'choices', summary, options: choices }] };
}
