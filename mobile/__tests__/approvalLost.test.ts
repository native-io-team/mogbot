/**
 * Issue 112: Allow on the phone "doesn't go through". The Mac takes the
 * answer, the link drops before its reply arrives, and the phone showed an
 * error with the card still open; a second tap got "Already answered:
 * Allowed." as another error. The real session with a transport driven by
 * hand: an answer whose reply was lost is asked again (the Mac acts on one
 * answer per card), and the Mac saying it already took *this* answer is a
 * success, never an error.
 */

import type { AgentMessage, WelcomeFrame } from '@shipstudio/companion-protocol';
import { msg } from './helpers';

interface Ask {
  method: string;
  params: Record<string, unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}
interface Fake {
  welcomed: (w: WelcomeFrame) => void;
  asks: Ask[];
}
const mockMade: Fake[] = [];
jest.mock('../src/lib/transport', () => {
  const real = jest.requireActual<typeof import('../src/lib/transport')>('../src/lib/transport');
  class DirectTransport {
    state = { kind: 'connected' };
    welcomed: unknown;
    asks: Ask[] = [];
    constructor() {
      mockMade.push(this as never);
    }
    onState(l: (s: unknown) => void) {
      l(this.state);
    }
    onRefused() {}
    onWelcome(l: unknown) {
      this.welcomed = l;
    }
    onEvent() {}
    request(method: string, params: Record<string, unknown>) {
      return new Promise((resolve, reject) => this.asks.push({ method, params, resolve, reject }));
    }
    setForeground() {}
    setRoutes() {}
    noteTiming() {}
    retryNow() {}
    close() {}
  }
  return { ...real, DirectTransport };
});
jest.mock('../src/lib/crash', () => ({
  recordCrash: () => Promise.resolve(),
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

import { WireFailure } from '../src/lib/transport';
import { adopt, answerApproval } from '../src/lib/session';
import { getApp, setApp } from '../src/lib/store';

let mac: Fake;
const card = (): AgentMessage =>
  msg('c1', 1_000, {
    kind: 'approval',
    text: '',
    approval: { requestId: 'r1', title: 'Push to main?', detail: '', status: 'pending' } as never,
  });
const status = () => getApp().chats.a?.messages.find((m) => m.id === 'c1')?.approval?.status;
const answers = () => mac.asks.filter((a) => a.method === 'agents.answerApproval');
const lost = () =>
  new WireFailure({ type: 'Protocol', code: 'not_connected', message: 'Not connected.' } as never);
const refused = (message: string) =>
  new WireFailure({ type: 'Protocol', code: 'refused', message } as never);
/** Lets the session's promise chain run up to the next request. */
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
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
  mac = mockMade.at(-1)!;
  mac.welcomed({ t: 'welcome', methods: [], features: [] } as unknown as WelcomeFrame);
  setApp({ chats: { a: { messages: [card()], hasMore: false } } as never });
});

describe('Allow whose reply was lost in a drop', () => {
  it('is asked again, and the Mac saying it took this Allow is a success: the card shows Allowed', async () => {
    const done = answerApproval('a', 'r1', true);
    await settle();
    answers()[0].reject(lost());
    await settle();
    expect(answers()).toHaveLength(2);
    expect(answers()[1].params).toMatchObject({ agentId: 'a', requestId: 'r1', allow: true });
    answers()[1].reject(refused('Already answered: Allowed.'));
    await expect(done).resolves.toBeUndefined();
    expect(status()).toBe('allowed');
  });

  it('never reached the Mac: the second ask is the one it takes', async () => {
    const done = answerApproval('a', 'r1', true);
    await settle();
    answers()[0].reject(new WireFailure({ type: 'Timeout', cmd: 'x', secs: 30 } as never));
    await settle();
    answers()[1].resolve(null);
    await expect(done).resolves.toBeUndefined();
    expect(answers()).toHaveLength(2);
  });

  it('asks again once, not forever', async () => {
    const done = answerApproval('a', 'r1', true);
    await settle();
    answers()[0].reject(lost());
    await settle();
    answers()[1].reject(lost());
    await expect(done).rejects.toThrow('Not connected.');
    expect(answers()).toHaveLength(2);
  });
});

describe('a second tap on a card that still looked open', () => {
  it('"Already answered" with this answer is a success, not an error', async () => {
    const done = answerApproval('a', 'r1', true);
    await settle();
    answers()[0].reject(refused('Already answered: Allowed.'));
    await expect(done).resolves.toBeUndefined();
    expect(status()).toBe('allowed');
  });

  it('a denial with a note matches a deny', async () => {
    const done = answerApproval('a', 'r1', false, false, 'not now');
    await settle();
    answers()[0].reject(refused('Already answered: Denied ("not now").'));
    await expect(done).resolves.toBeUndefined();
    expect(status()).toBe('denied');
  });

  it('someone else’s answer is still said, and the card closes', async () => {
    const done = answerApproval('a', 'r1', true);
    await settle();
    answers()[0].reject(refused('Already answered: Denied.'));
    await expect(done).rejects.toThrow('Already answered: Denied.');
    expect(status()).toBe('expired');
  });

  it('a refusal the Mac did answer is never asked again', async () => {
    const done = answerApproval('a', 'r1', true);
    await settle();
    answers()[0].reject(refused('That key has to be typed.'));
    await expect(done).rejects.toThrow('That key has to be typed.');
    expect(answers()).toHaveLength(1);
  });
});
