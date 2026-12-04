/**
 * Frontend Logging Service
 *
 * Provides structured logging for the React frontend that:
 * - Logs to console in development
 * - Sends logs to the Rust backend for persistence
 * - Buffers logs to avoid overwhelming the backend
 */

import { invoke } from '@tauri-apps/api/core';
import { reportError } from './errorReporting';

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** How many causes deep an Error in a log context is written. */
const MAX_CAUSES = 5;

/**
 * An Error as plain, public data: name, message, `code`/`type` when they are strings,
 * and its cause chain (Errors only, at most MAX_CAUSES deep, a loop cut where it
 * repeats). Nothing else of its own: a field like DevServerConsentRequired's
 * `consent` holds a project's command and path, and reports become public issues.
 */
function plainError(err: Error, seen: Set<Error>, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = { name: err.name, message: err.message };
  const { code, type, cause } = err as { code?: unknown; type?: unknown; cause?: unknown };
  if (typeof code === 'string') out.code = code;
  if (typeof type === 'string') out.type = type;
  if (cause instanceof Error) {
    if (seen.has(cause)) out.cause = '[loop]';
    else if (depth >= MAX_CAUSES) out.cause = '[more causes cut]';
    else {
      seen.add(cause);
      out.cause = plainError(cause, seen, depth + 1);
    }
  } else if (typeof cause === 'string') {
    out.cause = cause;
  }
  return out;
}

/** One context value as text for the fallback; a value that can't say itself reads `[unreadable]`. */
function fallbackValue(value: unknown): string {
  try {
    return value instanceof Error ? `${value.name}: ${value.message}` : String(value);
  } catch {
    return '[unreadable]';
  }
}

/**
 * Last resort when the context won't stringify (a cycle in a plain object). Never
 * throws: a value whose toString (or an Error's name/message getter) throws reads
 * `[unreadable]`.
 */
function fallbackContext(context: Record<string, unknown>): string {
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(context)) flat[key] = fallbackValue(value);
  return JSON.stringify(flat);
}

/**
 * JSON for a log's context. An Error's `message` and `stack` are not enumerable, so
 * plain `JSON.stringify` turned `{ error }` into `{"error":{"name":"TimeoutError"}}`
 * and every boot-gate timeout read the same (#118). Never throws: logging an error
 * must not become one.
 */
export function stringifyContext(context: Record<string, unknown>): string {
  try {
    return JSON.stringify(context, (_key, value: unknown) =>
      value instanceof Error ? plainError(value, new Set([value]), 1) : value
    );
  } catch {
    return fallbackContext(context);
  }
}

interface LogEntry {
  level: LogLevel;
  message: string;
  context?: Record<string, unknown>;
  timestamp: string;
}

class Logger {
  private buffer: LogEntry[] = [];
  private maxBuffer = 50;
  private flushInterval: ReturnType<typeof setInterval> | null = null;
  private isInitialized = false;
  private beforeUnloadHandler: (() => void) | null = null;

  /**
   * Initialize the logger and start periodic flushing
   */
  init() {
    if (this.isInitialized) return;
    this.isInitialized = true;

    // Clear any stale interval (defensive guard)
    if (this.flushInterval) clearInterval(this.flushInterval);

    // Flush logs to backend every 10 seconds
    this.flushInterval = setInterval(() => {
      void this.flush();
    }, 10000);

    // Flush on page unload
    this.beforeUnloadHandler = () => {
      void this.flush();
    };
    window.addEventListener('beforeunload', this.beforeUnloadHandler);

    this.info('Frontend logger initialized');
  }

  /**
   * Clean up the logger
   */
  destroy() {
    if (this.beforeUnloadHandler) {
      window.removeEventListener('beforeunload', this.beforeUnloadHandler);
      this.beforeUnloadHandler = null;
    }
    if (this.flushInterval) {
      clearInterval(this.flushInterval);
      this.flushInterval = null;
    }
    void this.flush();
    this.isInitialized = false;
  }

