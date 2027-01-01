/**
 * Guarded loader for xterm's WebGL renderer addon.
 *
 * The WebGL glyph atlas calls `getImageData` on canvases sized from the
 * terminal's layout; when the pane has zero size (collapsed split, hidden
 * ancestor) the canvas is zero-sized and `getImageData` throws an uncaught
 * `InvalidStateError` from inside the addon's render path — which the global
 * error handler then auto-reports as a bug (issue #383). Ship Studio keeps
 * background terminals mounted (and streaming PTY output) while not laid
 * out, so this is a reachable state, not an edge case.
 *
 * `attachWebglRenderer` therefore only keeps the WebGL addon loaded while
 * the container actually has layout: it defers loading until the container
 * has non-zero size, disposes the addon (falling back to xterm's DOM/canvas
 * renderer) whenever the container collapses to zero, and reloads it when
 * layout returns. WebGL being unavailable, or a GPU context loss, falls back
 * to the non-WebGL renderer permanently — same behavior the call sites had
 * before this guard existed. Context loss drops the addon immediately rather
 * than riding out the addon's restore attempt, whose re-initialization can
 * throw uncaught from a native event listener (issue #716).
 *
 * Layout isn't the only way a draw can throw: WebKit also refuses
 * `getImageData` when it can't back the glyph canvas. So a draw that throws
 * (`guardDraws`) drops WebGL for that terminal and the text is drawn again
 * without it, instead of an uncaught error on every frame (#81).
 */

import type { Terminal } from '@xterm/xterm';
import { WebglAddon } from '@xterm/addon-webgl';
import { asCommandError, formatCommandError } from './errors';
import { logger } from './logger';

interface RenderServiceLike {
  _renderRows?: (start: number, end: number) => void;
  _handleIntersectionChange?: (entry: {
    isIntersecting: boolean;
    intersectionRatio: number;
  }) => void;
}

const renderGuards = new WeakMap<Terminal, () => void>();

/**
 * Keep xterm's own render passes from running while `container` has zero
 * layout. The WebGL guard below only covers the WebGL addon; xterm's base
 * canvas renderer has the same zero-sized glyph-cache path and throws
 * `InvalidStateError` from `getImageData` when a pane is collapsed or hidden.
 * Returns a dispose function; repeated calls for the same terminal reuse the
 * existing guard.
 */
export function guardTerminalRender(term: Terminal, container: HTMLElement): () => void {
  const existing = renderGuards.get(term);
  if (existing) return existing;
  const renderService = (term as unknown as { _core?: { _renderService?: RenderServiceLike } })
    ._core?._renderService;
  if (!renderService || typeof renderService._renderRows !== 'function') {
    const noop = () => {};
    renderGuards.set(term, noop);
    return noop;
  }
  const originalRenderRows = renderService._renderRows.bind(renderService);
  let disposed = false;
  const hasLayout = () => container.offsetWidth > 0 && container.offsetHeight > 0;
  const wrapper = (start: number, end: number) => {
    if (disposed || !hasLayout()) return;
    originalRenderRows(start, end);
  };
  renderService._renderRows = wrapper;
  const sync = () => {
    const layout = hasLayout();
    if (renderService._handleIntersectionChange) {
      renderService._handleIntersectionChange({
        isIntersecting: layout,
        intersectionRatio: layout ? 1 : 0,
      });
    } else if (layout) {
      term.refresh?.(0, Math.max(term.rows - 1, 0));
    }
  };
  const observer = new ResizeObserver(sync);
  observer.observe(container);
  sync();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    if (renderService._renderRows === wrapper) {
      renderService._renderRows = originalRenderRows;
    }
    renderGuards.delete(term);
  };
  renderGuards.set(term, dispose);
  return dispose;
}

type Draw = (start: number, end: number) => void;

/**
 * Call `onThrow` once when `addon`'s renderer throws while drawing. xterm
 * calls `renderRows` on the renderer the addon keeps; a build of the addon
 * without that field is left as it is.
 */
