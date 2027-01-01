/**
 * Measures Agents' row while the preview pane is open and applies
 * `lib/agentColumns` to it: the preview's width as a custom property on the
 * row (agents-preview.css reads it), or "covers the chat" where the chat's
 * minimum and the preview's don't both fit.
 */
import { useLayoutEffect, useMemo, useState, type CSSProperties } from 'react';
import { agentColumns } from '../../lib/agentColumns';
import type { usePreviewRoom } from './AgentPreviewContext';

type Room = ReturnType<typeof usePreviewRoom>;

export function usePreviewColumns(
  open: boolean,
  room: Room
): [(el: HTMLDivElement | null) => void, CSSProperties | undefined, boolean] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const setRow = room?.setRow;
  // Before paint: the pane arrives at its width, never at one that hides the chat.
  useLayoutEffect(() => {
    if (!setRow) return;
    if (!el || !open) {
      setRow(null);
      return;
    }
    const sidebar = el.querySelector<HTMLElement>(':scope > .workspace-sidebar');
    const read = () => {
      const row = el.clientWidth;
      const side = sidebar?.offsetWidth ?? 0;
      // Not laid out (a test's DOM): the stylesheet's own width stands.
      setRow((was) =>
        row <= 0 ? null : was?.row === row && was.sidebar === side ? was : { row, sidebar: side }
      );
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(read);
    sizes.observe(el);
    if (sidebar) sizes.observe(sidebar);
    return () => sizes.disconnect();
  }, [el, open, setRow]);
  const row = room?.row ?? null;
  const asked = room?.asked ?? false;
  const preview = useMemo(
    () =>
      open && row ? agentColumns({ ...row, preview: true, panel: asked, asked }).preview : null,
    [open, row, asked]
  );
  const sidebar = row?.sidebar ?? 0;
  const style = useMemo((): CSSProperties | undefined => {
    if (preview === null) return undefined;
    if (preview === 'tucked') return { '--agents-preview-display': 'none' } as CSSProperties;
    const vars: Record<string, string> =
      preview === 'cover'
        ? { '--agents-preview-cover-left': `${sidebar}px` }
        : { '--agents-preview-fit': `${preview}px` };
    return vars;
  }, [preview, sidebar]);
  return [setEl, style, preview === 'cover'];
}
