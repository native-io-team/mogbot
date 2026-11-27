import { getApp, setApp } from '../src/lib/store';

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { extra: { official: true, androidPush: true } } },
}));
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-application', () => ({
  getIosPushNotificationServiceEnvironmentAsync: jest.fn(() => Promise.resolve('production')),
}));
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
  getDevicePushTokenAsync: jest.fn(() => Promise.resolve({ data: 'a'.repeat(64) })),
}));

import { registerPush, retryablePush } from '../src/lib/push';

describe('registerPush says why it stopped (#66)', () => {
  beforeEach(() => setApp({ push: null }));

  it('registers and keeps the Mac’s answer', async () => {
    await registerPush(() => Promise.resolve({ status: 'on' }));
    expect(getApp().push).toBe('on');
  });

  it('a Mac that errors or doesn’t answer is named, not swallowed', async () => {
    await registerPush(() => Promise.reject(new Error('timeout')));
    expect(getApp().push).toBe('no_reply');
  });

  it('a later foreground try is worth making for exactly the reasons that can change', () => {
    expect(['denied', 'no_token', 'no_reply'].every((p) => retryablePush(p as never))).toBe(true);
    expect(
      ['on', 'off', 'self_build', 'no_entitlement', null].some((p) => retryablePush(p as never))
    ).toBe(false);
  });
});