export function guardDraws(addon: WebglAddon, onThrow: (error: unknown) => void): void {
  const renderer = (addon as unknown as { _renderer?: { renderRows?: Draw } })._renderer;
  const draw = renderer?.renderRows;
  if (!renderer || typeof draw !== 'function') return;
  let failed = false;
  renderer.renderRows = (start, end) => {
    if (failed) return;
    try {
      draw.call(renderer, start, end);
    } catch (error) {
      failed = true;
      onThrow(error);
    }
  };
}

/**
 * Keep a WebGL renderer attached to `term` only while `container` has
 * non-zero layout. Returns a dispose function — call it on teardown (before
 * or after `term.dispose()`, both are safe).
 */
export function attachWebglRenderer(term: Terminal, container: HTMLElement): () => void {
  const disposeRenderGuard = guardTerminalRender(term, container);
  let addon: WebglAddon | null = null;
  /** WebGL failed to initialize or lost its context — stop trying. */
  let unavailable = false;
  let disposed = false;

  const disposeAddon = () => {
    const current = addon;
    addon = null;
    if (!current) return;
    try {
      current.dispose();
    } catch {
      /* already disposed (context loss, terminal teardown) */
    }
  };

  const sync = () => {
    if (disposed || unavailable) return;
    const hasLayout = container.offsetWidth > 0 && container.offsetHeight > 0;
    if (!hasLayout) {
      // Zero-size/hidden pane: drop to the DOM renderer so the glyph atlas
      // never draws against a zero-sized canvas.
      disposeAddon();
      return;
    }
    if (addon) return;
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        // GPU context lost — permanent fallback, matching the pre-guard
        // behavior at both call sites.
        unavailable = true;
        if (addon === webgl) addon = null;
        webgl.dispose();
        observer.disconnect();
      });
      term.loadAddon(webgl);
      addon = webgl;
      guardDraws(webgl, (error) => {
        unavailable = true;
        observer.disconnect();
        logger.warn('[Terminal] WebGL could not draw, using the plain renderer', {
          error: formatCommandError(asCommandError(error)),
        });
        // Not from inside its own draw.
        setTimeout(() => {
          if (addon === webgl) disposeAddon();
        }, 0);
      });
    } catch {
      unavailable = true;
      observer.disconnect();
      logger.warn('[Terminal] WebGL not available, using canvas renderer');
    }
  };

  const observer = new ResizeObserver(sync);

  // GPU context loss: fall back to the DOM renderer the moment the context
  // goes away, instead of letting the addon try to restore it.
  //
  // `@xterm/addon-webgl` answers `webglcontextlost` by scheduling a restore,
  // and its `webglcontextrestored` listener calls `_initializeWebGLState()`
  // again. That runs inside a native event dispatch — outside any call stack
  // this module controls — so when a driver hiccup makes one of the WebGL
  // program/uniform lookups come back null, xterm's `throwIfFalsy` throws
  // "value must not be falsy" uncaught, straight into the global error
  // handler (issue #716). Disposing on loss removes the addon's own restore
  // listener, so that path can never run.
  //
  // The listener sits on the container in CAPTURE phase: `webglcontextlost`
  // is dispatched on the addon's canvas and does not bubble, but capturing
  // ancestors still see it — and see it BEFORE the addon's own target-phase
  // listener, which is the one that schedules the restore.
  const onContextLost = () => {
    if (unavailable) return;
    unavailable = true;
    observer.disconnect();
    disposeAddon();
    logger.warn('[Terminal] WebGL context lost, using canvas renderer');
  };
  container.addEventListener('webglcontextlost', onContextLost, true);

  observer.observe(container);
  sync();

  return () => {
    disposed = true;
    container.removeEventListener('webglcontextlost', onContextLost, true);
    observer.disconnect();
    disposeAddon();
    disposeRenderGuard();
  };
}
