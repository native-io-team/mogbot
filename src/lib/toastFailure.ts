/**
 * The one way a caught error becomes an error toast.
 *
 * `useToasts.showToast` reports every error toast to telemetry unless it is
 * marked `expected`, so a by-design refusal (`CommandError::Expected`: a
 * folder that's gone, a card whose request ended, a cancelled prompt) shown
 * through a bare `showToast(formatCommandError(...), 'error')` is filed as a
 * bug each time (issues #71, #78, #86, #97, #98, #99, #105, #110). This keeps
 * the words exactly as before and carries the flag.
 *
 * `prefix` is the sentence the toast leads with ("Failed to save: ").
 * An Error made from a rejected command (`useAsyncState`) keeps the original
 * as its `cause`, which is where the flag is read from.
 */

import {
  asCommandError,
  formatCommandError,
  isExpectedCommandError,
  isProjectFolderGoneError,
} from './errors';
import type { ToastOptions } from '../hooks/useToasts';

type ShowToast = (
  message: string,
  type: 'error',
  action?: undefined,
  options?: ToastOptions
) => void;

export function toastFailure(showToast: ShowToast, error: unknown, prefix = ''): void {
  const cause = error instanceof Error ? (error as Error & { cause?: unknown }).cause : undefined;
  const source = cause ?? error;
  showToast(prefix + formatCommandError(asCommandError(error)), 'error', undefined, {
    // A project folder that's gone is by design too (the flag doesn't always survive IPC).
    expected: isExpectedCommandError(source) || isProjectFolderGoneError(source),
  });
}
