/**
 * #85: "undefined is not an object (evaluating 'd.setCellFromCodepoint')"
 * from xterm's InputHandler.print while writing PTY output.
 *
 * `d` there is the buffer row under the cursor: a resize that lands between
 * two chunks of a write can leave the cursor below the buffer's last line,
 * the row comes back undefined, and print throws inside xterm's write loop,
 * which then stops parsing for good (upstream xtermjs/xterm.js#5588, the same
 * crash in VS Code). The fix is upstream's #5598, not yet in a release, carried
 * as patches/@xterm__xterm@6.0.0.patch: print skips a write with no row under
 * the cursor, and a resize keeps the cursor inside the buffer.
 *
 * These run the real (patched) xterm, not a mock.
 */

import { describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';

interface CoreBuffer {
  y: number;
  ybase: number;
  lines: { length: number };
}
interface Core {
  buffer: CoreBuffer;
  // Synchronous, so a throw inside print reaches the test instead of a timer.
  _writeBuffer: { writeSync(data: string): void };
}
const core = (t: Terminal) => (t as unknown as { _core: Core })._core;

/** A terminal whose cursor sits past its last line, as the resize race leaves it. */
function cursorPastTheEnd() {
  // jsdom has no canvas; xterm only warns about it while it isn't opened.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // With room for scrollback the line list hasn't wrapped yet, so a cursor
  // past its end reads an empty slot: the undefined row of the crash.
  const term = new Terminal({ cols: 80, rows: 10, scrollback: 100 });
  const buf = core(term).buffer;
  buf.y = buf.lines.length + 3;
  return { term, buf };
}

describe('xterm writes after a resize race (#85)', () => {
  it('writes PTY output without throwing when the cursor has no row', () => {
    const { term } = cursorPastTheEnd();
    expect(() => core(term)._writeBuffer.writeSync('hello from the pty')).not.toThrow();
    term.dispose();
  });

  it('keeps parsing: output after the skipped chunk still lands once the cursor is back', () => {
    const { term, buf } = cursorPastTheEnd();
    core(term)._writeBuffer.writeSync('lost');
    buf.y = 2;
    core(term)._writeBuffer.writeSync('after');
    expect(term.buffer.active.getLine(buf.ybase + 2)?.translateToString(true)).toBe('after');
    term.dispose();
  });
});
