import { describe, expect, it } from 'vitest';
import { splitRecipient } from './draftCard';
import { previewText } from './preview';
import { FIGURE, isFigure } from './tables';

// MOG-16: three regexes in this package slowed down quadratically (or worse) on long runs of
// whitespace, so a crafted message could hang the phone. Each timed case below took seconds
// before the fix and takes well under a millisecond after it.
function fastEnough(run: () => unknown, limitMs = 250): void {
  const started = performance.now();
  run();
  expect(performance.now() - started).toBeLessThan(limitMs);
}

describe('phone protocol regexes stay linear on whitespace (MOG-16)', () => {
  it('a long whitespace line before text is not a table separator, and is quick to classify', () => {
    const line = `${' '.repeat(3000)}x`;
    fastEnough(() => previewText(line));
    expect(previewText(`| --- |\nkept`)).toBe('kept');
  });

  it('a recipient with a long run of spaces and no address is split quickly', () => {
    const target = `${' '.repeat(3000)}x`;
    fastEnough(() => splitRecipient(target));
    expect(splitRecipient(target)).toEqual({ name: '', address: target.trim() });
  });

  // isFigure caps its input at 32 characters, so the regex itself is only a second line of
  // defence; test the regex directly.
  it('a long run of spaces after an opening bracket is not a figure, and is rejected quickly', () => {
    const cell = `(${' '.repeat(3000)}x`;
    fastEnough(() => FIGURE.test(cell));
    expect(FIGURE.test(cell)).toBe(false);
  });
});

describe('the same inputs still split and classify as before (MOG-16)', () => {
  it('splits a name and address, with or without quotes', () => {
    expect(splitRecipient('Jo Lee <jo@x.test>')).toEqual({ name: 'Jo Lee', address: 'jo@x.test' });
    expect(splitRecipient('"Lee, Jo" <jo@x.test>')).toEqual({ name: 'Lee, Jo', address: 'jo@x.test' });
    expect(splitRecipient('  "Jo"   <  jo@x.test  >  ')).toEqual({ name: 'Jo', address: 'jo@x.test' });
  });

  it('treats a bare address as no name', () => {
    expect(splitRecipient('jo@x.test')).toEqual({ name: '', address: 'jo@x.test' });
    expect(splitRecipient('  <a@b.test>  ')).toEqual({ name: '', address: 'a@b.test' });
  });

  it('recognises figures with sign, currency and unit in any of the usual places', () => {
    expect(isFigure('$1,200')).toBe(true);
    expect(isFigure('-12%')).toBe(true);
    expect(isFigure('(€3.5k)')).toBe(true);
    expect(isFigure('- $ 5')).toBe(true);
    expect(isFigure('+ £ 7 bn')).toBe(true);
    expect(isFigure('Acme')).toBe(false);
  });
});
