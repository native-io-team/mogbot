/**
 * Issue 91: "Maximum update depth exceeded", thrown from the store's
 * `setState` while a phone (build 34) opened, inside a 31 s stall.
 *
 * Build 34 applied every event from the Mac as its own store update. Each
 * one is a synchronous render and commit. React counts a commit as nested
 * when it leaves an update behind, and a screen that sets its own state when
 * what it shows changes (an effect, as a list's `componentDidUpdate` does)
 * leaves one behind every time. Frames that piled up during the stall then
 * run back to back, with nothing in between to let that update render, so
 * the count passes 50 and the next store update throws. Real React here,
 * the store's real `setState`, and the events go in the way the session
 * puts them in (`createIncoming`), each in its own task.
 *
 * The fix is `eventBatch.ts` (a6d92120b): catching up is one update, and
 * live events go in on a beat. Undo it (apply each event as it comes) and
 * both tests below fail with the error from the issue.
 *
 * In the background (Android fires no timers there) events used to go in
 * one update each so notifications weren't held back. They wait for the beat
 * too now, and each message is noticed as it comes (`incoming.ts`): undo it
 * and the third test fails the same way.
 */

import type { CompanionEvent } from '@shipstudio/companion-protocol';
import { render, screen } from '@testing-library/react-native';
import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { setFaultReporter } from '../src/lib/fault';
import { createIncoming, type Incoming } from '../src/lib/incoming';
import { getApp, setApp, useApp } from '../src/lib/store';
import { emptySync } from '../src/lib/sync';
import { msg } from './helpers';

/** About what a 42-agent team sends in a few minutes. */
const BURST = 120;

const faults: string[] = [];
let incoming: Incoming | null = null;
let updates = 0;
let unsubscribe = () => {};

/** Sets its own state when the lines it shows change, as a list does. */
function Lines() {
  const lines = useApp((s) => s.chats.a?.messages.length ?? 0);
  const [shown, setShown] = useState(0);
  // The pattern under test: state set in an effect, once per change.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setShown(lines), [lines]);
  return <Text testID="lines">{shown}</Text>;
}

const line = (i: number) =>
  ({ type: 'agents.message', message: msg(`m${i}`, 1000 + i) }) as CompanionEvent;
const at = (seq: number) => ({ epoch: 'e', seq });
/** A task's end: React renders what the frame changed, and nothing else gets a turn. */
const frameDone = async () => {
  for (let i = 0; i < 3; i++) await new Promise<void>((r) => queueMicrotask(r));
};
/** Then a turn for everything else: what the screen set for itself renders. */
const settle = () => new Promise<void>((r) => setTimeout(r, 20));
const actEnvironment = (on: boolean) => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = on;
};

const noticed: string[] = [];

async function open(away = false) {
  setApp({ ...emptySync(), cursor: at(0) });
  await render(<Lines />);
  incoming = createIncoming(
    {
      get: getApp,
      set: setApp,
      notices: [(m, known) => void (known || noticed.push(m.id))],
      snapshot: () => {},
      passed: () => {},
      after: () => {},
    },
    {
      away: () => away,
      // Android in the background: no timer fires.
      ...(away ? { setTimer: () => 'never', clearTimer: () => {}, now: () => 0 } : {}),
    }
  );
  updates = 0;
  unsubscribe = useApp.subscribe(() => updates++);
  // From here the frames arrive the way they do on the phone, not inside act().
  actEnvironment(false);
  return incoming;
}

beforeEach(() => {
  faults.length = 0;
  noticed.length = 0;
  setFaultReporter((e) => faults.push(e instanceof Error ? e.message : String(e)));
});
afterEach(() => {
  actEnvironment(true);
  unsubscribe();
  incoming?.clear();
  incoming = null;
});

describe('a burst of frames from the Mac (#91)', () => {
  it('opening: what was missed goes in as one update, with no update loop', async () => {
    const events = await open();
    events.welcome();
    for (let i = 1; i <= BURST; i++) {
      events.event(line(i), at(i));
      await frameDone();
    }
    events.event({ type: 'sync.caughtUp', cursor: at(BURST) } as CompanionEvent, at(BURST));
    await frameDone();
    await settle();

    expect(faults.filter((f) => f.includes('Maximum update depth'))).toEqual([]);
    expect(updates).toBe(1);
    expect(getApp().chats.a?.messages).toHaveLength(BURST);
    expect(screen.getByTestId('lines').props.children).toBe(BURST);
  });

  it('live: frames right behind each other wait for the beat, with no update loop', async () => {
    const events = await open();
    for (let i = 1; i <= BURST; i++) {
      events.event(line(i), at(i));
      await frameDone();
    }
    // The beat (a timer, which none of the frames gave a turn).
    events.flush();
    await frameDone();
    await settle();

    expect(faults.filter((f) => f.includes('Maximum update depth'))).toEqual([]);
    expect(updates).toBeLessThanOrEqual(2);
    expect(getApp().chats.a?.messages).toHaveLength(BURST);
    expect(screen.getByTestId('lines').props.children).toBe(BURST);
  });

  it('in the background: one notice per line as it comes, the store on the beat, with no update loop', async () => {
    const events = await open(true);
    for (let i = 1; i <= BURST; i++) {
      events.event(line(i), at(i));
      // Each line is noticed (posted) the moment it arrives, not on the beat.
      expect(noticed).toHaveLength(i);
      await frameDone();
    }
    await settle();
    // Back in front, what waited goes in.
    events.flush();
    await frameDone();
    await settle();

    expect(faults.filter((f) => f.includes('Maximum update depth'))).toEqual([]);
    expect(updates).toBeLessThanOrEqual(3);
    expect(new Set(noticed).size).toBe(BURST);
    expect(getApp().chats.a?.messages).toHaveLength(BURST);
    expect(screen.getByTestId('lines').props.children).toBe(BURST);
  });
});
