/**
 * Tests for the guarded WebGL renderer loader (issue #383).
 *
 * The addon must only be loaded while the container has non-zero layout —
 * a zero-size/hidden pane makes the addon's glyph atlas throw an uncaught
 * InvalidStateError from getImageData, which telemetry auto-reports.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Terminal } from '@xterm/xterm';

const { addonInstances } = vi.hoisted(() => ({
  addonInstances: [] as Array<{
    dispose: ReturnType<typeof vi.fn>;
    onContextLoss: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    dispose = vi.fn();
    onContextLoss = vi.fn();
    constructor() {
      addonInstances.push(this as unknown as (typeof addonInstances)[number]);
    }
  },
}));

import { attachWebglRenderer } from './terminalWebgl';

/** Minimal ResizeObserver stub that lets tests fire the callback manually. */
let fireResize: () => void = () => {};
const observeSpy = vi.fn();
const disconnectSpy = vi.fn();

class ResizeObserverStub {
  constructor(cb: ResizeObserverCallback) {
    fireResize = () => cb([], this as unknown as ResizeObserver);
  }
  observe = observeSpy;
  disconnect = disconnectSpy;
}

interface FakeContainer {
  offsetWidth: number;
  offsetHeight: number;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
}

function makeFixture(width: number, height: number) {
  const container: FakeContainer = {
    offsetWidth: width,
    offsetHeight: height,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const term = { loadAddon: vi.fn(), refresh: vi.fn(), rows: 24 };
  const dispose = attachWebglRenderer(
    term as unknown as Terminal,
    container as unknown as HTMLElement
  );
  /** Fire the capture-phase `webglcontextlost` listener the loader registered. */
  const fireContextLost = () => {
    const call = container.addEventListener.mock.calls.find(
      ([type]) => type === 'webglcontextlost'
    );
    (call?.[1] as () => void)();
  };
  return { container, term, dispose, fireContextLost };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  addonInstances.length = 0;
});

