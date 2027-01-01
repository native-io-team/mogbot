import { useCallback, useEffect, useRef } from 'react';

/**
 * Steps a row of controls down through tighter layouts until nothing in it
 * overflows, and marks the row with `data-fit="0"` … `data-fit="<max>"` so CSS
 * can drop labels at each step.
 *
 * Fixed container widths can't do this: what the row holds changes (the
 * account pill, the screenshot buttons, Split, a label the window width
 * decides), so a breakpoint right for one set overlaps the next. The terminal
 * footer did, in a split workspace: the undo buttons and the account pill
 * drew over Full Screenshot (Eldar, Dec 17).
 */

const cut = (el: Element) => el.scrollWidth > el.clientWidth + 1;

/** Something in the row is wider than the room it has, or text that should
 * read whole (`whole`, a selector) is cut short. */
export function rowOverflows(row: HTMLElement, whole?: string): boolean {
  if (cut(row) || Array.from(row.children).some(cut)) return true;
  return whole ? Array.from(row.querySelectorAll(whole)).some(cut) : false;
}

/** The loosest level, 0 to `max`, at which the row fits; `max` when none does. */
export function fitRow(
  row: HTMLElement,
  max: number,
  overflows: (row: HTMLElement) => boolean = (r) => rowOverflows(r)
): number {
  for (let level = 0; level <= max; level++) {
    row.dataset.fit = String(level);
    if (level === max || !overflows(row)) return level;
  }
  return max;
}

/** A callback ref that keeps the row fitted as it resizes or its contents
 * change. `whole`: a selector for text that tightens the row rather than be
 * cut short. */
export function useFitLevel<T extends HTMLElement>(
  max: number,
  whole?: string
): (el: T | null) => void {
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);
  return useCallback(
    (el: T | null) => {
      cleanup.current?.();
      cleanup.current = null;
      if (!el) return;
      const fits = (r: HTMLElement) => rowOverflows(r, whole);
      // At once, before the first paint, so it never shows overlapped.
      fitRow(el, max, fits);
      let frame = 0;
      const update = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => fitRow(el, max, fits));
      };
      const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
      resize?.observe(el);
      // Contents: a button appearing, a label's words changing. Only `class`
      // among attributes, so the row's own `data-fit` doesn't wake it again.
      const mutate = typeof MutationObserver === 'undefined' ? null : new MutationObserver(update);
      mutate?.observe(el, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class'],
      });
      cleanup.current = () => {
        cancelAnimationFrame(frame);
        resize?.disconnect();
        mutate?.disconnect();
      };
    },
    [max, whole]
  );
}
