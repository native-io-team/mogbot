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

/** The rules inside the narrow container query (max-width: 34rem). */
function narrow(): string {
  const at = css.indexOf('@container usage-panel (max-width: 34rem)');
  const next = css.indexOf('@container', at + 1);
  return at < 0 ? '' : css.slice(at, next < 0 ? undefined : next);
}

describe('the account rows below 34rem', () => {
  // Hunt H-25: at 400 px the name column was empty in every row; Designer: the
  // name on its own line, the whole row wide, its figures on a line under it.
  it('gives the name a line of its own and puts the figures under it', () => {
    const q = narrow();
    expect(q).toContain("'cap who'");
    expect(q).toContain("'. figures'");
    expect(q).toContain('grid-template-columns: var(--usage-cap-size) minmax(0, 1fr);');
    const at = q.indexOf('.usage-row__figures {');
    const rule = q.slice(at, q.indexOf('}', at));
    expect(rule).toContain('flex-wrap: wrap;');
  });

  it('keeps the figures as the row’s own columns when wide', () => {
    const at = css.indexOf('.usage-row__figures {');
    expect(css.slice(at, css.indexOf('}', at))).toContain('display: contents;');
  });
});

describe('the Accounts header', () => {
  // Hunt H-26: at 400 px "Accounts" sat between the two stacked Add buttons.
  // Designer: the title on its own line, the buttons under it at the left.
  it('lets the Add buttons go under the title when they don’t fit beside it', () => {
    const at = css.indexOf('\n.usage-section__head {');
    const rule = css.slice(at, css.indexOf('}', at));
    expect(rule).toContain('flex-wrap: wrap;');
  });

  it('lines the buttons’ icons up with the title', () => {
    const at = css.indexOf('.usage-section__head .usage-add__buttons {');
    expect(at).toBeGreaterThan(-1);
    expect(css.slice(at, css.indexOf('}', at))).toContain(
      'margin-left: calc(var(--button-padding) * -1);'
    );
  });

  // H-26, Designer: stacked, the two buttons sit one small step apart, the
  // step from the title. The ghost buttons' own padding is that step.
  it('adds no gap between the stacked Add buttons', () => {
    const at = css.indexOf('.usage-section__head .usage-add__buttons {');
    expect(css.slice(at, css.indexOf('}', at))).toContain('row-gap: 0;');
  });
});
