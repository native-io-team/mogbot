/**
 * The phone's notifications, kept honest:
 *
 * - one per alert, stacked per agent (iOS `threadIdentifier`, the same
 *   thread id the push relay sets), on an Android channel per urgency;
 * - taken back once handled: an approval answered here or at the desk, or
 *   a chat read on either side, removes what it was about, local or pushed;
 * - the app icon's badge is how many agents need you (`needsYouCount`, the
 *   rule the Mac's Dock badge, `notify::badge_now`, and every other count
 *   share), so the icon and the Dock never disagree;
 * - Forget this Mac clears all of it.
 *
 * Notification Center calls fail quietly: a stale banner is a nuisance, a
 * crash on a background tick is worse.
 */

import type { Agent, Alert, TeamSetupView } from '@shipstudio/companion-protocol';
import { needsYouCount } from '@shipstudio/companion-protocol';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { REPLY_CATEGORY } from './actionable';

/** What a notification is about, from a local alert's data or a push's payload. */
export interface Target {
  agentId: string;
  messageId?: string;
  /** `approval` for a local one; `needs_you` for a push. */
  kind?: string;
}

const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : undefined);

export function targetOf(request: Notifications.NotificationRequest | undefined): Target | null {
  if (!request) return null;
  const trigger = request.trigger as {
    payload?: { body?: Record<string, unknown> };
    remoteMessage?: { data?: Record<string, unknown> };
  } | null;
  for (const source of [
    request.content.data,
    trigger?.payload?.body,
    trigger?.remoteMessage?.data,
  ]) {
    const agentId = str(source?.agentId);
    if (!agentId) continue;
    const messageId = str(source?.messageId);
    const kind = str(source?.kind);
    return { agentId, ...(messageId ? { messageId } : {}), ...(kind ? { kind } : {}) };
  }
  return null;
}

const isApproval = (t: Target) => t.kind === 'approval' || t.kind === 'needs_you';

/**
 * The icon's badge: how many agents need you, as the Dock, Home's bar and
 * the tab badge count it. It once added unread replies and every open card,
 * and said 7 beside the Dock's 2.
 */
export const badgeCount = (agents: Agent[], setup?: TeamSetupView | null) =>
  needsYouCount(agents, setup);

const CHANNEL = { needsYou: 'needs-you', replies: 'replies' } as const;

/** Android: approvals interrupt (heads-up), replies don't. Once per launch. */
export async function setupChannels() {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(CHANNEL.needsYou, {
    name: 'Needs you',
    importance: Notifications.AndroidImportance.HIGH,
  }).catch(() => {});
  await Notifications.setNotificationChannelAsync(CHANNEL.replies, {
    name: 'Replies',
    importance: Notifications.AndroidImportance.DEFAULT,
  }).catch(() => {});
}

/** The same alert again replaces the first rather than stacking a copy. */
export const notificationId = (alert: Alert) =>
  alert.messageId ? `${alert.kind}:${alert.messageId}` : undefined;

export async function post(alert: Alert) {
  const { granted } = await Notifications.getPermissionsAsync();
  if (!granted) return;
  const identifier = notificationId(alert);
  await Notifications.scheduleNotificationAsync({
    ...(identifier ? { identifier } : {}),
    content: {
      title: alert.title,
      body: alert.body,
      threadIdentifier: alert.agentId,
      // An agent's reply can be answered on the notification (`REPLY_CATEGORY`).
      ...(alert.kind === 'reply' ? { categoryIdentifier: REPLY_CATEGORY } : {}),
      data: { agentId: alert.agentId, messageId: alert.messageId ?? null, kind: alert.kind },
    },
    trigger:
      Platform.OS === 'android'
        ? { channelId: alert.kind === 'approval' ? CHANNEL.needsYou : CHANNEL.replies }
        : null,
  }).catch(() => {});
}

/**
 * An approval's own notification (`actionable.ts`): its words, its buttons,
 * ids only in its data. Replaces the same card's earlier one.
 */
