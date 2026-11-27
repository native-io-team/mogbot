/**
 * A room's header in a narrow window (#77 sweep): the room's title is the
 * header's own child, so the wide rule that spans it over the first column
 * would put its badges and name under the Agents/Projects toggle. The harness
 * shows it (`agents-room-*-narrow`); this holds the rule where jsdom can't lay
 * anything out.
 */
import { describe, expect, it } from 'vitest';

// Read from disk: Vitest's default CSS handling empties a `?raw` CSS import,
// and this project's tsconfig has no Node types, hence the narrow cast.
const fsModule = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const read = (file: string) => readFileSync(`src/styles/features/${file}`, 'utf8');

/** The declarations of every rule whose selector list is exactly `selector`. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
  const all = [...css.matchAll(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'gm'))];
  return all.map((m) => m[1]).join('\n');
}

describe('a room’s header in a narrow window', () => {
  it('the wide rule spans a direct-child title over the first column', () => {
    // If this ever stops spanning, the room's own rule below may go too.
    expect(rule(read('agents-chat.css'), '.agent-chat__header > .agent-chat__title')).toMatch(
      /grid-column:\s*1\s*\/\s*3/
    );
  });

  it('puts the room’s title in the middle column, after the toggle', () => {
    const body = rule(
      read('agents-rooms.css'),
      '.agent-room > .agent-chat__header:has(> .agent-chat__mode) > .agent-room__title'
    );
    expect(body).toMatch(/grid-column:\s*2\s*;/);
    expect(body).toContain('margin-inline-start');
  });
});
