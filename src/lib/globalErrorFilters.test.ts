import { describe, it, expect } from 'vitest';
import {
  classifyRejection,
  describeRejectionReason,
  isGlyphCacheReadFailure,
} from './globalErrorFilters';

describe('classifyRejection', () => {
  it('reports a genuine unhandled rejection from app code', () => {
    expect(classifyRejection(new Error('read of undefined'))).toBe('report');
  });

  it("suppresses Tauri's post-unmount listener race", () => {
    expect(
      classifyRejection(new Error("undefined is not an object (evaluating 'listeners[eventId]')"))
    ).toBe('tauri-race');
  });

  /**
   * Issue #916: a `CommandError::Expected` that nobody caught. The backend
   * said it is a recognized environment state; the handler must not overrule
   * that and file a bug report.
   */
  it('does not report a backend-classified Expected CommandError', () => {
    const expectedError = {
      type: 'Other',
      expected: true,
      message:
        "The folder 'demo' no longer exists — it may have been moved, renamed, or deleted outside Ship Studio",
    };
    expect(classifyRejection(expectedError)).toBe('expected');
  });

  it('still reports an unflagged CommandError of the same shape', () => {
    expect(classifyRejection({ type: 'Other', message: 'something broke' })).toBe('report');
  });

  it('still reports a CommandError variant that carries no expected flag', () => {
    expect(classifyRejection({ type: 'Io', message: 'disk on fire' })).toBe('report');
  });

  it('reports rather than suppresses when expected is falsy', () => {
    expect(classifyRejection({ type: 'Other', message: 'nope', expected: false })).toBe('report');
  });
});

describe('describeRejectionReason', () => {
  it('passes strings through', () => {
    expect(describeRejectionReason('plain')).toBe('plain');
  });

  it('serializes plain objects rather than rendering [object Object] (issue #333)', () => {
    expect(describeRejectionReason({ type: 'Other', message: 'x' })).toBe(
      '{"type":"Other","message":"x"}'
    );
  });

  it('falls back to String() for values JSON cannot represent', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(describeRejectionReason(circular)).toBe('[object Object]');
    expect(describeRejectionReason(undefined)).toBe('undefined');
  });

  // Issue #1114: reasons with no own enumerable data reported as the literal "{}".
  it('does not report an opaque object as a bare "{}"', () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError');
    const described = describeRejectionReason(abort);
    expect(described).not.toBe('{}');
    expect(described).toContain('AbortError');
    expect(described).toContain('The operation was aborted.');

    expect(describeRejectionReason(new Map([['a', 1]]))).toBe('[object Map]');

    class Opaque {
      get code() {
        return 'E_STALE';
      }
    }
    expect(describeRejectionReason(new Opaque())).toBe('Opaque {"code":"E_STALE"}');

    class Empty {}
    expect(describeRejectionReason(new Empty())).toBe('Empty {}');
  });

  it('keeps a genuinely empty plain object as "{}"', () => {
    expect(describeRejectionReason({})).toBe('{}');
  });
});

// #81: the window handler logs this one instead of filing it, because
// terminalWebgl has already moved the terminals off WebGL.
describe('isGlyphCacheReadFailure', () => {
  const fail = (name: string, stack: string) => Object.assign(new Error('x'), { name, stack });
  it("is WebKit's getImageData failure inside the WebGL glyph cache", () => {
    expect(
      isGlyphCacheReadFailure(
        fail(
          'InvalidStateError',
          'getImageData@[native code]\n_drawToCache@AttachedTerminal.js:7:15038'
        )
      )
    ).toBe(true);
  });
  it('is nothing else', () => {
    expect(
      isGlyphCacheReadFailure(fail('InvalidStateError', 'getImageData@[native code]\nmine@app.js'))
    ).toBe(false);
    expect(isGlyphCacheReadFailure(fail('TypeError', '_drawToCache@x.js'))).toBe(false);
    expect(isGlyphCacheReadFailure(undefined)).toBe(false);
    expect(isGlyphCacheReadFailure('InvalidStateError _drawToCache')).toBe(false);
  });
});
