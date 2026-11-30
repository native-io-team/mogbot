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
const view = readFileSync('src/styles/features/usage-view.css', 'utf8');
const tokens = readFileSync('src/styles/global/tokens-components.css', 'utf8');
const ring = readFileSync('src/styles/features/agents-usage-ring.css', 'utf8');
const terminal = readFileSync('src/styles/features/workspace/terminal.css', 'utf8');

/** The declarations of every rule whose selector, whitespace aside, is `selector`. */
function rule(selector: string, css = foot): string {
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
  const want = flat(selector);
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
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

describe('out of usage is neutral, never amber (H-09, H-10)', () => {
  /** Every selector list whose declarations use the warning colour. */
  const amber = [...view.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((m) => /--accent-warning|--meter-fill-high/.test(m[2]))
    .map((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, ''));

  it('no warning-coloured rule names the out tone', () => {
    expect(amber.length).toBeGreaterThan(0);
    for (const sel of amber) expect(sel).not.toMatch(/data-tone='out'/);
  });

  it('heavy use (80% and up) is neutral too: amber is only for needs-you', () => {
    for (const sel of amber) expect(sel).not.toMatch(/data-tone='high'/);
    expect(amber.some((sel) => /data-needs-you/.test(sel))).toBe(true);
  });

  it('near the limit, the Settings headline, limit figures, pace bars, total and rows are ink', () => {
    for (const sel of amber) expect(sel).not.toMatch(/data-(used-)?tone='(warning|limited)'/);
    for (const sel of [
      ".usage-hero[data-tone='limited'] .usage-hero__headline",
      ".usage-key__limit[data-tone='limited'] .usage-key__figure",
    ])
      expect(rule(sel, view)).toMatch(/color:\s*var\(--text-secondary\)/);
    for (const sel of [
      ".usage-pacebar[data-tone='limited'] .usage-pacebar__fill",
      ".usage-total[data-tone='limited'] .usage-total__fill",
      ".usage-row[data-used-tone='limited'] .usage-row__fill",
    ])
      expect(rule(sel, view)).toMatch(/background:\s*var\(--text-secondary\)/);
  });

  it("the pace mark and the foot's 5-hour figure are neutral; the only amber left is needs-you", () => {
    expect(rule('.usage-key__pace-icon', view)).toMatch(/color:\s*var\(--text-secondary\)/);
    expect(rule('.usage-key__pace-icon', view)).not.toMatch(/warning/);
    expect(rule('.usage-glance__session')).not.toMatch(/warning/);
    const warned = (css: string) =>
      [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
        .filter((m) => /warning/.test(m[2]))
        .map((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim());
    expect(warned(foot).filter((sel) => /usage-glance/.test(sel))).toEqual([]);
    expect(warned(view)).toEqual(['.usage-glance[data-needs-you] .usage-glance__figure']);
  });

  it('the nearly-out-everywhere bar is a usage bar, so neutral, never warning-washed', () => {
    const bar = rule('.usage-bar', view);
    expect(bar).toMatch(/background:\s*var\(--surface-panel\)/);
    expect(bar).not.toMatch(/warning/);
  });

  it('the out figure and its full bar are grey', () => {
    expect(
      rule(".usage-glance[data-tone='out']:not([data-needs-you]) .usage-glance__figure")
    ).toMatch(/color:\s*var\(--text-secondary\)/);
    expect(rule(".usage-used[data-tone='out'] .usage-used__fill")).toMatch(
      /background:\s*var\(--text-secondary\)/
    );
  });
});

// Builder (H-09): the chat header's usage ring and its sheet keep the same
// rule, so "amber is only needs-you" holds everywhere usage is drawn.
describe("the chat header's usage ring and its sheet", () => {
  const warned = [...ring.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) =>
    /warning|meter-fill-high/.test(m[2])
  );

  it('never take the warning role, at any level of use', () => {
    expect(warned.map((m) => m[1].trim())).toEqual([]);
  });

  it('near the limit the dial is ink; used up, the dial, figure, headline and bar are grey', () => {
    expect(rule(".agent-usage-ring__dial[data-tone='warning']", ring)).toMatch(
      /--agent-usage-ring-ink:\s*var\(--text-primary\)/
    );
    expect(rule(".agent-usage-ring__dial[data-tone='limited']", ring)).toMatch(
      /--agent-usage-ring-ink:\s*var\(--text-secondary\)/
    );
    for (const sel of [
      ".agent-usage__meter-head[data-tone='limited'] .agent-usage__meter-figure",
      ".agent-usage__headline[data-tone='limited']",
    ])
      expect(rule(sel, ring)).toMatch(/color:\s*var\(--text-secondary\)/);
    expect(rule(".agent-usage__bar[data-tone='limited'] .agent-usage__fill", ring)).toMatch(
      /background:\s*var\(--text-secondary\)/
    );
  });
});

// Builder (H-09): the terminal tab's account chip too. Its meter is ink at
// every level; the one amber there is the "Switch?" offer, a choice to make.
describe("the terminal tab's account chip", () => {
  const warned = [...terminal.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((m) => /warning|meter-fill-high/.test(m[2]))
    .map((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim())
    .filter((sel) => /tab-account-chip/.test(sel));

  it('its meter never takes the warning role, low or not', () => {
    expect(warned.filter((sel) => /__meter/.test(sel))).toEqual([]);
    expect(rule('.tab-account-chip__meter', terminal)).toMatch(
      /--tab-account-meter-fill:\s*var\(--meter-fill\)/
    );
  });

  it('amber is left only on the offer to switch (needs-you)', () => {
    expect(warned).toEqual([
      '.tab-account-chip__offer',
      '.tab-account-chip__menu .tab-account-chip__suggest',
    ]);
  });
});
