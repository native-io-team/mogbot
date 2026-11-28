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
 * How long after the last wheel or scroll event a scroll still counts as
 * under way (a trackpad swipe's momentum sends one every frame).
 */
export const SCROLL_QUIET_MS = 1000;

/** The content's shift while a scroll is under way (features/agents-chat.css). */
export const LIFT_VAR = '--agent-chat-lift';

export interface RowAnchoring {
  /**
   * Call right after keeping a place yourself, so that move isn't taken for
   * the reader's and kept a second time.
   */
  settle: () => void;
  /**
   * Move what's on screen up by `by` px (older lines went in above, `by` tall)
   * so the reader's place stays put: the scroll, or while a scroll is under
   * way in WebKit, the content's shift.
   */
  shift: (by: number) => void;
}

/**
 * Watch the rows of `contentRef` (its children, as they come and go) and, when
 * any changes height, keep the first row wholly on screen where it was.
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
): RowAnchoring {
  const settleRef = useRef<() => void>(() => {});
  const shiftRef = useRef<(by: number) => void>((by) => {
    const scroller = scrollRef.current;
    if (scroller) scroller.scrollTop += by;
  });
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
    // Set once `keep` exists below: a line drawn above the place changes its
    // height at once, and the place is kept in that event (its reads lay out
    // now), so the frame that paints it is already held. Only the place already
    // kept is checked there: a line just drawn is not taken as the anchor until
    // its height is reported (WebKit reports the height
    // to the observer a frame later, and the line jumped for that frame).
    let holdNow = (): void => {};
    const onSkip = (event: Event) => {
      const row = event.target;
      if (row instanceof Element && row.parentElement === content) {
        const isSkipped = (event as Event & { skipped: boolean }).skipped;
        skipped.set(row, isSkipped);
        if (!isSkipped) holdNow();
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

    // While a scroll is under way, the place is kept by shifting the content
    // (a margin above the lines), never by writing the scroll. During a
    // trackpad swipe WebKit's scrolling thread owns the position: a scroll
    // written from here held for that frame, then the swipe's next step,
    // taken from where the thread still had it, put back the old one for two
    // frames before the write reached it. What you read jumped by the whole
    // height a line above had changed by (up to 1,076 px for a code block,
    // 74 times in 50,000 px of swiping, measured in a WKWebView), and back.
    // Once the scroll has been quiet a second the shift goes into the scroll in
    // one step, which then holds. A second, not a moment: a write made while
    // the thread still moves is lost (the rows then jump by the whole shift,
    // measured as 532 px at a 150 ms quiet), and the shift is painted only, so
    // waiting costs nothing on screen.
    let lift = 0;
    let quiet = 0;
    const setLift = (next: number) => {
      lift = next;
      if (lift === 0) content.style.removeProperty(LIFT_VAR);
      else content.style.setProperty(LIFT_VAR, `${lift}px`);
    };
    const fold = () => {
      quiet = 0;
      if (lift === 0) return;
      const was = lift;
      setLift(0);
      scroller.scrollTop -= was;
      take();
    };
    const underWay = () => {
      window.clearTimeout(quiet);
      quiet = window.setTimeout(fold, SCROLL_QUIET_MS);
    };
    const shift = (by: number) => {
      if (quiet) setLift(lift - by);
      else scroller.scrollTop += by;
    };

    /** Put the anchor back where the reader's scroll alone would have it. */
    /** Put the anchor back where the scroll alone would have it (no new anchor). */
    const keep = () => {
      const was = anchor;
      if (followingRef?.current !== true && was?.el.isConnected) {
        const expected = was.top + (was.scrollTop - scroller.scrollTop);
        const moved = was.el.getBoundingClientRect().top - expected;
        if (Math.abs(moved) >= 1) shift(moved);
      }
    };
    const hold = () => {
      keep();
      take();
    };
    holdNow = keep;
    const resizes = new ResizeObserver(() => hold());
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
      underWay();
      hold();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(hold);
    };
    scroller.addEventListener('scroll', scrolled, { passive: true });
    // A swipe's first step arrives as a wheel event before its scroll.
    scroller.addEventListener('wheel', underWay, { passive: true });
    take();
    settleRef.current = take;
    shiftRef.current = (by) => {
      shift(by);
      take();
    };
    return () => {
      settleRef.current = () => {};
      shiftRef.current = (by) => {
        scroller.scrollTop += by;
      };
      cancelAnimationFrame(frame);
      window.clearTimeout(quiet);
      if (lift !== 0) fold();
      content.removeEventListener('contentvisibilityautostatechange', onSkip, true);
      scroller.removeEventListener('scroll', scrolled);
      scroller.removeEventListener('wheel', underWay);
      rows.disconnect();
      resizes.disconnect();
    };
  }, [scrollRef, contentRef, followingRef, enabled]);
  const settle = useCallback(() => settleRef.current(), []);
  const shift = useCallback((by: number) => shiftRef.current(by), []);
  return useRef({ settle, shift }).current;
}
