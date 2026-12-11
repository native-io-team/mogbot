/**
 * A warm resume keeps the screen you left (designs/needs-you-one/spec.md,
 * "Phone"): however long the app was in the background, and whatever waits,
 * coming back to it moves you nowhere. Only a cold launch chooses.
 */

import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

const mockNavigate = jest.fn();
let mockPath = '/agents';
jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: mockNavigate }),
  usePathname: () => mockPath,
}));
jest.mock('../src/lib/persist', () => ({ readJson: jest.fn(), writeJson: jest.fn() }));
jest.mock('../src/lib/session', () => ({ canCall: () => false }));
jest.mock('../src/lib/needsYou', () => ({
  feedItems: () => [{ key: 'a', kind: 'ask', agentId: 'leadgen', messageId: 'm1', ts: 1 }],
  waitingCount: () => 3,
}));
jest.mock('../src/lib/store', () => {
  const state = {
    link: { kind: 'disconnected' },
    overview: { agents: [] },
    chats: {},
    teamSetup: null,
    welcome: null,
  };
  return { getApp: () => state, useApp: (pick: (s: typeof state) => unknown) => pick(state) };
});

import { useLanding } from '../src/lib/landing';

let listeners: ((s: AppStateStatus) => void)[] = [];
const setAppState = (s: AppStateStatus) => listeners.forEach((l) => l(s));

beforeEach(() => {
  jest.useFakeTimers();
  listeners = [];
  mockNavigate.mockClear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, fn) => {
    listeners.push(fn as (s: AppStateStatus) => void);
    return { remove: () => (listeners = listeners.filter((l) => l !== fn)) } as never;
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('coming back to the app', () => {
  it.each(['/agents', '/projects', '/search', '/catch-up'])(
    'keeps %s after an hour away with things waiting',
    async (path) => {
      mockPath = path;
      await renderHook(() => useLanding());
      await act(async () => {
        setAppState('background');
        jest.advanceTimersByTime(60 * 60 * 1000);
        setAppState('active');
        jest.advanceTimersByTime(5000);
      });
      expect(mockNavigate).not.toHaveBeenCalled();
    }
  );
});
