/**
 * A chat opened while its window is behind others (a launch or relaunch with
 * another app in front) showed its header and composer but a blank message
 * area: the lines were in the DOM and the accessibility tree, held at opacity
 * 0 by the open fade, which WebKit suspends in a hidden window. The lines
 * must never wait on a frame, an observer or an animation to be seen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { FADE_BACKSTOP_MS, fadeOnOpen } from '../../lib/chatMount';
import { useArrivals, useNewKeys, useOpenFade, usePresence } from './useAgentMotion';

const fsModule = 'node:fs';
const { readFileSync, readdirSync } = (await import(/* @vite-ignore */ fsModule)) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
  readdirSync: (path: string) => string[];
};

const doc = (visibilityState: DocumentVisibilityState, focused: boolean) => ({
  visibilityState,
  hasFocus: () => focused,
});

describe('fadeOnOpen', () => {
  it('never fades a chat opened in a hidden window', () => {
    expect(fadeOnOpen(doc('hidden', false))).toBe(false);
    expect(fadeOnOpen(doc('hidden', true))).toBe(false);
  });
  it('never fades a chat opened while another app is in front', () => {
    expect(fadeOnOpen(doc('visible', false))).toBe(false);
  });
  it('fades only in a visible, focused window', () => {
    expect(fadeOnOpen(doc('visible', true))).toBe(true);
  });
  it('does not fade when it cannot tell', () => {
    expect(
      fadeOnOpen({
        visibilityState: 'visible',
        hasFocus: () => {
          throw new Error('no');
        },
      })
    ).toBe(false);
  });
});

describe('useOpenFade, with no frame or observer ever delivered', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // A hidden window: no frames, no intersection or resize callbacks.
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('IntersectionObserver', undefined);
    vi.stubGlobal('ResizeObserver', undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens unfaded (lines at full strength) in a window behind others', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const { result } = renderHook(() => useOpenFade());
    expect(result.current).toBe(false);
  });

  it('takes the fade off on a plain timer, not a frame or animation end', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { result } = renderHook(() => useOpenFade());
    expect(result.current).toBe(true);
    act(() => {
      vi.advanceTimersByTime(FADE_BACKSTOP_MS);
    });
    expect(result.current).toBe(false);
  });
});

describe('the message area has no animation of its own without data-fade', () => {
  const dir = 'src/styles/features';
  const css = readdirSync(dir)
    .filter((f) => /^agents?[-.].*\.css$/.test(f))
    .map((f) => readFileSync(`${dir}/${f}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))
    .join('\n');
  // Every rule whose selector ends on the chat's own containers.
  const container =
    /(^|[\s,>])\.(agent-chat|agent-chat__scroll|agent-chat__messages)((?:\[[^\]]*\]|:[\w-]+(?:\([^)]*\))?)*)\s*$/;

  it('animates the chat containers only behind [data-fade]', () => {
    const offenders: string[] = [];
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/(^|;|\s)animation(-name)?\s*:/.test(m[2])) continue;
      if (/animation\s*:\s*none/.test(m[2])) continue;
      for (const sel of m[1].split(',').map((s) => s.trim())) {
        const hit = sel.match(container);
        if (hit && !hit[3].includes('[data-fade]')) offenders.push(sel);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('what arrives while nobody can see the window', () => {
  afterEach(() => vi.restoreAllMocks());
  const seen = (focused: boolean) => vi.spyOn(document, 'hasFocus').mockReturnValue(focused);

  it('a line that arrives unseen is simply there, and stays so once the window is back', () => {
    seen(false);
    const { result, rerender } = renderHook(({ ids }) => useArrivals(ids), {
      initialProps: { ids: ['a'] },
    });
    rerender({ ids: ['a', 'b'] });
    expect(result.current('b')).toBe(false);
    seen(true);
    rerender({ ids: ['a', 'b'] });
    expect(result.current('b')).toBe(false);
    rerender({ ids: ['a', 'b', 'c'] });
    expect(result.current('c')).toBe(true);
  });

  it('a row that joins a list unseen does not wait on an entrance', () => {
    seen(false);
    const { result, rerender } = renderHook(({ keys }) => useNewKeys(keys), {
      initialProps: { keys: ['a'] },
    });
    rerender({ keys: ['b', 'a'] });
    expect(result.current('b')).toBe(false);
    seen(true);
    rerender({ keys: ['c', 'b', 'a'] });
    expect(result.current('c')).toBe(true);
  });

  it('the live row appears without its entrance when unseen, with it when seen', () => {
    seen(false);
    const hidden = renderHook(({ on }) => usePresence(on), { initialProps: { on: false } });
    hidden.rerender({ on: true });
    expect(hidden.result.current).toMatchObject({ mounted: true, entering: false });
    seen(true);
    const shown = renderHook(({ on }) => usePresence(on), { initialProps: { on: false } });
    shown.rerender({ on: true });
    expect(shown.result.current).toMatchObject({ mounted: true, entering: true });
  });
});
