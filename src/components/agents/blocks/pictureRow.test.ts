/**
 * Pictures in a row (`pictureRows`): every picture the same height, cropped
 * to fill its frame, whatever its own shape, so the row is even. jsdom does
 * no layout, so this holds the rule itself; the harness shot
 * `agents-chief-flow` shows it.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve('src/styles/features/agents-blocks.css'), 'utf8');

function rule(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf('}', at));
}

describe('a row of pictures', () => {
  it('gives every picture one frame shape, filled, so the row is even', () => {
    const img = rule('.agent-blocks__pictures .agent-block-image img');
    expect(img).toMatch(/aspect-ratio:\s*var\(--agent-block-picture-ratio\)/);
    expect(img).toMatch(/object-fit:\s*cover/);
    expect(img).toMatch(/max-height:\s*none/);
    expect(css).toMatch(/--agent-block-picture-ratio:\s*16 \/ 10/);
  });
});
