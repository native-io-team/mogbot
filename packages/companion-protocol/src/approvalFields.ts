/**
 * The rows under an approval card's title: what is being agreed to, as
 * labelled fields. Shared by the desk and the phone so both show the same.
 *
 * A connector tool's input (an email to send, a record to write) is shown
 * field by field, every value in full. A browser step is different: its
 * input names things only the browser's server understands (`ref_2`, a tab
 * id), which told nobody anything (the owner's card, 18 Dec 2026: "Ref
 * ref_2 / Tab 686937655"). Its rows are the Mac's own words for the step
 * (`browser_gate::card_detail`: the control's text, where it sits, the page
 * by host and path), then whatever else the call carries that a person can
 * read (the text typed, an address, a file). Disclosure only: the call is
 * unchanged on the approval, in the step's exact command and in the audit.
 */

/** The app's browser servers and Claude in Chrome (`browser_gate.rs`). */
const BROWSER_SERVERS = ['mcp__claude-in-chrome__', 'mcp__browser__', 'mcp__user_chrome__'];

export const isBrowserTool = (tool: string | undefined): boolean =>
  !!tool && BROWSER_SERVERS.some((server) => tool.startsWith(server));

/** Ids only the browser's server reads (`browser_gate::INTERNAL_KEYS`). */
const INTERNAL = new Set(['ref', 'tab', 'tabid', 'tab_id', 'frame', 'frameid', 'frame_id']);
/** A click's position: shown by the Mac's own row when nothing there could be read. */
const POSITION = new Set(['coordinate', 'x', 'y']);
/** The rows the Mac writes for a browser step, in its order. */
const MAC_ROW = /^(Control|In|Under the click|At|Page): (.+)$/;

/** A key as a label: `thread_id` → "Thread id", `sendAt` → "Send at". */
const fieldLabel = (key: string) => {
  const words = key.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
};

const shown = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value, null, 2);

/** The Mac's rows for a browser step, from the first paragraph of its detail. */
function macRows(detail: string | undefined): [string, string][] {
  const rows: [string, string][] = [];
  for (const line of (detail ?? '').split('\n\n')[0].split('\n')) {
    const row = MAC_ROW.exec(line.trim());
    if (row) rows.push([row[1], row[2]]);
  }
  return rows;
}

/**
 * A card's rows, or null when it has none to show as fields (Claude Code's
 * own tools come with a one-line detail instead). `detail` is the Mac's, read
 * only for a browser step.
 */
export function approvalFields(
  tool: string | undefined,
  input: unknown,
  detail?: string
): [string, string][] | null {
  if (!tool?.startsWith('mcp__') || !input || typeof input !== 'object' || Array.isArray(input)) {
    return null;
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (!isBrowserTool(tool)) {
    const fields = entries.map(([key, value]): [string, string] => [fieldLabel(key), shown(value)]);
    return fields.length ? fields : null;
  }
  const mac = macRows(detail);
  const said = new Set(mac.map(([label]) => label));
  // A position stands only when the Mac said nothing about what is there.
  const placed = said.has('Control') || said.has('Under the click') || said.has('At');
  const rest = entries
    .filter(([key]) => {
      const k = key.toLowerCase();
      return !INTERNAL.has(k) && !(placed && POSITION.has(k));
    })
    .map(([key, value]): [string, string] => [fieldLabel(key), shown(value)])
    .filter(([label]) => !said.has(label));
  const rows = [...mac, ...rest];
  return rows.length ? rows : null;
}