export async function postNotice(notice: {
  identifier: string;
  title: string;
  subtitle?: string;
  body: string;
  categoryIdentifier: string;
  /** A card's own buttons (a deadline card): registered first. */
  category?: Notifications.NotificationCategory;
  data: Record<string, string>;
}) {
  const { granted } = await Notifications.getPermissionsAsync().catch(() => ({ granted: false }));
  if (!granted) return false;
  if (notice.category) {
    const c = notice.category;
    await Notifications.setNotificationCategoryAsync(c.identifier, c.actions, c.options).catch(
      () => null
    );
  }
  await Notifications.scheduleNotificationAsync({
    identifier: notice.identifier,
    content: {
      title: notice.title,
      ...(notice.subtitle ? { subtitle: notice.subtitle } : {}),
      body: notice.body,
      threadIdentifier: notice.data.agentId,
      categoryIdentifier: notice.categoryIdentifier,
      data: notice.data,
    },
    trigger: Platform.OS === 'android' ? { channelId: CHANNEL.needsYou } : null,
  }).catch(() => {});
  return true;
}

/** A line about an answer that didn't land, opening the card it was about. */
export async function postNote(target: Target, title: string, body: string) {
  const { granted } = await Notifications.getPermissionsAsync().catch(() => ({ granted: false }));
  if (!granted) return;
  await Notifications.scheduleNotificationAsync({
    content: {
      title,
      body,
      threadIdentifier: target.agentId,
      data: { agentId: target.agentId, messageId: target.messageId ?? null, kind: 'approval' },
    },
    trigger: Platform.OS === 'android' ? { channelId: CHANNEL.needsYou } : null,
  }).catch(() => {});
}

/** The relay's kinds (`PushKind` in companion/push.rs). */
export type PushKind = 'needs_you' | 'finished' | 'message';

/**
 * The relay's content-free banner for this agent ("<Agent> needs you" by
 * default), once this phone has posted one with the words: one banner, the
 * one that says something.
 */
export const dismissPushFor = (agentId: string, kinds: PushKind[] = ['needs_you']) =>
  dismissWhere((t) => t.agentId === agentId && !t.messageId && kinds.includes(t.kind as PushKind));

async function dismissWhere(match: (t: Target) => boolean) {
  const shown = await Notifications.getPresentedNotificationsAsync().catch(() => []);
  await Promise.all(
    shown
      .filter((n) => {
        const t = targetOf(n.request);
        return t && match(t);
      })
      .map((n) => Notifications.dismissNotificationAsync(n.request.identifier).catch(() => {}))
  );
}

/** An approval was answered (here or at the desk): its alert is no longer true. */
export const dismissApproval = (agentId: string, messageId: string) =>
  dismissWhere(
    (t) =>
      t.agentId === agentId &&
      // A push carries no message id: once nothing of this agent's waits, it goes too.
      (t.messageId === messageId || (t.kind === 'needs_you' && !t.messageId))
  );

/**
 * A chat was read here or at the desk: its replies are seen. What still
 * waits on you stays until it's answered.
 */
export const dismissRead = (agentId: string, stillWaiting: boolean) =>
  dismissWhere((t) => t.agentId === agentId && !(stillWaiting && isApproval(t)));

let lastBadge: number | null = null;

/** Only with permission (iOS shows no badge without it) and only when it changed. */
export async function setBadge(count: number) {
  if (count === lastBadge) return;
  const { granted } = await Notifications.getPermissionsAsync().catch(() => ({ granted: false }));
  if (!granted) return;
  lastBadge = count;
  await Notifications.setBadgeCountAsync(count).catch(() => {});
}

/** Forget this Mac: nothing it said stays on the Lock Screen, and no count stays on the icon. */
export async function clearAll() {
  lastBadge = null;
  await Notifications.dismissAllNotificationsAsync().catch(() => {});
  await Notifications.setBadgeCountAsync(0).catch(() => {});
}
