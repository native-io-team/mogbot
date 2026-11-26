import { describe, expect, it, vi } from 'vitest';
import { toastFailure } from './toastFailure';

describe('toastFailure', () => {
  it('shows a caught error in its own words and marks a by-design refusal expected', () => {
    const show = vi.fn();
    toastFailure(show, { type: 'Other', message: 'Files is a folder.', expected: true });
    expect(show).toHaveBeenCalledWith('Files is a folder.', 'error', undefined, {
      expected: true,
    });
  });

  it('leaves a real failure reportable', () => {
    const show = vi.fn();
    toastFailure(show, { type: 'Other', message: 'Disk is full' });
    expect(show).toHaveBeenCalledWith('Disk is full', 'error', undefined, { expected: false });
    toastFailure(show, new Error('boom'));
    expect(show).toHaveBeenLastCalledWith('boom', 'error', undefined, { expected: false });
  });

  it('leads with the prefix without changing the rest', () => {
    const show = vi.fn();
    toastFailure(show, 'nope', 'Failed to save: ');
    expect(show).toHaveBeenCalledWith('Failed to save: nope', 'error', undefined, {
      expected: false,
    });
  });

  it('reads the flag off the cause of an Error made from a rejected command', () => {
    const show = vi.fn();
    const err = Object.assign(new Error('That import has already ended.'), {
      cause: { type: 'Other', message: 'That import has already ended.', expected: true },
    });
    toastFailure(show, err);
    expect(show).toHaveBeenCalledWith('That import has already ended.', 'error', undefined, {
      expected: true,
    });
  });

  it('never prints [object Object]', () => {
    const show = vi.fn();
    const loop: Record<string, unknown> = { code: 3 };
    loop.self = loop;
    toastFailure(show, loop);
    expect((show.mock.calls[0] as string[])[0]).not.toContain('[object Object]');
  });

  it('treats a project folder that is gone as expected, whatever its flag', () => {
    const show = vi.fn();
    toastFailure(show, {
      type: 'Other',
      message: "The folder 'x' no longer exists — it may have been moved, renamed, or deleted",
    });
    expect(show.mock.calls[0][3]).toEqual({ expected: true });
  });
});
