/**
 * Who gets the room right of the sidebar in Agents: the chat, the panel
 * beside it (what a turn is doing) and the preview pane.
 *
 * The chat always keeps a usable width. When the three don't fit, the panel
 * gives way first: it is tucked behind its header button (still "open", and
 * back when the preview closes or the window widens). Then the preview
 * narrows, down to its own minimum. Narrower than that the preview covers
 * the chat, as it does in a compact window, and closing it brings the chat
 * back. When the user asks for the panel, the preview narrows or gives it
 * the same spot until the panel closes.
 *
 * Pure: `AgentsView` measures and applies the preview's width, the chats
 * place their panel (`usePanelBesidePreview`), and the test holds the rule.
 */

/** The chat's least width beside a preview: its composer and a line of text. */
export const CHAT_MIN = 420;
/** The panel's width (agents-activity.css `--agents-activity-width`: 13.5 × 32px). */
export const PANEL_WIDTH = 432;
/** A dock wider than this has the panel beside the chat (`ACTIVITY_DOCK_MIN`). */
export const PANEL_DOCK_MIN = 860;
/** The dock asked for when the preview narrows for the panel: past the threshold, with a hairline to spare. */
export const PANEL_DOCK_FIT = PANEL_DOCK_MIN + 8;
/** The preview's least width (agents-preview.css `--agents-preview-min-width`). */
export const PREVIEW_MIN = 420;
/** Past this the preview stops growing (`--agents-preview-max-width`). */
export const PREVIEW_MAX = 980;
/** The preview's share of the window when there is room (`--agents-preview-width`). */
export const PREVIEW_SHARE = 0.52;

export interface ColumnsInput {
  /** The window's row: sidebar, chat and preview together. */
  row: number;
  /** The sidebar's width, 0 when there is none. */
  sidebar: number;
  /** The preview pane is open. */
  preview: boolean;
  /** The panel is open (the user's or the app's choice, wherever it shows). */
  panel: boolean;
  /** With the preview open, the user asked for the panel from its button. */
  asked?: boolean;
}

export type PanelPlace = 'closed' | 'beside' | 'over' | 'tucked';

export interface Columns {
  /** The chat's dock: the chat, and the panel when it sits beside. */
  dock: number;
  /** The chat's own width in view, with nothing lying over it. */
  chat: number;
  panel: PanelPlace;
  /** The preview's width; `cover` when it lies over the chat; null when closed. */
  preview: number | 'cover' | 'tucked' | null;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The panel in a dock with no preview beside it: beside when it fits, else over the chat. */
function unassisted(dock: number, panel: boolean): Columns {
  const place: PanelPlace = !panel ? 'closed' : dock > PANEL_DOCK_MIN ? 'beside' : 'over';
  const taken = place === 'closed' ? 0 : PANEL_WIDTH;
  return { dock, chat: Math.max(0, dock - taken), panel: place, preview: null };
}

export function agentColumns({ row, sidebar, preview, panel, asked }: ColumnsInput): Columns {
  const room = Math.max(0, row - sidebar);
  if (!preview) return unassisted(room, panel);
  // The panel and preview share the same slot when the narrowest preview
  // would leave an overlay. Keep the preview mounted so its page survives.
  if (asked && panel && room - PREVIEW_MIN <= PANEL_DOCK_MIN) {
    return { ...unassisted(room, true), preview: 'tucked' };
  }
  // No width for the chat's minimum and the preview's: the preview covers the chat.
  if (room - CHAT_MIN < PREVIEW_MIN) return { ...unassisted(room, panel), preview: 'cover' };
  const wanted = clamp(Math.round(row * PREVIEW_SHARE), PREVIEW_MIN, PREVIEW_MAX);
  const width = Math.min(wanted, room - CHAT_MIN);
  const dock = room - width;
  if (!panel) return { dock, chat: dock, panel: 'closed', preview: width };
  if (dock > PANEL_DOCK_MIN) {
    return { dock, chat: dock - PANEL_WIDTH, panel: 'beside', preview: width };
  }
  // The panel gives way first.
  if (!asked) return { dock, chat: dock, panel: 'tucked', preview: width };
  // Asked for: the preview narrows for it, to its minimum at most.
  const narrowed = clamp(room - PANEL_DOCK_FIT, PREVIEW_MIN, width);
  const wide = room - narrowed;
  return {
    dock: wide,
    chat: wide - PANEL_WIDTH,
    panel: 'beside',
    preview: narrowed,
  };
}
