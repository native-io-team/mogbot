/**
 * The chat's retry at a row it couldn't scroll to (lib/indexRetry, issue #3):
 * it scrolls only while the chat is on screen, and leaving the chat cancels a
 * try that hasn't run. A scroll to a list the screen has detached is the
 * native command that crashed the app.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { INDEX_RETRY_MS, indexRetryController, scheduleIndexRetry } from '../src/lib/indexRetry';

function harness() {
  const queued: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const scrollToIndex = jest.fn();
  const list: { current: { scrollToIndex: typeof scrollToIndex } | null } = {
    current: { scrollToIndex },
  };
  const schedule = (fn: () => void, ms: number) => {
    const t = { fn, ms, cancelled: false };
    queued.push(t);
    return t;
  };
  const cancelTimer = (h: unknown) => {
    (h as { cancelled: boolean }).cancelled = true;
  };
  const run = () => {
    for (const t of queued) if (!t.cancelled) t.fn();
  };
  return { list, scrollToIndex, schedule, cancelTimer, queued, run };
}

describe('scheduleIndexRetry', () => {
  it('scrolls to the row after the short wait, while the chat is on screen', () => {
    const h = harness();
    scheduleIndexRetry(h.list, () => true, 7, 0.5, h.schedule, h.cancelTimer);
    expect(h.queued).toHaveLength(1);
    expect(h.queued[0].ms).toBe(INDEX_RETRY_MS);
    h.run();
    expect(h.scrollToIndex).toHaveBeenCalledWith({ index: 7, viewPosition: 0.5, animated: true });
  });

  it('does not scroll once the chat has left the screen (a pushed viewer, a route away)', () => {
    const h = harness();
    let on = true;
    scheduleIndexRetry(h.list, () => on, 7, 0.5, h.schedule, h.cancelTimer);
    on = false;
    h.run();
    expect(h.scrollToIndex).not.toHaveBeenCalled();
  });

  it('cancelling before it runs means it never scrolls', () => {
    const h = harness();
    const cancel = scheduleIndexRetry(h.list, () => true, 3, 0, h.schedule, h.cancelTimer);
    cancel();
    h.run();
    expect(h.scrollToIndex).not.toHaveBeenCalled();
  });

  it('does nothing when the list has been unmounted by then', () => {
    const h = harness();
    scheduleIndexRetry(h.list, () => true, 3, 0, h.schedule, h.cancelTimer);
    h.list.current = null;
    expect(() => h.run()).not.toThrow();
    expect(h.scrollToIndex).not.toHaveBeenCalled();
  });
});

describe('indexRetryController', () => {
  it('a new try replaces the waiting one', () => {
    const h = harness();
    const c = indexRetryController(
      () => h.list.current,
      () => true,
      h.schedule,
      h.cancelTimer
    );
    c.run(2, 0.5);
    c.run(9, 0);
    h.run();
    expect(h.scrollToIndex).toHaveBeenCalledTimes(1);
    expect(h.scrollToIndex).toHaveBeenCalledWith({ index: 9, viewPosition: 0, animated: true });
  });

  it('cancel drops the waiting try', () => {
    const h = harness();
    const c = indexRetryController(
      () => h.list.current,
      () => true,
      h.schedule,
      h.cancelTimer
    );
    c.run(4, 0.5);
    c.cancel();
    h.run();
    expect(h.scrollToIndex).not.toHaveBeenCalled();
  });
});

describe('the chat wires it', () => {
  it('leaving the chat cancels a pending try, and the try checks the screen', () => {
    const src = readFileSync(join(__dirname, '../src/components/ChatView.tsx'), 'utf8');
    expect(src).toMatch(/onScreen\.current = false;\s*retries\.current\?\.cancel\(\);/);
    expect(src).toMatch(
      /indexRetryController\(\s*\(\) => list\.current,\s*\(\) => onScreen\.current/
    );
    expect(src).toMatch(/if \(!onScreen\.current\) return;\s*list\.current\?\.scrollToOffset/);
    expect(src).toMatch(/retryFor\(\)\.run\(info\.index, viewPosition\)/);
    expect(src).not.toMatch(/setTimeout\(\s*\(\) =>\s*list\.current\?\.scrollToIndex/);
  });
});
