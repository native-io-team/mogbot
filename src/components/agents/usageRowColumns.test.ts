import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Paths from the repo root, where Vitest runs.
const css = readFileSync('src/styles/features/usage-view.css', 'utf8');

/** The rules inside the Settings-width container query (max-width: 48rem). */
function settingsWidth(): string {
  const at = css.indexOf('@container usage-panel (max-width: 48rem)');
  const next = css.indexOf('@container', at + 1);
  return at < 0 ? '' : css.slice(at, next < 0 ? undefined : next);
}

describe('Accounts & usage rows at Settings width', () => {
  // Hunt H-17: names were cut ("Claude M…") while the row had room, because the
  // thin bar kept its column whenever no row carried an action.
  it('drops the bar column on every list so the name gets the room', () => {
    const q = settingsWidth();
    const at = q.indexOf('\n  .usage-row {');
    const plain = q.slice(at, q.indexOf('}', at));
    expect(plain).toContain('minmax(0, 1fr)');
    expect(plain).not.toContain('--usage-row-bar-width');
    expect(q).toMatch(/\.usage-row__bar,[^{]*\{\s*display: none;/);
  });
});

describe('the action column at Settings width', () => {
  // H-17, Designer: the name takes 1em from the action column, never from
  // state (its widest pill, "Starts new work", needs the full 9.75em) or refill.
  it('gives the name 1em of the action column and leaves state whole', () => {
    const q = settingsWidth();
    expect(q).toMatch(/\.usage-rows__list \{\s*--usage-row-action-width: 7em;/);
    expect(q).not.toContain('--usage-row-state-width:');
    expect(q).not.toContain('--usage-row-refill-width:');
  });
});

describe('the account name at Settings width', () => {
  // H-17, Designer: "Claude Code account" wraps after "Claude Code" rather than
  // being cut, so no more room is taken from the action or left columns.
  it('wraps at a word instead of ending in an ellipsis', () => {
    const q = settingsWidth();
    const at = q.indexOf('.usage-row__name-text {');
    expect(at).toBeGreaterThan(-1);
    const rule = q.slice(at, q.indexOf('}', at));
    expect(rule).toContain('white-space: normal;');
    expect(rule).toContain('text-overflow: clip;');
  });
});
