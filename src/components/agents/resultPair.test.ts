/**
 * A result's before and after (panel critique 7): two boxes of one shape,
 * taller than a single picture's 16:10, both cropped from the top. Held
 * here because jsdom has no layout to measure them in.
 */
import { describe, expect, it } from 'vitest';

// Read from disk, as chatOverflow.test.ts does: a `?raw` CSS import is emptied.
const fsModule = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const css = readFileSync('src/styles/features/agents-activity-result.css', 'utf8');
const results = readFileSync('src/styles/features/agents-results.css', 'utf8');

const ratio = (text: string, name: string) => {
  const m = new RegExp(`${name}:\\s*(\\d+)\\s*/\\s*(\\d+)`).exec(text);
  if (!m) throw new Error(`${name} not found`);
  return Number(m[1]) / Number(m[2]);
};

describe('a result’s before and after', () => {
  it('share one shape, taller than a single picture', () => {
    const pair = ratio(css, '--agents-result-pair-ratio');
    const single = ratio(results, '--agents-result-shot-ratio');
    // width / height: a smaller number is a taller box.
    expect(pair).toBeLessThan(single);
    expect(css).toMatch(
      /\.activity-strip\[data-kind='pair'\] \.activity-shot \{\s*aspect-ratio: var\(--agents-result-pair-ratio\);/
    );
  });

  it('are both cropped from the top', () => {
    expect(css).toMatch(/\.activity-shot img \{[^}]*object-position: top;/);
  });
});
