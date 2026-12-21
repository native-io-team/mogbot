/**
 * A rejected command is a plain object, so `String(error)` in a log line or a
 * toast writes "[object Object]" in place of the cause (#63, #87). Say it with
 * `errorText`.
 */
import { describe, expect, it } from 'vitest';
import { plainContext } from './logger';
import { TimeoutError } from './withTimeout';

const sources = import.meta.glob<string>(
  ['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!../harness/**'],
  { query: '?raw', import: 'default', eager: true }
);

describe('errors in logs and toasts', () => {
  it('are never String(error)', () => {
    const bad =
      /\b(?:error|err|reason): [^,}\n]*String\((?:error|err|e)\)|(?:showToast|toastError)\([^;]*String\((?:error|err|e)\)/;
    const found = Object.entries(sources)
      .filter(([, text]) => bad.test(text))
      .map(([path]) => path);
    expect(found).toEqual([]);
  });

  it("keep an Error's message in the context a report carries (#118)", () => {
    const context = plainContext({ error: new TimeoutError('Full setup status', 20000), n: 1 });
    expect(JSON.parse(JSON.stringify(context))).toEqual({
      error: { name: 'TimeoutError', message: 'Full setup status timed out after 20000ms' },
      n: 1,
    });
  });
});
