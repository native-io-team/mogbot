/**
 * Reading back up a long chat in WebKit, what's on screen stays put while the
 * lines above it are drawn at their real height (#2, "jumps far up"). WebKit
 * draws the lines a scroll uncovers in the first layout after it, often with
 * no resize report, so the line the reader is on is held by position, from
 * the frame before.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useRowAnchoring } from './useRowAnchoring';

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
  vi.restoreAllMocks();
});

/**
 * A scroller 800 high with its top edge at 100, over rows of these heights,
 * laid out one under another; a row's place on screen follows the scroll.
 */
function chat(heights: number[], following = false) {
  const scroller = document.createElement('div');
  const content = document.createElement('div');
  scroller.append(content);
  document.body.append(scroller);
  let scrollTop = 0;
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => scrollTop,
    set: (v: number) => {
      scrollTop = v;
    },
  });
  scroller.getBoundingClientRect = () => ({ top: 100, bottom: 900 }) as DOMRect;
  const rows = heights.map((_, i) => {
    const el = document.createElement('div');
    el.getBoundingClientRect = () => {
      const top = 100 - scrollTop + heights.slice(0, i).reduce((a, b) => a + b, 0);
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
    settle: () => result.current(),
    /** What the browser says of a line: skipped at its estimate, or drawn. */
    skip(i: number, skipped = true) {
      rows[i].dispatchEvent(
        Object.assign(new Event('contentvisibilityautostatechange', { bubbles: true }), { skipped })
      );
    },
    onScreenTop: (i: number) => rows[i].getBoundingClientRect().top,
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
    c.resize(0, 720, false);
    c.scroller.scrollTop += 600;
    c.settle();
    c.scroller.dispatchEvent(new Event('scroll'));
    expect(c.scroller.scrollTop).toBe(1200);
    expect(c.onScreenTop(5)).toBe(before);
  });
});
