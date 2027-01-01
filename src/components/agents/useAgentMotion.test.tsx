import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OPEN_PIN_EVERY_MS,
  OPEN_PIN_FOR_MS,
  scrollsTheChat,
  useFollowBottom,
} from './useAgentMotion';
import { useRowAnchoring } from './useRowAnchoring';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A scroller whose geometry the test sets: content `height` tall, a 400px view. */
function scroller(height = 2000) {
  const el = document.createElement('div');
  const content = document.createElement('div');
  el.append(content);
  document.body.append(el);
  let top = 0;
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 400 });
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = Math.max(0, Math.min(v, height - 400));
    },
  });
  // A smooth scroll that never arrives: WebKit dropping it mid-way.
  el.scrollTo = vi.fn() as unknown as typeof el.scrollTo;
  return {
    el,
    content,
    away: () => height - 400 - top,
    setTop: (v: number) => (top = v),
    /** The content grows (or shrinks) to `v`, as a late image or row does. */
    grow: (v: number) => (height = v),
  };
}

describe('useFollowBottom', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
  });

  // performance.now() starts at 0 on page load: a chat opened in the first
  // second (the Chief, at launch) must not read that as the reader scrolling.
  it('counts no scroll as the reader’s before any input', () => {
    vi.spyOn(performance, 'now').mockReturnValue(300);
    const { result } = renderHook(() =>
      useFollowBottom({ current: null }, { current: null }, { current: true })
    );
    expect(result.current.readerScrolled()).toBe(false);
  });

  // Observed: a chat at the bottom stopped short of a new approval card.
  it('lands on the bottom when a glide to a new card is cut short', () => {
    vi.useFakeTimers();
    const s = scroller();
    s.setTop(1200);
    const { result } = renderHook(() =>
      useFollowBottom({ current: s.el }, { current: s.content }, { current: true })
    );
    result.current.follow(true);
    expect(s.away()).toBe(400);
    vi.advanceTimersByTime(600);
    expect(s.away()).toBe(0);
  });

  it('leaves the chat where the reader took it during the glide', () => {
    vi.useFakeTimers();
    const s = scroller();
    s.setTop(1200);
    const atBottom = { current: true };
    const { result } = renderHook(() =>
      useFollowBottom({ current: s.el }, { current: s.content }, atBottom)
    );
    result.current.follow(true);
    s.el.dispatchEvent(new WheelEvent('wheel'));
    atBottom.current = false;
    vi.advanceTimersByTime(600);
    expect(s.away()).toBe(400);
  });

  // Observed: the Chief's chat opened part-way up on an old result card, as
  // its images and rows grew after first paint, with no frame or observer
  // to catch it (a window behind others).
  it('keeps a just-opened chat on its newest line as content grows after the last timer', () => {
    vi.useFakeTimers();
    let resized: () => void = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resized = cb;
        }
        observe() {}
        disconnect() {}
      }
    );
    const s = scroller();
    const atBottom = { current: true };
    renderHook(() => useFollowBottom({ current: s.el }, { current: s.content }, atBottom));
    vi.advanceTimersByTime(OPEN_PIN_FOR_MS + 1000);
    // A result card's images and the living page land well after opening.
    s.grow(5000);
    resized();
    expect(s.away()).toBe(0);
    // Until the reader scrolls up themselves.
    atBottom.current = false;
    s.setTop(1000);
    s.grow(6000);
    resized();
    expect(s.el.scrollTop).toBe(1000);
  });

  it('stays on the newest line through growth after opening, until the reader scrolls', () => {
    vi.useFakeTimers();
    const s = scroller();
    const atBottom = { current: true };
    const { result } = renderHook(() =>
      useFollowBottom({ current: s.el }, { current: s.content }, atBottom)
    );
    result.current.follow(false);
    expect(s.el.scrollTop).toBe(1600);
    // A result card's image finishes: its load event, no observer.
    s.grow(2600);
    const img = document.createElement('img');
    s.content.append(img);
    img.dispatchEvent(new Event('load'));
    expect(s.el.scrollTop).toBe(2200);
    // Rows drawn at their real height a moment later: the timers catch it.
    s.grow(3100);
    vi.advanceTimersByTime(OPEN_PIN_EVERY_MS);
    expect(s.el.scrollTop).toBe(2700);
    // The window comes back to the front after more grew.
    s.grow(3300);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(s.el.scrollTop).toBe(2900);
    // The reader scrolled up: what grows after that leaves them there.
    atBottom.current = false;
    s.setTop(500);
    s.grow(4000);
    img.dispatchEvent(new Event('load'));
    window.dispatchEvent(new Event('focus'));
    expect(s.el.scrollTop).toBe(500);
  });

  // Launched behind other windows: no observer, no frames. A result card's
  // phone screenshots load, are measured, and only then grow tall.
  it('keeps following through layout growth with no reader input, observer or not', () => {
    vi.useFakeTimers();
    const s = scroller();
    const atBottom = { current: true };
    const { result } = renderHook(() =>
      useFollowBottom({ current: s.el }, { current: s.content }, atBottom)
    );
    result.current.follow(false);
    expect(s.el.scrollTop).toBe(1600);
    // The picture loads; its shape is drawn a moment later.
    const img = document.createElement('img');
    s.content.append(img);
    img.dispatchEvent(new Event('load'));
    setTimeout(() => s.grow(3200), 20);
    vi.advanceTimersByTime(300);
    expect(s.away()).toBe(0);
    // Late growth, seconds in: the open pin brings it back.
    s.grow(4000);
    vi.advanceTimersByTime(OPEN_PIN_EVERY_MS);
    expect(s.away()).toBe(0);
    // Growth is never the reader leaving, even just after a press on the scroller.
    s.el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    s.grow(4500);
    expect(result.current.readerLeft()).toBe(false);
    // Moving the scroll up is.
    s.setTop(1000);
    expect(result.current.readerLeft()).toBe(true);
  });

  it('pins on a timer only for the first seconds after opening', () => {
    vi.useFakeTimers();
    const s = scroller();
    renderHook(() => useFollowBottom({ current: s.el }, { current: s.content }, { current: true }));
    vi.advanceTimersByTime(OPEN_PIN_FOR_MS + OPEN_PIN_EVERY_MS * 2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts a press on a card’s button as no scroll, the scrollbar as one', () => {
    const s = scroller();
    const button = document.createElement('button');
    s.content.append(button);
    const { result } = renderHook(() =>
      useFollowBottom({ current: s.el }, { current: s.content }, { current: true })
    );
    button.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(result.current.readerScrolled()).toBe(false);
    s.el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(result.current.readerScrolled()).toBe(true);
  });
});

