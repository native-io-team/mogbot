import { describe, expect, it } from 'vitest';

// Say hi must read as a normal button, not a dimmed one (H-18, Fidelity QA):
// its ink is the primary text role and no rule fades it.
const fsModule = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const css = readFileSync('src/styles/features/agents-team-setup.css', 'utf8');

describe('Say hi button ink', () => {
  it('uses the primary text role, not the muted default ink', () => {
    const rule = css.match(/\.team-setup__say-hi\.button--default\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/color:\s*var\(--text-primary\)/);
  });

  it('nothing fades Say hi (no opacity on it)', () => {
    const fades = css.match(/[^{}]*team-setup__say-hi[^{}]*\{[^}]*opacity[^}]*\}/g) ?? [];
    expect(fades).toEqual([]);
  });
});
