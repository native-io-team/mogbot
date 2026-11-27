/**
 * #102: a chat whose newest page failed to come (the relay ended the session
 * under it, or the Mac answered busy) showed only the line an event brought,
 * for good: nothing read it again while the link stayed up, and scrolling up
 * pages only a loaded chat. While it's open, the phone asks again.
 */

import type { CompanionEvent, Cursor, WelcomeFrame } from '@shipstudio/companion-protocol';
import { AppState } from 'react-native';
import { msg } from './helpers';

interface Fake {
  opts: { getResume: () => Cursor | undefined };
  event: (e: CompanionEvent, c?: Cursor) => void;
  welcomed: (w: WelcomeFrame) => void;
  state: { kind: string };
  asked: Asked[];
}
interface Asked {
  method: string;
  params: Record<string, unknown>;
  answer: (v: unknown) => void;
  fail: (e: unknown) => void;
}
const mockMade: Fake[] = [];
jest.mock('../src/lib/transport', () => {
  const real = jest.requireActual<typeof import('../src/lib/transport')>('../src/lib/transport');
  class DirectTransport {
    state = { kind: 'connected' };
    event: unknown;
    welcomed: unknown;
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
    asked: unknown[] = [];
    request(method: string, params: unknown) {
      return new Promise((answer, fail) => this.asked.push({ method, params, answer, fail }));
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

import { adopt, setOpenChat, watchLifecycle } from '../src/lib/session';
import { getApp, setApp } from '../src/lib/store';
import { WireFailure } from '../src/lib/transport';

const at = (seq: number): Cursor => ({ epoch: 'e', seq });
const line = (id: string, ts: number) =>
  ({ type: 'agents.message', message: msg(id, ts) }) as CompanionEvent;
const ids = () => (getApp().chats.a?.messages ?? []).map((m) => m.id);
const pages = () => mac.asked.filter((r) => r.method === 'agents.messages');
const busy = () =>
  new WireFailure({ type: 'Protocol', code: 'busy', message: 'The Mac is busy.' } as never);
const history = Array.from({ length: 9 }, (_, i) => msg(`m${i + 1}`, i + 1));

let stop: () => void;
let mac: Fake;

beforeEach(async () => {
  jest.useFakeTimers();
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(() => ({ remove: () => {} }) as never);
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
  mac.welcomed({ t: 'welcome', methods: [], features: [] } as unknown as WelcomeFrame);
});
afterEach(async () => {
  setOpenChat(null);
  // Nothing left waiting for the next test: every ask still open fails.
  for (const r of mac.asked) r.fail(busy());
  await jest.advanceTimersByTimeAsync(120_000);
  for (const r of mac.asked) r.fail(busy());
  stop();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/** The chat open, caught up, its newest page asked for and the newest line arrived by event. */
async function openWithOneLine() {
  setOpenChat('a');
  mac.event({ type: 'sync.caughtUp', cursor: at(0) } as CompanionEvent);
  await jest.advanceTimersByTimeAsync(50);
  expect(pages()).toHaveLength(1);
  mac.event(line('m9', 9), at(1));
  await jest.advanceTimersByTimeAsync(200);
  expect(ids()).toEqual(['m9']);
}

describe('a chat whose newest page failed (#102)', () => {
  it('is read again while it is open, and shows its history', async () => {
    await openWithOneLine();
    pages()[0].fail(busy());
    await jest.advanceTimersByTimeAsync(10_000);
    expect(getApp().link.kind).toBe('connected');
    expect(pages()).toHaveLength(2);
    pages()[1].answer({ messages: history, more: false });
    await jest.advanceTimersByTimeAsync(0);
    expect(ids()).toEqual(history.map((m) => m.id));
    expect(getApp().chats.a?.loaded).toBe(true);
  });

  it('keeps asking, a little slower each time, until a page comes', async () => {
    await openWithOneLine();
    pages()[0].fail(busy());
    await jest.advanceTimersByTimeAsync(10_000);
    pages()[1].fail(busy());
    await jest.advanceTimersByTimeAsync(20_000);
    expect(pages()).toHaveLength(3);
    pages()[2].answer({ messages: history, more: false });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(pages()).toHaveLength(3);
    expect(getApp().chats.a?.loaded).toBe(true);
  });

  it('is not read again once it is closed', async () => {
    await openWithOneLine();
    setOpenChat(null);
    pages()[0].fail(busy());
    await jest.advanceTimersByTimeAsync(60_000);
    expect(pages()).toHaveLength(1);
  });
});
