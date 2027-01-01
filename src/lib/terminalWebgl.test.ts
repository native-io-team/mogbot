/**
 * Tests for the guarded WebGL renderer loader (issue #383).
 *
 * The addon must only be loaded while the container has non-zero layout —
 * a zero-size/hidden pane makes the addon's glyph atlas throw an uncaught
 * InvalidStateError from getImageData, which telemetry auto-reports.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Terminal } from '@xterm/xterm';

const { addonInstances, draws } = vi.hoisted(() => ({
  draws: vi.fn<(start: number, end: number) => void>(),
  addonInstances: [] as Array<{
    dispose: ReturnType<typeof vi.fn>;
    onContextLoss: ReturnType<typeof vi.fn>;
    _renderer: { renderRows: (start: number, end: number) => void };
  }>,
}));

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    dispose = vi.fn();
    onContextLoss = vi.fn();
    _renderer = { renderRows: draws };
    constructor() {
      addonInstances.push(this as unknown as (typeof addonInstances)[number]);
    }
  },
}));

import { readFileSync } from 'node:fs';
import { attachWebglRenderer } from './terminalWebgl';

/** Minimal ResizeObserver stub that lets tests fire the callbacks manually. */
let resizeCallbacks: Array<() => void> = [];
const fireResize = () => {
  for (const callback of [...resizeCallbacks]) callback();
};
const observeSpy = vi.fn();
const disconnectSpy = vi.fn();

class ResizeObserverStub {
  constructor(cb: ResizeObserverCallback) {
    resizeCallbacks.push(() => cb([], this as unknown as ResizeObserver));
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
  const originalRenderRows = vi.fn();
  const renderService = {
    _renderRows: originalRenderRows,
    _handleIntersectionChange: vi.fn(),
  };
  const term = {
    loadAddon: vi.fn(),
    refresh: vi.fn(),
    rows: 24,
    _core: { _renderService: renderService },
  };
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
  return { container, term, dispose, fireContextLost, renderService, originalRenderRows };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  addonInstances.length = 0;
  resizeCallbacks = [];
  draws.mockReset();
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

  it('skips xterm render passes while the container is zero-size and resumes when layout returns', () => {
    const { container, renderService, originalRenderRows } = makeFixture(0, 0);
    expect(renderService._handleIntersectionChange).toHaveBeenCalledWith({
      isIntersecting: false,
      intersectionRatio: 0,
    });

    renderService._renderRows(0, 10);
    expect(originalRenderRows).not.toHaveBeenCalled();

    container.offsetWidth = 800;
    container.offsetHeight = 600;
    fireResize();
    expect(renderService._handleIntersectionChange).toHaveBeenCalledWith({
      isIntersecting: true,
      intersectionRatio: 1,
    });

    renderService._renderRows(0, 10);
    expect(originalRenderRows).toHaveBeenCalledTimes(1);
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
});

describe('a draw that throws (#81)', () => {
  it('drops WebGL for good instead of throwing out of the frame', () => {
    vi.useFakeTimers();
    try {
      const { container } = makeFixture(800, 600);
      const [addon] = addonInstances;
      addon._renderer.renderRows(0, 5);
      expect(draws).toHaveBeenCalledWith(0, 5);

      draws.mockImplementation(() => {
        throw new DOMException('The object is in an invalid state.', 'InvalidStateError');
      });
      expect(() => addon._renderer.renderRows(0, 5)).not.toThrow();
      expect(() => addon._renderer.renderRows(0, 5)).not.toThrow();
      expect(draws).toHaveBeenCalledTimes(2);
      // Never from inside its own draw.
      expect(addon.dispose).not.toHaveBeenCalled();
      vi.runAllTimers();
      expect(addon.dispose).toHaveBeenCalledTimes(1);

      container.offsetWidth = 1000;
      fireResize();
      expect(addonInstances).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('relies on a field the shipped addon still has', () => {
    const shipped = readFileSync('node_modules/@xterm/addon-webgl/lib/addon-webgl.mjs', 'utf8');
    expect(shipped).toMatch(/\.setRenderer\(this\._renderer\)/);
  });
});
