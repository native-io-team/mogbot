import * as Application from 'expo-application';
import * as Notifications from 'expo-notifications';
import { registerPush } from '../src/lib/push';

const app: { push: string | null } = { push: 'on' };

jest.mock('expo-application', () => ({
  ApplicationReleaseType: { APP_STORE: 5 },
  getIosApplicationReleaseTypeAsync: jest.fn(),
  getIosPushNotificationServiceEnvironmentAsync: jest.fn(),
}));
jest.mock('expo-notifications', () => ({
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied', UNDETERMINED: 'undetermined' },
  getPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  getDevicePushTokenAsync: jest.fn(async () => ({ data: 'current-token' })),
}));
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-constants', () => ({ expoConfig: { extra: { official: true } } }));
jest.mock('../src/lib/store', () => ({
  getApp: () => app,
  setApp: (p: { push: string | null }) => Object.assign(app, p),
}));
jest.mock('../src/lib/notify', () => ({}));

const profile = Application.getIosPushNotificationServiceEnvironmentAsync as jest.Mock;
const release = Application.getIosApplicationReleaseTypeAsync as jest.Mock;
const permissions = Notifications.getPermissionsAsync as jest.Mock;
const deviceToken = Notifications.getDevicePushTokenAsync as jest.Mock;

beforeEach(() => {
  app.push = 'on';
});

it.each([
  [null, 5, 'production'],
  ['development', 3, 'development'],
  ['production', 4, 'production'],
] as const)('registers profile %s and release %s as %s', async (p, r, expected) => {
  profile.mockResolvedValue(p);
  release.mockResolvedValue(r);
  const send = jest.fn(async () => ({ status: 'on' as const }));
  await registerPush(send);
  expect(send).toHaveBeenCalledWith('current-token', expected);
});

it('keeps the pairing while replacing an old development registration', async () => {
  profile.mockResolvedValueOnce('development').mockResolvedValueOnce(null);
  release.mockResolvedValue(5);
  deviceToken.mockResolvedValueOnce({ data: 'dev-token' });
  const send = jest.fn(async () => ({ status: 'on' as const }));
  await registerPush(send);
  await registerPush(send);
  expect(send.mock.calls).toEqual([
    ['dev-token', 'development'],
    ['current-token', 'production'],
  ]);
});

it('sends its token on every connect, even when the Mac last said on', async () => {
  profile.mockResolvedValue(null);
  release.mockResolvedValue(5);
  const send = jest.fn(async () => ({ status: 'on' as const }));
  await registerPush(send);
  await registerPush(send);
  expect(send).toHaveBeenCalledTimes(2);
});

it('allowed with no entitlement: tells the Mac it has no token, keeps its own reason', async () => {
  profile.mockResolvedValue(null);
  release.mockResolvedValue(0);
  const send = jest.fn(async () => ({ status: 'off' as const }));
  await registerPush(send);
  expect(send).toHaveBeenCalledWith(null, undefined);
  expect(app.push).toBe('no_entitlement');
});

it('keeps a working registration on a temporary failure and retries on reconnect', async () => {
  profile.mockResolvedValue('production');
  deviceToken.mockRejectedValueOnce(new Error('offline'));
  const send = jest.fn(async () => ({ status: 'on' as const }));
  await registerPush(send);
  expect(send).not.toHaveBeenCalled();
  expect(app.push).toBe('no_token');
  await registerPush(send);
  expect(send).toHaveBeenCalledWith('current-token', 'production');
  expect(app.push).toBe('on');
});

it('a Mac that refuses the null is not an error', async () => {
  profile.mockResolvedValue(null);
  release.mockResolvedValue(0);
  await expect(registerPush(jest.fn(() => Promise.reject(new Error('old Mac'))))).resolves.toBe(
    undefined
  );
  expect(app.push).toBe('no_entitlement');
});

it.each([
  ['undetermined', 'not_asked'],
  ['denied', 'denied'],
] as const)('permission %s: nothing sent, says %s', async (status, why) => {
  permissions.mockResolvedValueOnce({ granted: false, status });
  const send = jest.fn(async () => ({ status: 'on' as const }));
  await registerPush(send);
  expect(send).not.toHaveBeenCalled();
  expect(app.push).toBe(why);
});

it('switched off in the phone’s settings: the Mac is told, its token never taken back (#66)', async () => {
  permissions.mockResolvedValueOnce({ granted: false, status: 'denied' });
  const send = jest.fn(async () => ({ status: 'on' as const }));
  const sayOff = jest.fn(() => Promise.reject(new Error('link went')));
  await registerPush(send, sayOff);
  expect(sayOff).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  expect(app.push).toBe('denied');
});

it('never asked yet is not switched off', async () => {
  permissions.mockResolvedValueOnce({ granted: false, status: 'undetermined' });
  const sayOff = jest.fn(async () => {});
  await registerPush(jest.fn(), sayOff);
  expect(sayOff).not.toHaveBeenCalled();
});