describe('scrollsTheChat', () => {
  const on = (tag: string) => document.createElement(tag);
  it('is a scrolling key outside a field or button', () => {
    expect(scrollsTheChat({ key: 'PageUp', target: on('div') })).toBe(true);
    expect(scrollsTheChat({ key: 'ArrowUp', target: on('div') })).toBe(true);
    expect(scrollsTheChat({ key: 'a', target: on('div') })).toBe(false);
    expect(scrollsTheChat({ key: 'Enter', target: on('div') })).toBe(false);
    expect(scrollsTheChat({ key: ' ', target: on('button') })).toBe(false);
    expect(scrollsTheChat({ key: 'ArrowUp', target: on('textarea') })).toBe(false);
  });
});

describe('useRowAnchoring', () => {
  it('moves the view for a row above it, but never while following the bottom', () => {
    let report: (entries: unknown[]) => void = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: (entries: unknown[]) => void) {
          report = cb;
        }
        observe() {}
        disconnect() {}
      }
    );
    const s = scroller();
    const row = document.createElement('div');
    s.content.append(row);
    // Wholly above the view.
    row.getBoundingClientRect = () => ({ bottom: -50 }) as DOMRect;
    const following = { current: true };
    renderHook(() => useRowAnchoring({ current: s.el }, { current: s.content }, following, true));
    const resize = (h: number) => report([{ target: row, contentRect: { height: h } }]);
    s.setTop(1600);
    resize(300);
    // A card above folding into a receipt: the bottom stays the bottom.
    resize(100);
    expect(s.away()).toBe(0);
    // Reading up: the row's change is taken out, so the view stays still.
    following.current = false;
    s.setTop(800);
    resize(300);
    expect(s.el.scrollTop).toBe(1000);
  });
});
