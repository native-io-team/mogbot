/**
 * H-27 (Builder via Chief): at 800 px the Usage view's hero wrapped to
 * "· Work as of 4:38 AM" on line 2. A "·" never starts a line: on a wrap it
 * is dropped. The hero sets "28% used across 2 accounts" and "Work as of …"
 * as two flex pieces, draws the "·" in the gap before the second, and clips
 * the headline's left edge, so a wrapped second piece takes its "·" off the
 * line with it. jsdom has no layout, so the contract is held here
 * (`settings-agents-usage-800-summary-rows` in the harness shows it).
 */
import { describe, expect, it } from 'vitest';

// Read from disk: Vitest's default CSS handling empties a `?raw` CSS import,
// and this project's tsconfig has no Node types, hence the narrow cast.
const fsModule = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const view = readFileSync('src/styles/features/usage-view.css', 'utf8');
const hero = readFileSync('src/components/agents/AgentsUsageView.tsx', 'utf8');

/** The declarations of every rule whose selector, whitespace aside, is `selector`. */
function rule(selector: string): string {
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
  const want = flat(selector);
  return [...view.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((m) => flat(m[1].replace(/\/\*[\s\S]*?\*\//g, '')) === want)
    .map((m) => m[2])
    .join('\n');
}

function value(decls: string, prop: string): string | null {
  return decls.match(new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+);`))?.[1].trim() ?? null;
}

describe('the hero never starts a line with "·" (H-27)', () => {
  it('sets the two parts as pieces, with no "·" written between them', () => {
    expect(hero).toMatch(/className="usage-hero__lead"/);
    expect(hero).toMatch(/className="usage-hero__across usage-hero__asof"/);
    expect(hero).toMatch(/words\.acrossParts\.asOf/);
    // The plain string (with its "·") is not what the hero draws.
    expect(hero).not.toMatch(/\{words\.across\}/);
  });

  it('draws the "·" in the gap, and a wrap clips it off the start of the line', () => {
    const headline = rule('.usage-hero__headline');
    expect(value(headline, 'display')).toBe('flex');
    expect(value(headline, 'flex-wrap')).toBe('wrap');
    expect(value(headline, 'overflow-x')).toBe('clip');
    const gap = value(headline, 'column-gap');
    expect(gap).toBeTruthy();

    // The "·" is out of the text's flow, just left of the piece, the gap's
    // width: only it can fall past the clip, never the piece's own text.
    const asof = rule('.usage-hero__asof');
    expect(value(asof, 'position')).toBe('relative');
    expect(value(asof, 'margin-left')).toBeNull();
    const dot = rule('.usage-hero__asof::before');
    expect(value(dot, 'content')).toBe("'·'");
    expect(value(dot, 'position')).toBe('absolute');
    expect(value(dot, 'right')).toBe('100%');
    expect(value(dot, 'width')).toBe(gap);
  });

  it('a long name (an email) breaks inside and is never cut at the clip (CTO)', () => {
    const asof = rule('.usage-hero__asof');
    expect(value(asof, 'min-width')).toBe('0');
    expect(value(asof, 'overflow-wrap')).toBe('anywhere');
  });
});
