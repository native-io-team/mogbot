import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Paths from the repo root, where Vitest runs.
const css = readFileSync('src/styles/features/onboarding-flow.css', 'utf8');
const rule = (sel: string) => {
  const at = css.indexOf(`${sel} {`);
  return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
};

describe('onboarding progress bar', () => {
  // Hunt H-14: the step's name ("Welcome") sat ~11px under the bar; the rule is 16px or more.
  it("puts the step's name 16px under the bar, by token", () => {
    const r = rule('.flow-progress');
    expect(r).toMatch(/row-gap:\s*var\(--spacing-lg\)/);
    expect(r).not.toMatch(/(^|\s)gap:\s*var\(--spacing-xs\)/);
  });
});
