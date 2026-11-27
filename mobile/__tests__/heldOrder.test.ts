/**
 * Issue 77, as the desk (Chat UI b8d49786a): messages sent while one before
 * them still waits for its words go in the order they were sent. A later
 * one whose words are final first waits, dimmed, and goes right after.
 */
let mockId = 0;
jest.mock('expo-crypto', () => ({
  ...jest.requireActual<object>('expo-crypto'),
  randomUUID: () => `id-${++mockId}`,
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

import { hasHeld, holdTidying, isHeld, releaseHeld, setHeldText } from '../src/lib/session';
import { getApp, setApp } from '../src/lib/store';

const sent: string[] = [];
const goes = (clientId: string, text: string) => () => {
  setHeldText('a', clientId, text, false);
  sent.push(text);
};

beforeEach(() => {
  sent.length = 0;
  setApp({ pending: {} });
});

describe('held messages go in the order they were sent', () => {
  it('a later one ready first waits for the one before it, then both go, in order', () => {
    const first = holdTidying('a', 'ask pria');
    const second = holdTidying('a', 'and acme');
    const typed = holdTidying('a', 'thanks', [], [], true);
    expect(hasHeld('a')).toBe(true);
    // The typed one waits its turn without "Tidying…".
    expect(getApp().pending.a?.find((p) => p.clientId === typed)).toMatchObject({
      tidying: true,
      behind: true,
    });

    releaseHeld('a', second, goes(second, 'And Acme.'));
    releaseHeld('a', typed, goes(typed, 'thanks'));
    expect(sent).toEqual([]);
    expect(isHeld('a', second)).toBe(true);

    releaseHeld('a', first, goes(first, 'Ask Priya.'));
    expect(sent).toEqual(['Ask Priya.', 'And Acme.', 'thanks']);
    expect(hasHeld('a')).toBe(false);
  });

  it('nothing before it: it goes at once', () => {
    const only = holdTidying('a', 'hi');
    releaseHeld('a', only, goes(only, 'Hi.'));
    expect(sent).toEqual(['Hi.']);
  });

  it('a send that didn’t go leaves the ones behind it waiting', () => {
    const first = holdTidying('a', 'one');
    const second = holdTidying('a', 'two');
    releaseHeld('a', second, goes(second, 'two'));
    releaseHeld('a', first, () => {});
    expect(sent).toEqual([]);
    expect(isHeld('a', second)).toBe(true);
  });
});
