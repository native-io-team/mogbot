/**
 * #91: "Maximum update depth exceeded" from the store, on a phone opened
 * after a stall. A socket that held its frames hands each over as a task of
 * its own. With one store update per frame, each is a React commit; with
 * React's own work waiting behind the socket (here: a screen that sets state
 * after the store changes), every commit leaves work pending, React counts it
 * as nested, and the 51st throws out of the store's setState. The screens
 * after the one that threw miss that update.
 *
 * Build 34 (04352cacc) applied every event as its own update. Now events go
 * in together (`eventBatch.ts`): in front on the beat, and put away at most
 * `AWAY_BURST` back to back.
 */

import type { CompanionEvent, Cursor } from '@shipstudio/companion-protocol';
import { act, render } from '@testing-library/react-native';
import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { setFaultReporter } from '../src/lib/fault';
import { createIncoming } from '../src/lib/incoming';
import { isAway, setAway } from '../src/lib/relaySocket';
import { getApp, setApp, update, useApp } from '../src/lib/store';
import { applyEvent, emptySync } from '../src/lib/sync';
import { msg } from './helpers';

const FRAMES = 120;
const at = (seq: number): Cursor => ({ epoch: 'e', seq });
const line = (i: number, extra = {}) =>
  ({ type: 'agents.message', message: msg(`m${i}`, i, extra) }) as CompanionEvent;

/** Any screen that sets state of its own once the store has changed. */
function Lines() {
  const count = useApp((s) => s.chats.a?.messages.length ?? 0);
  const [shown, setShown] = useState(0);
  // On purpose: React work left pending after each store commit, as such screens leave.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setShown(count), [count]);
  return <Text>{shown}</Text>;
}

const faults: string[] = [];
const sets = { n: 0 };

/** Each frame as the socket hands it over: a task of its own. */
function frames(
  onFrame: (event: CompanionEvent, cursor: Cursor) => void,
  events: CompanionEvent[]
) {
  return new Promise<void>((done) => {
    events.forEach((event, i) =>
      setImmediate(() => {
        try {
          onFrame(event, at(i + 1));
        } catch (e) {
          faults.push((e as Error).message);
        }
        if (i === events.length - 1) setTimeout(done, 300);
      })
    );
  });
}

const incoming = () =>
  createIncoming(
    {
      get: getApp,
      set: (s) => {
        sets.n++;
        setApp(s);
      },
      notices: [],
      snapshot: () => {},
      passed: () => {},
      after: () => {},
    },
    { away: isAway }
  );

const lines = () => getApp().chats.a?.messages.length ?? 0;
const depth = () => faults.filter((f) => /Maximum update depth/.test(f));
const many = (n = FRAMES) => Array.from({ length: n }, (_, i) => line(i + 1));

let unmount: () => unknown;
beforeEach(async () => {
  faults.length = 0;
  sets.n = 0;
  setFaultReporter((e) => faults.push((e as Error).message));
  setApp({ ...emptySync(), cursor: at(0) });
  ({ unmount } = await render(<Lines />));
  // From here React runs on its own, as on the phone, not inside act().
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAway(false);
  await act(async () => {
    await unmount();
  });
  jest.restoreAllMocks();
});

describe('a backlog of frames, one task each (#91)', () => {
  it('one store update per frame, as build 34 did: React throws from the store', async () => {
    await frames((event, cursor) => update((s) => applyEvent(s, event, cursor)), many());
    expect(depth().length).toBeGreaterThan(0);
  });

  it('in front: no throw, and every line lands', async () => {
    const events = incoming();
    await frames(events.event, many());
    expect(depth()).toEqual([]);
    expect(lines()).toBe(FRAMES);
    expect(sets.n).toBeLessThan(10);
  });

  it('put away: no throw, and every line lands once the backlog is through', async () => {
    setAway(true);
    const events = incoming();
    await frames(events.event, many());
    expect(depth()).toEqual([]);
    // What the cap kept goes with the next flush (a timer here; on Android,
    // the next event, a request's answer or the front).
    events.flush();
    expect(lines()).toBe(FRAMES);
    expect(sets.n).toBeLessThan(20);
  });

  it('put away: a card waiting for an OK at the end of a backlog is not kept', async () => {
    setAway(true);
    const events = incoming();
    const card = line(FRAMES + 1, {
      kind: 'approval',
      approval: { requestId: 'r', status: 'pending', title: 'Send it?' },
    });
    // No timer runs: only the frames themselves.
    jest.spyOn(global, 'setTimeout').mockImplementation((() => 0) as never);
    for (const [i, event] of [...many(20), card].entries()) events.event(event, at(i + 1));
    expect(getApp().chats.a?.messages.at(-1)?.id).toBe(`m${FRAMES + 1}`);
  });
});
