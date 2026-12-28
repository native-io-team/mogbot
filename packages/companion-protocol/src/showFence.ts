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

const FENCE =
  /(^|\n)([ ]{0,3})(`{3,}|~{3,})[ \t]*show[ \t]*\n([\s\S]*?)\n[ ]{0,3}\3[ \t]*(?=\n|$)/g;
/** A line that already starts as a list item or a numbered one. */
const LISTED = /^(?:[-*+]|\d+[.)])\s+/;

/** `text` with each closed `show` fence of plain lines turned into a list of those lines. */
export function unfenceShow(text: string): string {
  if (!text.includes('show')) return text;
  return text.replace(
    FENCE,
    (all: string, lead: string, _indent: string, _marks: string, body: string) => {
      const lines = body
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) return all;
      // Data, not words: leave it as the code it is.
      if (
        /^[{[<]/.test(lines[0]) ||
        lines.some((l) => l.startsWith('```') || l.startsWith('~~~'))
      ) {
        return all;
      }
      const list = lines.map((l) => (LISTED.test(l) ? l : `- ${l}`)).join('\n');
      return `${lead}\n${list}\n`;
    }
  );
}
