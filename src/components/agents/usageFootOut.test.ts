/**
 * H-09: out of usage, the Agents foot's line said "Out until Sat 9:40 …",
 * the time cut by the full-width bar beside it. Out, the bar is a stub so the
 * whole time fits at the sidebar's default width. Held here because jsdom has
 * no layout to measure it in (`agents-foot-out` in the harness shows it).
 */
import { describe, expect, it } from 'vitest';

// Read from disk: Vitest's default CSS handling empties a `?raw` CSS import,
// and this project's tsconfig has no Node types, hence the narrow cast.
const fsModule = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const foot = readFileSync('src/styles/features/workspace/sidebar-footer.css', 'utf8');
const tokens = readFileSync('src/styles/global/tokens-components.css', 'utf8');

/** The declarations of every rule whose selector, whitespace aside, is `selector`. */
function rule(selector: string): string {
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
  const want = flat(selector);
  return [...foot.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((m) => flat(m[1].replace(/\/\*[\s\S]*?\*\//g, '')) === want)
    .map((m) => m[2])
    .join('\n');
}

function px(token: string): number {
  const m = tokens.match(new RegExp(`${token}:\\s*(\\d+)px`));
  return m ? Number(m[1]) : NaN;
}

describe('the Agents foot when out of usage', () => {
  const out = rule(
    ".workspace-sidebar:not(.is-hidden) .is-agents-foot .usage-glance--line[data-tone='out'] .usage-used"
  );

  it('draws the bar as a stub, so the refill time beside it is not cut', () => {
    expect(out).toMatch(/flex-basis:\s*var\(--size-usage-line-bar-out\)/);
    expect(out).toMatch(/width:\s*var\(--size-usage-line-bar-out\)/);
  });

  it('the stub is at most a third of the bar it replaces', () => {
    expect(px('--size-usage-line-bar-out') * 3).toBeLessThanOrEqual(px('--size-usage-line-bar'));
  });
});
