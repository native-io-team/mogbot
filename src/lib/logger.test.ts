/**
 * Tests for the logger service
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// We need to mock the Tauri invoke before importing the logger
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./errorReporting', () => ({
  reportError: vi.fn(),
}));

// Import after mocking
import { logger, stringifyContext } from './logger';
import { TimeoutError } from './withTimeout';
import { invoke } from '@tauri-apps/api/core';
import { reportError } from './errorReporting';

describe('Logger', () => {
  const mockInvoke = vi.mocked(invoke);
  const mockReportError = vi.mocked(reportError);

  beforeEach(() => {
    vi.clearAllMocks();
    // Mock console methods
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('logging methods', () => {
    it('should log info messages in development', () => {
      logger.info('Test info message');

      // In dev mode, should log to console
      // eslint-disable-next-line no-console
      expect(console.log).toHaveBeenCalledWith('[INFO]', 'Test info message');
    });

    it('should log warn messages', () => {
      logger.warn('Test warning');

      expect(console.warn).toHaveBeenCalledWith('[WARN]', 'Test warning');
    });

    it('should log error messages and send to backend', async () => {
      logger.error('Test error');

      expect(console.error).toHaveBeenCalledWith('[ERROR]', 'Test error');

      // Errors should be sent to backend immediately
      // Wait for async operations
      await vi.waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('log_frontend_event', {
          level: 'error',
          message: 'Test error',
          context: null,
        });
      });
    });

    it('should log debug messages', () => {
      logger.debug('Debug message');

      // eslint-disable-next-line no-console
      expect(console.debug).toHaveBeenCalledWith('[DEBUG]', 'Debug message');
    });

    it('should include context in logs', () => {
      const context = { userId: '123', action: 'test' };
      logger.info('Message with context', context);

      // eslint-disable-next-line no-console
      expect(console.log).toHaveBeenCalledWith('[INFO]', 'Message with context', context);
    });
  });

  describe('logError', () => {
    it('should log Error objects with stack trace', () => {
      const error = new Error('Test error');
      error.stack = 'Error: Test error\n    at test.ts:1:1';

      logger.logError(error);

      expect(console.error).toHaveBeenCalledWith(
        '[ERROR]',
        'Test error',
        expect.objectContaining({
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
          stack: expect.stringContaining('Error: Test error'),
          name: 'Error',
        })
      );
    });

    it('should merge additional context with error info', () => {
      const error = new Error('Test error');
      const context = { component: 'TestComponent' };

      logger.logError(error, context);

      expect(console.error).toHaveBeenCalledWith(
        '[ERROR]',
        'Test error',
        expect.objectContaining({
          component: 'TestComponent',
          name: 'Error',
        })
      );
    });
  });

  describe('child logger', () => {
    it('should create a child logger with default context', () => {
      const childLogger = logger.child({ component: 'TestComponent' });

      childLogger.info('Child message');

      // eslint-disable-next-line no-console
      expect(console.log).toHaveBeenCalledWith(
        '[INFO]',
        'Child message',
        expect.objectContaining({
          component: 'TestComponent',
        })
      );
    });

    it('should merge child context with additional context', () => {
      const childLogger = logger.child({ component: 'TestComponent' });

      childLogger.info('Message', { action: 'click' });

      // eslint-disable-next-line no-console
      expect(console.log).toHaveBeenCalledWith(
        '[INFO]',
        'Message',
        expect.objectContaining({
          component: 'TestComponent',
          action: 'click',
        })
      );
    });

    it('should allow additional context to override default context', () => {
      const childLogger = logger.child({ component: 'Default' });

      childLogger.info('Message', { component: 'Override' });

      // eslint-disable-next-line no-console
      expect(console.log).toHaveBeenCalledWith(
        '[INFO]',
        'Message',
        expect.objectContaining({
          component: 'Override',
        })
      );
    });
  });

  describe('flush', () => {
    it('should send buffered logs to backend on flush', async () => {
      // Log some messages
      logger.info('Message 1');
      logger.warn('Message 2');

      // Flush
      await logger.flush();

      // Should have sent info and warn logs
      expect(mockInvoke).toHaveBeenCalledWith('log_frontend_event', {
        level: 'info',
        message: 'Message 1',
        context: null,
      });
      expect(mockInvoke).toHaveBeenCalledWith('log_frontend_event', {
        level: 'warn',
        message: 'Message 2',
        context: null,
      });
    });
  });

  describe('admin agent forwarding', () => {
    it('forwards error logs to reportError with stack and context', () => {
      const err = new Error('forward me');
      logger.logError(err, { projectPath: '/tmp/x' });

      expect(mockReportError).toHaveBeenCalledTimes(1);
      const arg = mockReportError.mock.calls[0][0];
      expect(arg.message).toBe('forward me');
      expect(arg.source).toBe('frontend-log');
      expect(arg.stack).toContain('context:');
    });

    it('keeps an Error in context readable: a boot-gate timeout says which step (#118)', async () => {
      logger.error('Failed to check prerequisites', {
        error: new TimeoutError('Full setup status', 20000),
      });

      const report = mockReportError.mock.calls[0][0];
      expect(report.stack).toContain('"name":"TimeoutError"');
      expect(report.stack).toContain('"message":"Full setup status timed out after 20000ms"');
      await vi.waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('log_frontend_event', {
          level: 'error',
          message: 'Failed to check prerequisites',
          context: expect.stringContaining(
            'Full setup status timed out after 20000ms'
          ) as unknown as string,
        });
      });
    });

    it('writes an Error as name, message, string code/type and cause, and leaves other values alone', () => {
      const cause = new Error('spawn failed');
      const err = Object.assign(new Error('Quick setup check failed'), {
        cause,
        type: 'Other',
        code: 'ETIMEDOUT',
      });
      expect(JSON.parse(stringifyContext({ error: err, path: '/x', n: 2 }))).toEqual({
        error: {
          name: 'Error',
          message: 'Quick setup check failed',
          type: 'Other',
          code: 'ETIMEDOUT',
          cause: { name: 'Error', message: 'spawn failed' },
        },
        path: '/x',
        n: 2,
      });
    });

    it('leaves out any other field of an Error (a consent holds a command and a path)', () => {
      const err = Object.assign(new Error('Dev server needs your OK'), {
        name: 'DevServerConsentRequired',
        consent: { command: 'pnpm dev', projectPath: '/Users/someone/ShipStudio/acme' },
        code: 42,
      });
      const json = stringifyContext({ error: err });
      expect(JSON.parse(json)).toEqual({
        error: { name: 'DevServerConsentRequired', message: 'Dev server needs your OK' },
      });
      expect(json).not.toContain('pnpm dev');
      expect(json).not.toContain('acme');
    });

    it('does not throw on an Error that is its own cause', () => {
      const err = new Error('loops on itself');
      Object.assign(err, { cause: err });
      expect(() => logger.error('Self cause', { error: err })).not.toThrow();
      expect(JSON.parse(stringifyContext({ error: err }))).toEqual({
        error: { name: 'Error', message: 'loops on itself', cause: '[loop]' },
      });
    });

    it('does not throw on a cause chain that comes back round (a → b → a)', () => {
      const a = new Error('a');
      const b = new Error('b');
      Object.assign(a, { cause: b });
      Object.assign(b, { cause: a });
      expect(() => logger.error('Chain', { error: a })).not.toThrow();
      expect(JSON.parse(stringifyContext({ error: a }))).toEqual({
        error: {
          name: 'Error',
          message: 'a',
          cause: { name: 'Error', message: 'b', cause: '[loop]' },
        },
      });
    });

    it('writes at most five errors of a chain (four causes)', () => {
      let err = new Error('e6');
      for (let i = 5; i >= 1; i -= 1) err = Object.assign(new Error(`e${i}`), { cause: err });
      const json = stringifyContext({ error: err });
      expect(json).toContain('"message":"e5"');
      expect(json).not.toContain('"message":"e6"');
      expect(json).toContain('[more causes cut]');
    });

    it('does not throw when a value in a cyclic context throws from toString', () => {
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      const hostile = {
        toString(): string {
          throw new Error('x');
        },
      };
      const ctx = { error: new Error('boot failed'), cyclic, hostile };
      expect(() => logger.error('Hostile context', ctx)).not.toThrow();
      expect(JSON.parse(stringifyContext(ctx))).toEqual({
        error: 'Error: boot failed',
        cyclic: '[object Object]',
        hostile: '[unreadable]',
      });
    });

    it('falls back to name: message when the context will not stringify', () => {
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      const ctx = { error: new TimeoutError('Quick setup check', 20000), cyclic };
      expect(() => logger.error('Cyclic context', ctx)).not.toThrow();
      expect(JSON.parse(stringifyContext(ctx))).toEqual({
        error: 'TimeoutError: Quick setup check timed out after 20000ms',
        cyclic: '[object Object]',
      });
    });

    it('preserves an explicit crash source from ErrorBoundary', () => {
      logger.logError(new Error('render failed'), {}, 'frontend-crash');

      expect(mockReportError).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'frontend-crash' })
      );
    });

    it('does not forward non-error levels', () => {
      logger.warn('just a warning');
      logger.info('just info');
      expect(mockReportError).not.toHaveBeenCalled();
    });
  });
});
