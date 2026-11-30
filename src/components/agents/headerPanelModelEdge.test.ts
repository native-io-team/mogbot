/**
 * H-19: the header panel's Model submenu lines up on the rows' text edge.
 * The panel's rows are inset by --spacing-sm; the submenu's headings must be
 * too, not the shared menu's --spacing-md. Reads the stylesheet, so it goes
 * red when the rule is undone (a layout measurement needs the harness).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve('src/styles/features/agents-chat-prose.css'), 'utf8');

describe('header panel Model submenu edge', () => {
  it('insets its headings by the rows’ inset (--spacing-sm)', () => {
    const rule = css.match(
      /\.agent-header-panel__model\.agent-model-menu \.agent-model-menu__heading \{([^}]*)\}/
    );
    expect(rule, 'rule for the submenu headings').not.toBeNull();
    expect(rule![1]).toMatch(/padding-inline:\s*var\(--spacing-sm\)/);
  });

  it('rows in the header panel are inset by --spacing-sm too', () => {
    const rows = css.match(/\.agent-header-panel \.ss-dropdown__item,[\s\S]*?\{([^}]*)\}/);
    expect(rows, 'header panel row rule').not.toBeNull();
    expect(rows![1]).toMatch(/padding:\s*0 var\(--spacing-sm\)/);
  });
});
