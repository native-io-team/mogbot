/**
 * H-13: a result card reads as one piece. The file list, the live preview row
 * and the checks block draw no outline of their own; the checks keep a single
 * hairline above them. Reads the stylesheet, since the layout needs the harness.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve('src/styles/features/agents-results.css'), 'utf8');
const rule = (selector: string) => {
  const found = css.match(new RegExp(`${selector.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`));
  expect(found, `rule for ${selector}`).not.toBeNull();
  return found![1];
};

describe('result card rows', () => {
  it('the file list draws no outline of its own', () => {
    const body = rule('.agent-result__items');
    expect(body).toMatch(/border:\s*0;/);
    expect(body).not.toMatch(/border:\s*var\(--border-width-default\) solid/);
  });

  it('the live preview row is a row of the card, not a box', () => {
    const body = rule('.agent-result__preview');
    expect(body).not.toMatch(/border(-[a-z]+)?:\s*var\(--border-width-default\) solid/);
  });

  it('the checks block keeps one hairline above, not a full box', () => {
    const body = rule('.agent-result__checks');
    expect(body).toMatch(/border-top:\s*var\(--border-width-default\) solid/);
    expect(body).not.toMatch(/(^|;|\s)border:\s*var\(--border-width-default\) solid/);
    expect(body).not.toMatch(/border-(bottom|left|right):\s*var\(--border-width-default\) solid/);
  });
});
