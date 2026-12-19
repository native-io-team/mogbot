import { describe, expect, it } from 'vitest';
import { fitRow, rowOverflows } from './useFitLevel';

/** A row whose content is `widths[level]` wide in a box `room` wide. */
function row(room: number, widths: number[]) {
  const el = document.createElement('div');
  Object.defineProperty(el, 'clientWidth', { get: () => room });
  Object.defineProperty(el, 'scrollWidth', {
    get: () => widths[Number(el.dataset.fit ?? 0)] ?? widths[widths.length - 1],
  });
  return el;
}

describe('fitRow', () => {
  it('keeps the full layout when it fits', () => {
    const el = row(600, [580, 400, 300, 200]);
    expect(fitRow(el, 3)).toBe(0);
    expect(el.dataset.fit).toBe('0');
  });

  it('steps down only as far as it must', () => {
    const el = row(420, [580, 460, 380, 200]);
    expect(fitRow(el, 3)).toBe(2);
    expect(el.dataset.fit).toBe('2');
  });

  it('goes back to the full layout when there is room again', () => {
    let room = 300;
    const el = document.createElement('div');
    Object.defineProperty(el, 'clientWidth', { get: () => room });
    Object.defineProperty(el, 'scrollWidth', {
      get: () => [580, 460, 380, 200][Number(el.dataset.fit)],
    });
    expect(fitRow(el, 3)).toBe(3);
    room = 900;
    expect(fitRow(el, 3)).toBe(0);
  });

  it('stops at the tightest layout when nothing fits', () => {
    const el = row(100, [580, 460, 380, 200]);
    expect(fitRow(el, 3)).toBe(3);
  });

  it('counts a group that overflows its own box, not just the row', () => {
    const el = row(600, [500]);
    const group = document.createElement('div');
    Object.defineProperty(group, 'clientWidth', { get: () => 20 });
    Object.defineProperty(group, 'scrollWidth', { get: () => 90 });
    el.appendChild(group);
    expect(rowOverflows(el)).toBe(true);
  });

  it('counts text that should read whole being cut short', () => {
    const el = row(600, [500]);
    const name = document.createElement('span');
    name.className = 'name';
    Object.defineProperty(name, 'clientWidth', { get: () => 4 });
    Object.defineProperty(name, 'scrollWidth', { get: () => 45 });
    el.appendChild(name);
    expect(rowOverflows(el, '.name')).toBe(true);
    expect(rowOverflows(el)).toBe(true); // a direct child, cut
    const inner = row(600, [500]);
    const wrap = document.createElement('div');
    wrap.appendChild(name);
    inner.appendChild(wrap);
    expect(rowOverflows(inner)).toBe(false);
    expect(rowOverflows(inner, '.name')).toBe(true);
  });
});
