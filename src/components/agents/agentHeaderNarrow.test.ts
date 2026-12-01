import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Paths from the repo root, where Vitest runs.
const css = readFileSync('src/styles/features/agents-chat.css', 'utf8');

/** The body of the first rule block that opens with `selector`. */
function blockAfter(selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) return '';
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

describe('agent chat header beside a docked Tasks panel (H-16b)', () => {
  it('keeps the key and the name at a ~240px column: the chevron goes first, the key never shrinks', () => {
    const narrow = css.indexOf('@container agent-chat-header (max-width: 280px)');
    expect(narrow, 'the 280px container rule exists').toBeGreaterThan(-1);

    const rest = css.slice(narrow);
    const chevron = rest.slice(0, rest.indexOf('.agent-chat__name-button .agent-key'));
    expect(chevron).toContain('.agent-chat__title .agent-chat__name-chevron');
    expect(chevron).toMatch(/display:\s*none/);

    const key = rest.slice(rest.indexOf('.agent-chat__title .agent-chat__name-button .agent-key'));
    expect(key.slice(0, key.indexOf('}'))).toMatch(/flex:\s*none/);
  });

  it('does not hide the name or the key at any width', () => {
    expect(blockAfter('.agent-chat__title .agent-chat__name {')).not.toMatch(/display:\s*none/);
    expect(css).not.toMatch(/\.agent-chat__name\s*\{[^}]*display:\s*none/);
  });
});
