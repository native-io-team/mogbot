import * as Notifications from 'expo-notifications';
import { registerPush } from '../src/lib/push';

const mockBuild = { official: true, androidPush: true };
const mockSetApp = jest.fn();
jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-application', () => ({}));
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-constants', () => ({
  expoConfig: {
    get extra() {
      return mockBuild;
    },
  },
}));
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
  getDevicePushTokenAsync: jest.fn(),
}));
jest.mock('../src/lib/store', () => ({
  getApp: () => ({ push: null }),
  setApp: (next: unknown) => mockSetApp(next),
}));
jest.mock('../src/lib/notify', () => ({}));

const deviceToken = Notifications.getDevicePushTokenAsync as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mockBuild.androidPush = true;
});

it('registers a rotated Firebase token on reconnect without using the iOS profile', async () => {
  deviceToken.mockResolvedValueOnce({ data: 'first' }).mockResolvedValueOnce({ data: 'next' });
  const send = jest.fn(async () => ({ status: 'on' as const }));
  await registerPush(send);
  await registerPush(send);
  expect(send.mock.calls).toEqual([
    ['first', 'production'],
    ['next', 'production'],
  ]);
});

it('keeps the prior registration while Firebase is unreachable', async () => {
  deviceToken.mockRejectedValueOnce(new Error('SERVICE_NOT_AVAILABLE'));
  const send = jest.fn();
  await registerPush(send);
  expect(mockSetApp).toHaveBeenCalledWith({ push: 'no_token' });
  expect(send).not.toHaveBeenCalled();
});

it('does not request a Firebase token on a build without Firebase', async () => {
  mockBuild.androidPush = false;
  const send = jest.fn();
  await registerPush(send);
  expect(deviceToken).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
