import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scrollsTheChat, useFollowBottom } from './useAgentMotion';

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
  return { el, content, away: () => height - 400 - top, setTop: (v: number) => (top = v) };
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

// #2: an Allow folds the card's buttons into "Allowed" at the bottom of the
// chat. The browser clamped the scroll and every line on screen dropped.
describe('useFollowBottom: something shrinking at the bottom', () => {
  let resize: (entries: unknown[]) => void = () => {};
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: (entries: unknown[]) => void) {
          resize = cb;
        }
        observe() {}
        disconnect() {}
      }
    );
  });

  /** Content `contentH` tall plus whatever room the hook holds, in a 400px view. */
  function chat(contentH = 2000) {
    const el = document.createElement('div');
    const content = document.createElement('div');
    el.append(content);
    document.body.append(el);
    let h = contentH;
    let top = 0;
    const held = () => parseFloat(content.style.getPropertyValue('--agent-chat-hold')) || 0;
    const total = () => h + held();
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: total });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 400 });
    Object.defineProperty(el, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, Math.min(v, total() - 400));
      },
    });
    el.scrollTo = vi.fn() as unknown as typeof el.scrollTo;
    top = total() - 400;
    /** The content becomes `next` tall: the browser clamps, then the observer reports. */
    const setHeight = (next: number) => {
      h = next;
      top = Math.min(top, total() - 400);
      resize([{ target: content, contentRect: { height: next } }]);
    };
    resize([{ target: content, contentRect: { height: h } }]);
    return { el, content, setHeight, top: () => top, held };
  }

  it('keeps every line on screen where it was, then lets the room go', () => {
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockReturnValue(5000);
    const s = chat();
    const atBottom = { current: true };
    renderHook(() => useFollowBottom({ current: s.el }, { current: s.content }, atBottom));
    resize([{ target: s.content, contentRect: { height: 2000 } }]);
    const before = s.top();
    s.setHeight(1931); // the buttons folded into "Allowed": 69px shorter
    expect(s.top()).toBe(before);
    expect(s.held()).toBe(69);
    expect(s.content.dataset.holdEasing).toBeUndefined();
    vi.advanceTimersByTime(800);
    expect(s.held()).toBe(0);
    expect(s.content.dataset.holdEasing).toBe('');
  });

  it('lets a line that arrives fill the room instead', () => {
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockReturnValue(5000);
    const s = chat();
    renderHook(() => useFollowBottom({ current: s.el }, { current: s.content }, { current: true }));
    resize([{ target: s.content, contentRect: { height: 2000 } }]);
    s.setHeight(1931);
    const before = s.top();
    s.setHeight(1981); // a 50px line lands
    expect(s.held()).toBe(19);
    expect(s.top()).toBe(before);
  });

  // 1.1.3: "I have to click Jump to latest like 10 times to get to the bottom."
  it('Jump to latest from far up: one click lands on the bottom and stays as rows below grow', () => {
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockReturnValue(5000);
    const s = chat(20_000);
    const atBottom = { current: false };
    const { result } = renderHook(() =>
      useFollowBottom({ current: s.el }, { current: s.content }, atBottom)
    );
    resize([{ target: s.content, contentRect: { height: 20_000 } }]);
    s.el.scrollTop = 0;
    // The reader wheeled up a moment before the click.
    s.el.dispatchEvent(new WheelEvent('wheel'));
    result.current.toBottom();
    expect(atBottom.current).toBe(true);
    expect(s.top()).toBe(20_000 - 400);
    // The lines it lands among are drawn at their real height, then a picture loads.
    s.setHeight(20_900);
    expect(s.top()).toBe(20_900 - 400);
    s.setHeight(21_250);
    expect(s.top()).toBe(21_250 - 400);
  });

  it('Jump to latest from a screen away glides, and lands even if the glide is dropped', () => {
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockReturnValue(5000);
    const s = chat(2000);
    const atBottom = { current: false };
    const { result } = renderHook(() =>
      useFollowBottom({ current: s.el }, { current: s.content }, atBottom)
    );
    s.el.scrollTop = 1100;
    const glide = vi.fn();
    s.el.scrollTo = glide as unknown as typeof s.el.scrollTo;
    result.current.toBottom();
    expect(glide).toHaveBeenCalledWith({ top: 1600, behavior: 'smooth' });
    vi.advanceTimersByTime(600);
    expect(s.top()).toBe(1600);
  });

  it('holds nothing when the reader is up the chat, or for a new page', () => {
    vi.spyOn(performance, 'now').mockReturnValue(5000);
    const s = chat();
    const atBottom = { current: false };
    renderHook(() => useFollowBottom({ current: s.el }, { current: s.content }, atBottom));
    resize([{ target: s.content, contentRect: { height: 2000 } }]);
    s.setHeight(1931);
    expect(s.held()).toBe(0);
    atBottom.current = true;
    s.setHeight(1000); // a shorter conversation: more than half the view
    expect(s.held()).toBe(0);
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

// useRowAnchoring has its own tests, against a laid-out list (useRowAnchoring.test.ts).
