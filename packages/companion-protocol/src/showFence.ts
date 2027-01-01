/**
 * A reply that carries a fence tagged `show`, as some engines write when they
 * mean the `show` tool but put it in their words instead:
 *
 *     ```show
 *     ✓ Mobile and desktop checked
 *     ✓ 58 tests passed
 *     ```
 *
 * Nothing draws that as a block, so it reached the chat as a box of code
 * labelled "show" (23 replies in one real chat in three days). Its lines are
 * the agent's own words to the user, so they are shown as that: a list, the
 * same words in the same order, nothing added. A fence holding data (JSON, as
 * a `show` call written out would be) is left as the code it is. Shared by
 * the desk and the phone, applied where a reply's words are drawn; the log
 * keeps the line as it was written.
 *
 * @module showFence
 */

/** A line that opens or closes a fence: its indent, its marks, what follows. */
const FENCE_LINE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
/** A line that already starts as a list item or a numbered one. */
const LISTED = /^(?:[-*+]|\d+[.)])\s+/;

/**
 * Whether a `show` fence's lines are words to show as a list. Not data (JSON,
 * markup), not a fence inside it, and nothing that would start doing more as
 * Markdown than it did as code: a picture (`![…](…)`) or an HTML tag.
 */
function plainWords(lines: string[]): boolean {
  if (lines.length === 0 || /^[{[<]/.test(lines[0])) return false;
  return !lines.some((l) => l.startsWith('```') || l.startsWith('~~~') || /!\[|<[a-z/!]/i.test(l));
}

/**
 * `text` with each closed `show` fence of plain lines turned into a list of
 * those lines. Read a line at a time, as Markdown reads fences: a `show`
 * fence written inside a longer fence (an example in a code block) is that
 * block's text and stays as written.
 */
export function unfenceShow(text: string): string {
  if (!text.includes('show')) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const open = FENCE_LINE.exec(lines[i]);
    if (!open) {
      out.push(lines[i]);
      i += 1;
      continue;
    }
    const [, , marks, info] = open;
    // A backtick fence's info line holds no backtick; that is inline code.
    if (marks[0] === '`' && info.includes('`')) {
      out.push(lines[i]);
      i += 1;
      continue;
    }
    // Its close: the same mark, at least as many, nothing after.
    let end = i + 1;
    while (end < lines.length) {
      const close = FENCE_LINE.exec(lines[end]);
      if (
        close &&
        close[2][0] === marks[0] &&
        close[2].length >= marks.length &&
        close[3].trim() === ''
      ) {
        break;
      }
      end += 1;
    }
    const closed = end < lines.length;
    const body = lines
      .slice(i + 1, end)
      .map((l) => l.trim())
      .filter(Boolean);
    if (closed && info.trim() === 'show' && plainWords(body)) {
      if (out.length > 0 && out[out.length - 1].trim() !== '') out.push('');
      out.push(...body.map((l) => (LISTED.test(l) ? l : `- ${l}`)));
      if (end + 1 < lines.length && lines[end + 1].trim() !== '') out.push('');
    } else {
      // Any other fence, or one never closed: every line as written.
      out.push(...lines.slice(i, closed ? end + 1 : lines.length));
    }
    i = closed ? end + 1 : lines.length;
  }
  return out.join('\n');
}
