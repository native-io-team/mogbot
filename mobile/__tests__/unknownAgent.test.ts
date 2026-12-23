/**
 * #124: an agent the phone doesn't list is read again, never called removed.
 * Same harness as sessionEvents.test.ts (its reads in flight are shared per
 * module, so these run in a file of their own).
 *
 * The real session with a transport driven by hand: an event it can't apply
 * never fails a request it has nothing to do with, a reconnect, or the app;
 * and leaving the front (Android stops JavaScript timers there) leaves
 * nothing waiting for one.
 */

import type { CompanionEvent, Cursor, WelcomeFrame } from '@shipstudio/companion-protocol';
import * as Notifications from 'expo-notifications';
import { AppState, type AppStateStatus } from 'react-native';
import { msg } from './helpers';

interface Fake {
  opts: { getResume: () => Cursor | undefined };
  event: (e: CompanionEvent, c?: Cursor) => void;
  welcomed: (w: WelcomeFrame) => void;
  state: { kind: string };
  answer: (v: unknown) => void;
  asked: string[];
}
const mockMade: Fake[] = [];
jest.mock('../src/lib/transport', () => {
  const real = jest.requireActual<typeof import('../src/lib/transport')>('../src/lib/transport');
  class DirectTransport {
    state = { kind: 'connected' };
    event: unknown;
    welcomed: unknown;
    answer: unknown;
    opts: unknown;
    constructor(given: unknown) {
      this.opts = given;
      mockMade.push(this as never);
    }
    onState(l: (s: unknown) => void) {
      l(this.state);
    }
    onRefused() {}
    onWelcome(l: unknown) {
      this.welcomed = l;
    }
    onEvent(l: unknown) {
      this.event = l;
    }
    asked: string[] = [];
    request(method: string) {
      this.asked.push(method);
      return new Promise((r) => (this.answer = r));
    }
    setForeground() {}
    setRoutes() {}
    noteTiming() {}
    retryNow() {}
    close() {}
  }
  return { ...real, DirectTransport };
});
const mockRecord = jest.fn((_: unknown) => Promise.resolve());
jest.mock('../src/lib/crash', () => ({
  recordCrash: (e: unknown) => mockRecord(e),
  sendCrashes: () => Promise.resolve(0),
}));
jest.mock('../src/lib/pairing', () => ({
  ...jest.requireActual<object>('../src/lib/pairing'),
  saveCredentials: () => Promise.resolve(),
  usableRoutes: (r: unknown) => r,
  appInfo: () => ({ version: '1', name: 'x' }),
}));
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: { addEventListener: () => () => {} },
}));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
  scheduleNotificationAsync: jest.fn(() => Promise.resolve('id')),
  getPresentedNotificationsAsync: jest.fn(() => Promise.resolve([])),
  dismissNotificationAsync: jest.fn(() => Promise.resolve()),
  setBadgeCountAsync: jest.fn(() => Promise.resolve()),
}));

import {
  adopt,
  agentStillThere,
  heardOfAgent,
  UNKNOWN_AGENT_READ_MS,
  watchLifecycle,
} from '../src/lib/session';
import { setApp } from '../src/lib/store';

const at = (seq: number): Cursor => ({ epoch: 'e', seq });
const line = (id: string, ts: number) =>
  ({ type: 'agents.message', message: msg(id, ts) }) as CompanionEvent;

let appState: ((s: AppStateStatus) => void) | null = null;
function go(s: AppStateStatus) {
  Object.defineProperty(AppState, 'currentState', { value: s, configurable: true });
  appState?.(s);
}
let lowMemory: (() => void) | null = null;
let stop: () => void;
let mac: Fake;

beforeEach(async () => {
  jest.useFakeTimers();
  mockRecord.mockClear();
  (Notifications.scheduleNotificationAsync as jest.Mock).mockClear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((t, fn) => {
    if (t === 'memoryWarning') lowMemory = fn as () => void;
    else appState = fn as typeof appState;
    return { remove: () => {} } as never;
  });
  go('active');
  await adopt({
    serverId: 's',
    name: 'Mac',
    routes: [{ kind: 'relay', url: 'wss://relay' }],
    deviceId: 'd',
    token: 't',
    secretKey: '',
    pairedAt: 1,
    fingerprint: 'f',
  });
  stop = watchLifecycle();
  mac = mockMade.at(-1)!;
  setApp({ cursor: at(0), chats: {} });
  mac.welcomed({ t: 'welcome', methods: [], features: ['alerts'] } as unknown as WelcomeFrame);
});
afterEach(() => {
  go('active');
  stop();
  jest.restoreAllMocks();
  jest.useRealTimers();
});
const caughtUp = (n: number) =>
  mac.event({ type: 'sync.caughtUp', cursor: at(n) } as CompanionEvent);

describe('the Mac speaks of an agent this phone does not list (#124)', () => {
  const status = (agentId: string) =>
    ({ type: 'agents.status', agentId, status: { state: 'working' } }) as unknown as CompanionEvent;
  const reads = () => mac.asked.filter((m) => m === 'agents.overview').length;
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  // Events land in the store a beat later (`eventBatch.ts`).
  const send = (e: CompanionEvent, c: Cursor) => {
    mac.event(e, c);
    jest.advanceTimersByTime(50);
  };

  it('reads the team again, once per beat, and never for an agent it lists', async () => {
    jest.advanceTimersByTime(UNKNOWN_AGENT_READ_MS + 1);
    setApp({ overview: { agents: [{ id: 'a' }] } as never });
    caughtUp(0);
    jest.advanceTimersByTime(50);
    await Promise.resolve();
    const before = reads();
    send(status('a'), at(1));
    expect(reads()).toBe(before);
    // Travel: working, with a card waiting, missing from the phone's list.
    send(status('travel'), at(2));
    expect(reads()).toBe(before + 1);
    send(status('travel'), at(3));
    send(line('m4', 4), at(4));
    expect(reads()).toBe(before + 1);
    mac.answer({ agents: [{ id: 'a' }] });
    await flush();
    // A beat later, still unlisted: asked again.
    heardOfAgent('travel', Date.now() + UNKNOWN_AGENT_READ_MS + 1);
    expect(reads()).toBe(before + 2);
    mac.answer({ agents: [{ id: 'a' }] });
    await flush();
  });

  it('a chat asks the Mac before it says an agent was removed', async () => {
    setApp({ overview: { agents: [{ id: 'a' }] } as never });
    caughtUp(0);
    jest.advanceTimersByTime(50);
    const there = agentStillThere('travel');
    await flush();
    mac.answer({ agents: [{ id: 'a' }, { id: 'travel' }] });
    await expect(there).resolves.toBe(true);
    const gone = agentStillThere('deleted');
    await flush();
    mac.answer({ agents: [{ id: 'a' }, { id: 'travel' }] });
    await expect(gone).resolves.toBe(false);
  });
});

it('puts a low-memory warning in the trail, with the chat open and no words', () => {
  setApp({ openChat: '0123456789abcdef' });
  const noted: string[] = [];
  Object.assign(mac, { noteTiming: (w: string) => noted.push(w) });
  lowMemory!();
  expect(noted).toEqual(['low memory: chat 01234567, 0 pictures drawn, 0 coming']);
});
