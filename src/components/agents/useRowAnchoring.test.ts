/**
 * Reading back up a long chat in WebKit, what's on screen stays put while the
 * lines above it are drawn at their real height (#2, "jumps far up"). WebKit
 * draws the lines a scroll uncovers in the first layout after it, often with
 * no resize report, so the line the reader is on is held by position, from
 * the frame before.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { LIFT_VAR, NEAR_ATTR, SCROLL_QUIET_MS, useRowAnchoring } from './useRowAnchoring';

let report: (() => void) | null = null;
const Real = globalThis.ResizeObserver;
beforeEach(() => {
  globalThis.ResizeObserver = class {
    constructor(cb: () => void) {
      report = cb;
    }
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0);
});
afterEach(() => {
  globalThis.ResizeObserver = Real;
  report = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * A scroller 800 high with its top edge at 100, over rows of these heights,
 * laid out one under another; a row's place on screen follows the scroll and
 * the content's shift while a scroll is under way.
 */
function chat(heights: number[], following = false) {
  const scroller = document.createElement('div');
  const content = document.createElement('div');
  scroller.append(content);
  document.body.append(scroller);
  let scrollTop = 0;
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => scrollTop,
    // A browser stops at the top: a write above 0 lands at 0.
    set: (v: number) => {
      scrollTop = Math.max(0, v);
    },
  });
  scroller.getBoundingClientRect = () => ({ top: 100, bottom: 900 }) as DOMRect;
  Object.defineProperty(scroller, 'clientHeight', { get: () => 800 });
  const lift = () => parseFloat(content.style.getPropertyValue(LIFT_VAR)) || 0;
  const rows = heights.map((_, i) => {
    const el = document.createElement('div');
    el.getBoundingClientRect = () => {
      const top = 100 - scrollTop + lift() + heights.slice(0, i).reduce((a, b) => a + b, 0);
      return { top, bottom: top + heights[i], height: heights[i] } as DOMRect;
    };
    content.append(el);
    return el;
  });
  const { result } = renderHook(() =>
    useRowAnchoring({ current: scroller }, { current: content }, { current: following }, true)
  );
  return {
    scroller,
    lift,
    shift: (by: number) => result.current.shift(by),
    /** The reader stops: no wheel or scroll for a moment. */
    quiet: () => vi.advanceTimersByTime(SCROLL_QUIET_MS + 10),
    /** A trackpad swipe's step: a wheel event, then the scroll it makes. */
    swipe(by: number, draw?: () => void) {
      scroller.dispatchEvent(new Event('wheel'));
      this.scroll(by, draw);
    },
    /** What the browser says of a line: skipped at its estimate, or drawn. */
    skip(i: number, skipped = true) {
      rows[i].dispatchEvent(
        Object.assign(new Event('contentvisibilityautostatechange', { bubbles: true }), { skipped })
      );
    },
    onScreenTop: (i: number) => rows[i].getBoundingClientRect().top,
    row: (i: number) => rows[i],
    /** The reader scrolls by `by`; lines are drawn (`draw`) before anything else sees it. */
    scroll(by: number, draw?: () => void) {
      scrollTop += by;
      draw?.();
      scroller.dispatchEvent(new Event('scroll'));
    },
    resize(i: number, height: number, notify = true) {
      heights[i] = height;
      if (notify) report?.();
    },
  };
}