  private log(
    level: LogLevel,
    message: string,
    context?: Record<string, unknown>,
    reportSource?: string
  ) {
    const entry: LogEntry = {
      level,
      message,
      context,
      timestamp: new Date().toISOString(),
    };

    // Console output in development
    if (import.meta.env.DEV) {
      const prefix = `[${level.toUpperCase()}]`;
      if (context && Object.keys(context).length > 0) {
        if (level === 'error') {
          console.error(prefix, message, context);
        } else if (level === 'warn') {
          console.warn(prefix, message, context);
        } else if (level === 'debug') {
          // eslint-disable-next-line no-console
          console.debug(prefix, message, context);
        } else {
          // eslint-disable-next-line no-console
          console.log(prefix, message, context);
        }
      } else {
        if (level === 'error') {
          console.error(prefix, message);
        } else if (level === 'warn') {
          console.warn(prefix, message);
        } else if (level === 'debug') {
          // eslint-disable-next-line no-console
          console.debug(prefix, message);
        } else {
          // eslint-disable-next-line no-console
          console.log(prefix, message);
        }
      }
    }

    // Buffer for backend transmission
    this.buffer.push(entry);
    if (this.buffer.length > this.maxBuffer) {
      this.buffer.shift();
    }

    // Immediately send errors to backend, and report them to the admin agent
    if (level === 'error') {
      void this.sendToBackend(entry);
      this.forwardToAdminAgent(entry, reportSource);
    }
  }

  /**
   * Forward an error-level log to the admin agent (docs/error-reporting.md).
   * Every `logger.error`/`logger.logError` call marks something not working
   * as intended, so each one becomes a report — deduped per session and
   * throttled cross-session on the Rust side.
   */
  private forwardToAdminAgent(entry: LogEntry, reportSource?: string) {
    const { stack, ...rest } = entry.context ?? {};
    const parts: string[] = [];
    if (typeof stack === 'string') parts.push(stack);
    if (Object.keys(rest).length > 0) parts.push(`context: ${stringifyContext(rest)}`);
    reportError({
      message: entry.message,
      stack: parts.length > 0 ? parts.join('\n\n') : undefined,
      source: reportSource ?? 'frontend-log',
    });
  }

  private async sendToBackend(entry: LogEntry) {
    try {
      await invoke('log_frontend_event', {
        level: entry.level,
        message: entry.message,
        context: entry.context ? stringifyContext(entry.context) : null,
      });
    } catch {
      // Silently fail - don't create infinite loops
    }
  }

  /**
   * Send buffered logs to backend
   */
  async flush(): Promise<void> {
    if (this.buffer.length === 0) return;

    const logs = [...this.buffer];
    this.buffer = [];

    // Send important logs to backend
    const importantLogs = logs.filter(
      (l) => l.level === 'error' || l.level === 'warn' || l.level === 'info'
    );

    for (const log of importantLogs) {
      await this.sendToBackend(log);
    }
  }

  /**
   * Log debug message (verbose, development only)
   */
  debug(message: string, context?: Record<string, unknown>) {
    this.log('debug', message, context);
  }

  /**
   * Log info message (normal operations)
   */
  info(message: string, context?: Record<string, unknown>) {
    this.log('info', message, context);
  }

  /**
   * Log warning message (potential issues)
   */
  warn(message: string, context?: Record<string, unknown>) {
    this.log('warn', message, context);
  }

  /**
   * Log error message (failures)
   */
  error(message: string, context?: Record<string, unknown>) {
    this.log('error', message, context);
  }

  /**
   * Log an Error object with stack trace
   */
  logError(error: Error, context?: Record<string, unknown>, reportSource?: string) {
    this.log(
      'error',
      error.message,
      {
        ...context,
        stack: error.stack,
        name: error.name,
      },
      reportSource
    );
  }

  /**
   * Create a child logger with preset context
   */
  child(defaultContext: Record<string, unknown>): ChildLogger {
    return new ChildLogger(this, defaultContext);
  }
}

/**
 * Child logger with preset context
 */
class ChildLogger {
  constructor(
    private parent: Logger,
    private defaultContext: Record<string, unknown>
  ) {}

  private mergeContext(context?: Record<string, unknown>) {
    return { ...this.defaultContext, ...context };
  }

  debug(message: string, context?: Record<string, unknown>) {
    this.parent.debug(message, this.mergeContext(context));
  }

  info(message: string, context?: Record<string, unknown>) {
    this.parent.info(message, this.mergeContext(context));
  }

  warn(message: string, context?: Record<string, unknown>) {
    this.parent.warn(message, this.mergeContext(context));
  }

  error(message: string, context?: Record<string, unknown>) {
    this.parent.error(message, this.mergeContext(context));
  }

  logError(error: Error, context?: Record<string, unknown>, reportSource?: string) {
    this.parent.logError(error, this.mergeContext(context), reportSource);
  }
}

// Export singleton instance
export const logger = new Logger();

// Export types
export type { LogLevel, LogEntry, ChildLogger };
