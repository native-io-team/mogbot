import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flashRow } from './flashRow';

function animationEnd(el: HTMLElement, name: string) {
  const e = new Event('animationend') as AnimationEvent;
  Object.defineProperty(e, 'animationName', { value: name });
  el.dispatchEvent(e);
}

describe('flashRow', () => {
  let row: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    row = document.createElement('div');
    document.body.appendChild(row);
  });
  afterEach(() => {
    row.remove();
    vi.useRealTimers();
  });

  it('marks the row and clears it when the ring animation ends', () => {
    flashRow(row);
    expect(row.hasAttribute('data-flash')).toBe(true);
    animationEnd(row, 'agents-motion-flash');
    expect(row.hasAttribute('data-flash')).toBe(false);
  });

  it('does not clear on a timer: the mark stays while the ring runs', () => {
    flashRow(row);
    vi.advanceTimersByTime(5000);
    expect(row.hasAttribute('data-flash')).toBe(true);
  });

  it('ignores animationend from other animations', () => {
    flashRow(row);
    animationEnd(row, 'some-other-animation');
    expect(row.hasAttribute('data-flash')).toBe(true);
  });

  it('a second flash detaches the first flash listener', () => {
    flashRow(row);
    const off = vi.spyOn(row, 'removeEventListener');
    flashRow(row);
    expect(off).toHaveBeenCalledWith('animationend', expect.any(Function));
    off.mockRestore();
  });

  it('a second flash restarts the ring and still clears on its own end', () => {
    flashRow(row);
    flashRow(row);
    animationEnd(row, 'agents-motion-flash');
    expect(row.hasAttribute('data-flash')).toBe(false);
  });
});