describe('keeping your place while lines above are drawn', () => {
  beforeEach(() => vi.useFakeTimers());

  it('a line above, drawn shorter as the reader scrolls up and never reported, moves nothing they read', () => {
    // Ten lines at their 120 estimate; the reader is at line 5's top.
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    const before = c.onScreenTop(5);
    // Up 100; in that same layout line 4, cut by the edge, is drawn at 34.
    c.scroll(-100, () => c.resize(4, 34, false));
    expect(c.onScreenTop(5)).toBe(before + 100);
  });

  it('a line wholly above that grows, reported, moves the scroll by as much', () => {
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    const before = c.onScreenTop(5);
    c.quiet();
    c.resize(1, 300);
    expect(c.onScreenTop(5)).toBe(before);
    expect(c.scroller.scrollTop).toBe(780);
  });

  it('lines below the one read move nothing', () => {
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    c.resize(7, 400);
    expect(c.scroller.scrollTop).toBe(600);
  });

  it("the reader's own scroll is never undone", () => {
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    c.scroll(-250);
    expect(c.scroller.scrollTop).toBe(350);
  });

  it('nothing moves while the chat follows its newest line', () => {
    const c = chat(Array<number>(10).fill(120), true);
    c.scroll(600);
    c.quiet();
    c.resize(1, 300);
    expect(c.scroller.scrollTop).toBe(600);
  });

  it('a flick that uncovers lines still at their estimate holds a drawn line, not one of them', () => {
    // Ten lines at their 120 estimate; lines 0-4 are skipped, out of view.
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    [0, 1, 2, 3, 4].forEach((i) => c.skip(i));
    // A 300 px flick up: line 3 is now the top line on screen, still skipped.
    c.scroll(-300);
    const before = c.onScreenTop(5);
    // A frame later WebKit draws lines 3 and 4, each 34 high, and says so.
    c.skip(3, false);
    c.skip(4, false);
    c.resize(3, 34, false);
    c.resize(4, 34);
    expect(c.onScreenTop(5)).toBe(before);
  });

  it('a place the chat kept itself (older lines in above) is not kept a second time', () => {
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    const before = c.onScreenTop(5);
    // A page of older lines lands above (600 px), and the chat moves the
    // scroll by as much to keep the place, then says so.
    c.quiet();
    c.resize(0, 720, false);
    c.shift(600);
    c.scroller.dispatchEvent(new Event('scroll'));
    c.quiet();
    expect(c.scroller.scrollTop).toBe(1200);
    expect(c.onScreenTop(5)).toBe(before);
  });

  // 1.1.3, "I always start scrolling up and it jumps way too high": during a
  // trackpad swipe WebKit's scrolling thread owns the position, and a scroll
  // written then was undone for two frames by the swipe's next step: what you
  // read jumped by the whole height a line above had changed by, and back.
  it('mid-swipe, a line above drawn taller keeps the place without writing the scroll', () => {
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    c.quiet();
    const before = c.onScreenTop(5);
    // Swiping up 8 px a step; in that same layout line 1 is drawn 1,192 high.
    c.swipe(-8, () => c.resize(1, 1192, false));
    c.resize(1, 1192);
    expect(c.onScreenTop(5)).toBe(before + 8);
    expect(c.scroller.scrollTop).toBe(592);
    expect(c.lift()).toBe(-1072);
    c.swipe(-8);
    expect(c.onScreenTop(5)).toBe(before + 16);
    // The swipe ends: the shift goes into the scroll in one step, and nothing on screen moves.
    c.quiet();
    expect(c.lift()).toBe(0);
    expect(c.scroller.scrollTop).toBe(584 + 1072);
    expect(c.onScreenTop(5)).toBe(before + 16);
  });

  // A page loads a few screens from the top: as a shift it stood in for tens
  // of thousands of px of range under steady wheel input.
  it('mid-swipe, a page of older lines goes into the scroll, not the shift', () => {
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    c.swipe(-8);
    const before = c.onScreenTop(5);
    // 600 px of older lines land above; the chat keeps the place.
    c.resize(0, 720, false);
    c.shift(600);
    expect(c.scroller.scrollTop).toBe(1192);
    expect(c.lift()).toBe(0);
    expect(c.onScreenTop(5)).toBe(before);
  });

  it('a shift folded at the top lets go of what the scroll could not take: no gap stays above', () => {
    const c = chat(Array<number>(10).fill(120));
    c.scroll(50);
    c.quiet();
    // Swiping up at the top: the scroll is at 50, and a line above shrinks by
    // 80 in the same layout. Near the top the shift goes into the scroll at
    // once: 50 of the 80 (to 0, the top); the other 30 stay the shift.
    c.swipe(0, () => c.resize(0, 40, false));
    expect(c.scroller.scrollTop).toBe(0);
    expect(c.lift()).toBe(30);
    const before = c.onScreenTop(1);
    // The swipe stops: the 30 would be a gap above the first line, so it goes.
    c.quiet();
    expect(c.scroller.scrollTop).toBe(0);
    expect(c.lift()).toBe(0);
    expect(c.onScreenTop(0)).toBe(100);
    expect(c.onScreenTop(1)).toBe(before - 30);
    // And stays gone.
    c.quiet();
    expect(c.lift()).toBe(0);
  });

  // Steady wheel input is never quiet a second: a shift owing the scroll
  // upward sat at the top with the lines above out of reach.
  it('mid-scroll near the top, a shift goes into the scroll at once', () => {
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    c.quiet();
    // Swiping up; line 1 is drawn 1,192 high: kept by the shift (-1,072).
    c.swipe(-8, () => c.resize(1, 1192, false));
    expect(c.lift()).toBe(-1072);
    const before = c.onScreenTop(5);
    // Still swiping, to within half a screen of the top: no quiet second came.
    c.swipe(-300);
    expect(c.lift()).toBe(0);
    expect(c.scroller.scrollTop).toBe(292 + 1072);
    expect(c.onScreenTop(5)).toBe(before + 300);
  });

  // Trackpad strokes with short rests are never quiet a second either: lines
  // above drawn shorter than their estimate piled up a shift owing the scroll
  // upward (9,109 px at scrollTop 988), the place gone off the top.
  it('mid-swipe, a shift the scroll could not take near the top goes into it at once', () => {
    const c = chat([1200, ...Array<number>(9).fill(120)]);
    c.scroll(1500);
    c.quiet();
    // Swiping up; line 0, at its estimate, is drawn 700 shorter: kept by the shift.
    c.swipe(-8, () => c.resize(0, 500, false));
    expect(c.lift()).toBe(700);
    const before = c.onScreenTop(5);
    // Still swiping: 1,192 of scroll still holds it.
    c.swipe(-300);
    expect(c.lift()).toBe(700);
    // Down to where the scroll would have under half a screen left once it took it.
    c.swipe(-150);
    expect(c.lift()).toBe(0);
    expect(c.scroller.scrollTop).toBe(1042 - 700);
    expect(c.onScreenTop(5)).toBe(before + 450);
  });

  it('a write the scrolling thread puts back is written again', () => {
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    c.quiet();
    c.swipe(-250);
    const before = c.onScreenTop(5);
    c.resize(0, 720, false);
    c.shift(600);
    // A frame later the thread puts back the position it had, less a step.
    c.scroll(-608);
    expect(c.scroller.scrollTop).toBe(942);
    expect(c.onScreenTop(5)).toBe(before + 8);
  });

  // Mid-swipe the thread put a page's write back for one to three frames, and
  // those frames painted the new page's undrawn top: the whole column blank.
  it("mid-swipe, the box holds still for the page's write, then scrolls again; at rest it never stops", () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const tick = () => frames.splice(0).forEach((cb) => cb(0));
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    c.swipe(-8);
    tick();
    c.resize(0, 720, false);
    c.shift(600);
    expect(c.scroller.style.overflowY).toBe('hidden');
    expect(c.scroller.scrollTop).toBe(1192);
    tick();
    expect(c.scroller.style.overflowY).toBe('hidden');
    tick();
    expect(c.scroller.style.overflowY).toBe('');
    c.quiet();
    c.shift(120);
    expect(c.scroller.style.overflowY).toBe('');
  });

  // WebKit decides which skipped lines to draw before a frame's last layout: a
  // shift or a page of older lines landing in that layout brought lines it
  // had judged far on screen, painted blank for a frame (the whole chat column),
  // then at their real height, moved. Lines near the place, by where they are
  // painted, are drawn ahead.
  it('lines within a screen and a half of the view, where they are painted, are drawn ahead', () => {
    const c = chat(Array<number>(60).fill(120));
    const drawnAhead = () =>
      Array.from({ length: 60 }, (_, i) => i).filter((i) => c.row(i).hasAttribute(NEAR_ATTR));
    // The view is 100..900; a screen and a half (1,200) past it each way.
    const expected = () =>
      Array.from({ length: 60 }, (_, i) => i).filter(
        (i) => c.onScreenTop(i) + 120 >= 100 - 1200 && c.onScreenTop(i) <= 900 + 1200
      );
    c.scroll(1800);
    expect(drawnAhead()).toEqual(expected());
    expect(drawnAhead()).not.toContain(0);
    expect(drawnAhead()).not.toContain(59);
    // Mid-swipe a line above is drawn 1,192 high: kept by the shift (-1,072),
    // and the lines drawn ahead follow where the shift paints them.
    c.quiet();
    c.swipe(-8, () => c.resize(10, 1192, false));
    c.resize(10, 1192);
    expect(c.lift()).toBe(-1072);
    expect(drawnAhead()).toEqual(
      Array.from({ length: 60 }, (_, i) => i).filter(
        (i) =>
          c.onScreenTop(i) + (i === 10 ? 1192 : 120) >= 100 - 1200 && c.onScreenTop(i) <= 900 + 1200
      )
    );
  });

  it('at rest, a page of older lines kept in place moves the scroll', () => {
    const c = chat(Array<number>(10).fill(120));
    c.scroll(600);
    c.quiet();
    const before = c.onScreenTop(5);
    c.resize(0, 720, false);
    c.shift(600);
    expect(c.scroller.scrollTop).toBe(1200);
    expect(c.lift()).toBe(0);
    expect(c.onScreenTop(5)).toBe(before);
  });
});
