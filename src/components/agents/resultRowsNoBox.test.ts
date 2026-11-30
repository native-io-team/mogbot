/**
 * H-13: a result card's file rows are rows of the card, not a boxed list.
 * The list's own outline (and the preview row inside it) went red when the
 * border came back. Reads the stylesheet, since the layout needs the harness.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve('src/styles/features/agents-results.css'), 'utf8');

describe('result card rows', () => {
  it('the file list draws no outline of its own', () => {
    const rule = css.match(/\.agent-result__items \{([^}]*)\}/);
    expect(rule, 'rule for the file list').not.toBeNull();
    expect(rule![1]).toMatch(/border:\s*0;/);
    expect(rule![1]).not.toMatch(/border:\s*var\(--border-width-default\) solid/);
  });
});
