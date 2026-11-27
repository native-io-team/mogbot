/**
 * Real push, through the Mac and the content-free push relay
 * (docs/push-relay.md). The phone's only part: hand the Mac its push token
 * once it may show notifications, and say honestly where that leaves it.
 *
 * - Permission is asked at first need (the "Turn on alerts" card after
 *   pairing, or Settings), never at launch. Without it there is no token.
 * - Only the official build can receive push; a self-built app has no APNs
 *   entitlement, and says so instead of asking.
 * - The token goes to the Mac on every connect (`devices.setPush`); an
 *   unchanged one costs the Mac nothing.
 */

import type { PushEnvironment, PushStatus } from '@shipstudio/companion-protocol';
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { targetOf } from './notify';
import { getApp, setApp } from './store';
import { pairedComputer } from './computer';

/** How alerts work without push: Settings and the after-pairing card say the same. */
export const alertsWhileOpen = (your: string = pairedComputer().your) =>
  `Notifications arrive while this app is open on your phone. While you’re using ${your}, only ${your} notifies.`;

/** The App Store build (or an official EAS build): `extra.official` in app.config.ts. */
export const isOfficialBuild = () => Boolean(Constants.expoConfig?.extra?.official);

/**
 * Whether this build can be woken by push at all. On Android that also needs
 * Firebase's config compiled in (`extra.androidPush`, app.config.ts); a Play
 * build without it works like a phone with the app open.
 */
export const canReceivePush = (
  official: boolean = isOfficialBuild(),
  os: string = Platform.OS,
  androidPush: boolean = Boolean(Constants.expoConfig?.extra?.androidPush)
) => official && (os !== 'android' || androidPush);

/** What Settings says about push, from what is known. Null: say nothing yet. */
/**
 * Push as this phone knows it: the Mac's answer, or `mac_outdated` when the
 * Mac's app is too old to take a push token at all (issue #25).
 */
export type PhonePush =
  | PushStatus
  | 'mac_outdated'
  /** iOS Settings has notifications off for this app: there is no token to give. */
  | 'denied'
  /** The build has no push entitlement with Apple (it can't say which Apple service its tokens are for). */
  | 'no_entitlement'
  /** Apple (or Google) wouldn't hand this phone a token. */
  | 'no_token'
  /** An official Android build compiled without Firebase: nothing can wake it. */
  | 'no_service'
  /** The Mac didn't take the token (it errored or didn't answer). */
  | 'no_reply';

/** Reasons a later try can change: permission turned on, a network back, a Mac that answers. */
export const retryablePush = (p: PhonePush | null | undefined) =>
  p === 'denied' || p === 'no_token' || p === 'no_reply';

export function pushLine(
  status: PhonePush | null,
  official: boolean,
  os: string = Platform.OS
): { value: string; footer: string } | null {
  const comp = pairedComputer();
  if (!official || status === 'self_build') {
    return {
      value: 'Needs the official build',
      footer:
        os === 'android'
          ? `With the app closed, notifications need the Google Play app. This copy was built on ${comp.your}.`
          : `With the app closed, notifications need the App Store app. This copy was built on ${comp.your}, and Apple doesn’t let it receive them.`,
    };
  }
  switch (status) {
    case 'on':
      return {
        value: 'On',
        footer: `${comp.yourCap} can wake this phone through the notification service. Notifications say only that an agent needs you or finished, never what it said. While you’re using ${comp.your}, only ${comp.your} notifies.`,
      };
    case 'pending':
      return {
        value: 'Connecting',
        footer: `${comp.yourCap} couldn’t reach the notification service yet. It tries again with the next one.`,
      };
    case 'off':
      return {
        value: `Off on ${comp.your}`,
        footer: `Turn on phone notifications on ${comp.your}, in Settings → Phone.`,
      };
    case 'denied':
      return {
        value: 'Off in Settings',
        footer: `Notifications are off for this app in ${os === 'android' ? 'Android' : 'iOS'} Settings, so this phone has no way to be woken. Turn them on there, then come back.`,
      };
    case 'no_entitlement':
      return {
        value: 'This build can’t register',
        footer: `This copy of the app has no push entitlement with ${os === 'android' ? 'Google' : 'Apple'}, so it can’t be woken with the app closed. Install the App Store or TestFlight build.`,
      };
    case 'no_token':
      return {
        value: 'No token from Apple',
        footer: `${os === 'android' ? 'Google' : 'Apple'} didn’t give this phone a notification token. Check the network and that notifications are on, then reopen the app.`,
      };
    case 'no_service':
      return {
        value: 'This build can’t register',
        footer: `This copy of the app was built without Google’s notification service, so it can’t be woken with the app closed. Notifications arrive while this app is open.`,
      };
    case 'no_reply':
      return {
        value: `${comp.yourCap} didn’t take it`,
        footer: `This phone has a notification token, but ${comp.your} didn’t accept it (it was busy, asleep or out of reach). It tries again when you open the app.`,
      };
    case 'mac_outdated':
      return {
        value: `Update ${comp.your}`,
        footer: `The app on ${comp.your} is too old to wake this phone, so notifications arrive only while this app is open. Update it on ${comp.your} to get them with the app closed.`,
      };
    case 'unavailable':
      return {
        value: `Not on ${comp.this}`,
        footer: `The app on ${comp.your} has no notification service. Notifications arrive while this app is open.`,
      };
    default:
      return null;
  }
}

/** The agent a tapped notification is about: local (`data`), APNs (`body`) or FCM. */
export const agentFromResponse = (response: Notifications.NotificationResponse | null) =>
  targetOf(response?.notification.request)?.agentId ?? null;

async function environment(): Promise<PushEnvironment | null> {
  if (Platform.OS !== 'ios') return 'production';
  const env = await Application.getIosPushNotificationServiceEnvironmentAsync().catch(() => null);
  return env === 'development' || env === 'production' ? env : null;
}

/** Say why this phone has no token, so Settings can: nothing was silently dropped. */
const noteWhy = (why: PhonePush) => {
  if (getApp().push !== why) setApp({ push: why });
};

/**
 * Tell the Mac this phone's token, if it may have one. Never asks for
 * permission. `call` is the session's request function.
 */
export async function registerPush(
  call: (token: string | null, environment: PushEnvironment) => Promise<{ status: PushStatus }>
): Promise<void> {
  if (!isOfficialBuild()) return setApp({ push: 'self_build' });
  // An official Android build without Firebase has no token to give.
  if (!canReceivePush()) return noteWhy('no_service');
  // iOS simulators have no APNs token; Android emulators with Google Play do get FCM ones.
  if (Platform.OS === 'ios' && !Device.isDevice) return;
  const { granted } = await Notifications.getPermissionsAsync();
  if (!granted) return noteWhy('denied');
  const env = await environment();
  if (!env) return noteWhy('no_entitlement');
  const token: unknown = await Notifications.getDevicePushTokenAsync()
    .then((t): unknown => t.data)
    .catch(() => null);
  if (typeof token !== 'string') return noteWhy('no_token');
  const answered = await call(token, env).catch(() => null);
  if (!answered) return noteWhy('no_reply');
  if (getApp().push !== answered.status) setApp({ push: answered.status });
}