describe('attachWebglRenderer', () => {
  it('loads the addon immediately when the container has layout', () => {
    const { term } = makeFixture(800, 600);
    expect(term.loadAddon).toHaveBeenCalledTimes(1);
    expect(addonInstances).toHaveLength(1);
  });

  it('defers loading while the container is zero-size, then loads when layout arrives', () => {
    const { container, term } = makeFixture(0, 0);
    expect(term.loadAddon).not.toHaveBeenCalled();

    container.offsetWidth = 800;
    container.offsetHeight = 600;
    fireResize();
    expect(term.loadAddon).toHaveBeenCalledTimes(1);
  });

  it('disposes the addon when the pane collapses to zero and reloads when it returns', () => {
    const { container, term } = makeFixture(800, 600);
    expect(addonInstances).toHaveLength(1);

    container.offsetWidth = 0;
    fireResize();
    expect(addonInstances[0].dispose).toHaveBeenCalledTimes(1);

    container.offsetWidth = 800;
    fireResize();
    // A fresh addon instance is loaded — the disposed one is never reused.
    expect(addonInstances).toHaveLength(2);
    expect(term.loadAddon).toHaveBeenCalledTimes(2);
  });

  it('does not reload after a GPU context loss (permanent canvas fallback)', () => {
    const { container } = makeFixture(800, 600);
    const [addon] = addonInstances;
    // Simulate xterm firing the context-loss callback the loader registered.
    const onLoss = addon.onContextLoss.mock.calls[0][0] as () => void;
    onLoss();
    expect(addon.dispose).toHaveBeenCalled();
    expect(disconnectSpy).toHaveBeenCalled();

    container.offsetWidth = 1000;
    fireResize();
    expect(addonInstances).toHaveLength(1);
  });

  it('drops the addon on webglcontextlost instead of waiting for a restore', () => {
    // The addon's restore path re-runs _initializeWebGLState() from a native
    // event listener and can throw uncaught there (issue #716) — so the
    // capture-phase listener must dispose before the addon schedules it.
    const { container, fireContextLost } = makeFixture(800, 600);
    const [addon] = addonInstances;
    expect(container.addEventListener).toHaveBeenCalledWith(
      'webglcontextlost',
      expect.any(Function),
      true
    );

    fireContextLost();
    expect(addon.dispose).toHaveBeenCalledTimes(1);
    expect(disconnectSpy).toHaveBeenCalled();

    // Permanent fallback — layout changes never bring WebGL back.
    container.offsetWidth = 1000;
    fireResize();
    expect(addonInstances).toHaveLength(1);
  });

  it('cleanup disconnects the observer and disposes the loaded addon', () => {
    const { container, dispose } = makeFixture(800, 600);
    dispose();
    expect(container.removeEventListener).toHaveBeenCalledWith(
      'webglcontextlost',
      expect.any(Function),
      true
    );
    expect(disconnectSpy).toHaveBeenCalled();
    expect(addonInstances[0].dispose).toHaveBeenCalledTimes(1);

    // Post-cleanup resize events are inert.
    fireResize();
    expect(addonInstances).toHaveLength(1);
  });

  // #81: the stack from the report, WebKit's getImageData failing inside the
  // addon's glyph cache while it drew a row.
  const glyphCacheReadFailure = () =>
    Object.assign(new Error('The object is in an invalid state.'), {
      name: 'InvalidStateError',
      stack: [
        'getImageData@[native code]',
        '_drawToCache@tauri://localhost/assets/AttachedTerminal-D7nN2-IK.js:7:15038',
        '_getFromCacheMap@tauri://localhost/assets/AttachedTerminal-D7nN2-IK.js:7:6650',
        '_updateCell@tauri://localhost/assets/AttachedTerminal-D7nN2-IK.js:41:3418',
        'renderRows@tauri://localhost/assets/AttachedTerminal-D7nN2-IK.js:64:25864',
        '_renderRows@tauri://localhost/assets/xterm-V0q1qnha.js:11:44636',
      ].join('\n'),
    });
  const throwFromRender = (error: Error) =>
    window.dispatchEvent(new ErrorEvent('error', { error, message: error.message }));

  it('moves every terminal to the plain renderer when the glyph cache read fails (#81)', () => {
    const a = makeFixture(800, 600);
    const b = makeFixture(800, 600);
    expect(addonInstances).toHaveLength(2);

    throwFromRender(glyphCacheReadFailure());
    expect(addonInstances[0].dispose).toHaveBeenCalledTimes(1);
    expect(addonInstances[1].dispose).toHaveBeenCalledTimes(1);
    // The cut-short frame is drawn again, all of it, by the plain renderer.
    expect(a.term.refresh).toHaveBeenCalledWith(0, 23);
    expect(b.term.refresh).toHaveBeenCalledWith(0, 23);

    // For good: layout coming and going never brings WebGL back.
    a.container.offsetWidth = 0;
    fireResize();
    a.container.offsetWidth = 900;
    fireResize();
    expect(addonInstances).toHaveLength(2);
    a.dispose();
    b.dispose();
  });

  it('leaves WebGL alone for any other error', () => {
    const { term, dispose } = makeFixture(800, 600);
    throwFromRender(
      Object.assign(new Error('x'), { name: 'InvalidStateError', stack: 'at somethingElse' })
    );
    throwFromRender(new TypeError('read of undefined'));
    expect(addonInstances[0].dispose).not.toHaveBeenCalled();
    expect(term.refresh).not.toHaveBeenCalled();
    dispose();
  });

  it('a terminal already cleaned up is not touched by a later failure', () => {
    const { term, dispose } = makeFixture(800, 600);
    dispose();
    throwFromRender(glyphCacheReadFailure());
    expect(term.refresh).not.toHaveBeenCalled();
  });
});
