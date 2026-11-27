/**
 * Keep what you're reading still while lines above it change height.
 *
 * Chat lines out of view are skipped (`content-visibility: auto`,
 * features/agents-chat-history.css) and stand in at an estimated height until
 * they're first drawn. Scrolling up draws them just above the viewport, and
 * each one's real height pushes everything below it down. Chromium corrects
 * for that itself (scroll anchoring); WebKit has no scroll anchoring, so
 * without this the conversation would jump on every line as you scroll up.
 *
 * Only where the browser can't anchor: elsewhere it does nothing, and the
 * browser's own correction is not doubled.
 *
 * @module components/agents/useRowAnchoring
 */

import { useCallback, useEffect, useRef, type RefObject } from 'react';

export const browserAnchorsScroll = (): boolean =>
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('overflow-anchor', 'auto');

/**
 * Watch the rows of `contentRef` (its children, as they come and go) and, when
 * any changes height, keep the first row wholly on screen where it was.
 *
 * Returns `settle`: call it right after moving the scroll yourself to keep a
 * place (older lines put in above), so that move isn't taken for the
 * reader's and kept a second time.
 */
export function useRowAnchoring(
  scrollRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  /**
   * True while the chat follows its newest line: the bottom is the anchor
   * then, not a row above. Shifting for a row above that shrank (a card
   * folding into a receipt, a timeline closing) moved a chat pinned to the
   * bottom up, and in WebKit cut short the glide to the card that came.
   */
  followingRef?: RefObject<boolean>,
  enabled = !browserAnchorsScroll()
): () => void {
  const settleRef = useRef<() => void>(() => {});
  useEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!enabled || !scroller || !content || typeof ResizeObserver === 'undefined') return;
    // The first line wholly on screen, where it was, and the scroll then.
    // Where it should be now is where it was plus however far the scroll
    // moved; any more is lines above it changing height, and the scroll takes
    // it back. Kept by position, not by a log of heights, and from the frame
    // before: WebKit draws the lines a scroll uncovers in the first layout
    // after it (the one reading any position forces), often without a resize
    // report, so a log or a position taken on the scroll event already had
    // the jump in it. Without this a chat jumped about 1,200 px per 6,000 px
    // scrolled up (measured in a WKWebView, the 5,000-line harness chat).
    //
    // Never a line still standing in at its estimate: a scroll of more than a
    // line or two uncovers lines that WebKit draws a frame later, and the
    // first of them is then the top line on screen. Held by it, the lines it
    // turns out shorter or taller than moved what you were reading, unseen:
    // 132-152 px per 300 px flick, measured as above. The first drawn line
    // under them holds instead. WebKit's checkVisibility calls a skipped
    // line visible, so the browser's own word on each line is kept as it
    // comes (`contentvisibilityautostatechange`); a line it hasn't spoken of
    // counts as drawn, as before.
    const skipped = new WeakMap<Element, boolean>();
    const onSkip = (event: Event) => {
      const row = event.target;
      if (row instanceof Element && row.parentElement === content) {
        skipped.set(row, (event as Event & { skipped: boolean }).skipped);
      }
    };
    content.addEventListener('contentvisibilityautostatechange', onSkip, true);
    let anchor: { el: Element; top: number; scrollTop: number } | null = null;
    const take = () => {
      const edge = scroller.getBoundingClientRect().top;
      anchor = null;
      let first: Element | null = null;
      for (const row of content.children) {
        const top = row.getBoundingClientRect().top;
        if (top < edge) continue;
        first ??= row;
        if (skipped.get(row) !== true) {
          anchor = { el: row, top, scrollTop: scroller.scrollTop };
          return;
        }
      }
      if (first) {
        anchor = {
          el: first,
          top: first.getBoundingClientRect().top,
          scrollTop: scroller.scrollTop,
        };
      }
    };
    /** Put the anchor back where the reader's scroll alone would have it. */
    const hold = () => {
      const was = anchor;
      if (followingRef?.current !== true && was?.el.isConnected) {
        const expected = was.top + (was.scrollTop - scroller.scrollTop);
        const moved = was.el.getBoundingClientRect().top - expected;
        if (Math.abs(moved) >= 1) scroller.scrollTop += moved;
      }
      take();
    };
    const resizes = new ResizeObserver(hold);
    const watch = (row: Element) => resizes.observe(row);
    for (const row of content.children) watch(row);
    const rows = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        mutation.addedNodes.forEach((node) => {
          if (node instanceof Element) watch(node);
        });
      }
    });
    rows.observe(content, { childList: true });
    // Every scroll checks the anchor (and the next frame once more, for lines
    // drawn after it).
    let frame = 0;
    const scrolled = () => {
      hold();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(hold);
    };
    scroller.addEventListener('scroll', scrolled, { passive: true });
    take();
    settleRef.current = take;
    return () => {
      settleRef.current = () => {};
      cancelAnimationFrame(frame);
      content.removeEventListener('contentvisibilityautostatechange', onSkip, true);
      scroller.removeEventListener('scroll', scrolled);
      rows.disconnect();
      resizes.disconnect();
    };
  }, [scrollRef, contentRef, followingRef, enabled]);
  return useCallback(() => settleRef.current(), []);
}
