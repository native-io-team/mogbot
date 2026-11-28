/**
 * The chat's second try at a row it couldn't scroll to yet (`onScrollToIndexFailed`).
 *
 * The try waits a moment for the rows above to lay out, then scrolls. It runs
 * on a timer, so the chat can have left the screen meanwhile: a pushed photo
 * viewer, or a route away. A scroll dispatched to a list that is no longer on
 * screen is a native command on a view the screen has detached, and that
 * crashed the app (issue #3, SIGSEGV in the UI manager's command dispatch).
 * So the try runs only while the chat is on screen, and leaving it cancels a
 * try that hasn't run yet.
 */

/** The part of a FlatList the retry uses. */
export interface IndexScroller {
  scrollToIndex: (p: { index: number; viewPosition: number; animated: boolean }) => void;
}

/** A pending try: call it to cancel it. */
export type CancelRetry = () => void;

export const INDEX_RETRY_MS = 120;

export function scheduleIndexRetry(
  list: { current: IndexScroller | null },
  onScreen: () => boolean,
  index: number,
  viewPosition: number,
  schedule: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
  cancelTimer: (handle: unknown) => void = (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
): CancelRetry {
  const handle = schedule(() => {
    if (!onScreen()) return;
    list.current?.scrollToIndex({ index, viewPosition, animated: true });
  }, INDEX_RETRY_MS);
  return () => cancelTimer(handle);
}

/**
 * One retry at a time for a chat: a new one replaces the waiting one, and
 * `cancel` drops it (leaving the chat, unmounting).
 */
export function indexRetryController(
  getList: () => IndexScroller | null,
  onScreen: () => boolean,
  schedule?: Parameters<typeof scheduleIndexRetry>[4],
  cancelTimer?: Parameters<typeof scheduleIndexRetry>[5]
) {
  let cancel: CancelRetry | null = null;
  return {
    run(index: number, viewPosition: number) {
      cancel?.();
      cancel = scheduleIndexRetry(
        {
          get current() {
            return getList();
          },
        },
        onScreen,
        index,
        viewPosition,
        schedule,
        cancelTimer
      );
    },
    cancel() {
      cancel?.();
      cancel = null;
    },
  };
}
