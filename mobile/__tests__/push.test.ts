import type { NotificationResponse } from 'expo-notifications';
import { agentFromResponse, canReceivePush, pushLine } from '../src/lib/push';

const response = (content: unknown, trigger: unknown) =>
  ({ notification: { request: { content: { data: content }, trigger } } }) as NotificationResponse;

describe('agentFromResponse', () => {
  it('reads a local alert, an APNs push and an FCM push', () => {
    expect(agentFromResponse(response({ agentId: 'a1' }, null))).toBe('a1');
    expect(
      agentFromResponse(response(undefined, { type: 'push', payload: { body: { agentId: 'a2' } } }))
    ).toBe('a2');
    expect(
      agentFromResponse(response({}, { type: 'push', remoteMessage: { data: { agentId: 'a3' } } }))
    ).toBe('a3');
  });

  it('is null for anything else', () => {
    expect(agentFromResponse(null)).toBeNull();
    expect(agentFromResponse(response({ agentId: 7 }, null))).toBeNull();
  });
});

describe('pushLine', () => {
  it('a self-built app says push needs the official build, whatever the Mac says', () => {
    expect(pushLine(null, false)?.value).toBe('Needs the official build');
    expect(pushLine('on', false)?.value).toBe('Needs the official build');
    expect(pushLine('self_build', true)?.value).toBe('Needs the official build');
  });

  it('says what the Mac answered, and nothing before it has', () => {
    expect(pushLine(null, true)).toBeNull();
    expect(pushLine('on', true)?.footer).toMatch(/never what it said/);
    expect(pushLine('off', true)?.value).toBe('Off on your computer');
    expect(pushLine('unavailable', true)?.value).toBe('Not on this computer');
    expect(pushLine('pending', true)?.value).toBe('Connecting');
  });

  it('says to update the Mac when its app is too old to take a token (#25)', () => {
    const line = pushLine('mac_outdated', true);
    expect(line?.value).toMatch(/^Update /);
    expect(line?.footer).toMatch(/only while this app is open/);
  });
});

describe('why a phone has no token', () => {
  it('says each reason in words, never just nothing', () => {
    expect(pushLine('denied', true)?.value).toBe('Off in Settings');
    expect(pushLine('denied', true)?.footer).toMatch(/iOS Settings/);
    expect(pushLine('no_entitlement', true)?.footer).toMatch(/TestFlight/);
    expect(pushLine('no_token', true)?.value).toMatch(/No token/);
    expect(pushLine('denied', true, 'android')?.footer).toMatch(/Android Settings/);
    expect(pushLine('no_reply', true)?.value).toBe('Your computer didn’t take it');
    expect(pushLine('no_service', true, 'android')?.footer).toMatch(
      /Google’s notification service/
    );
  });
});

describe('push on Android', () => {
  it('a self-build names Google Play there, not Apple', () => {
    const footer = pushLine(null, false, 'android')?.footer ?? '';
    expect(footer).toMatch(/Google Play/);
    expect(footer).not.toMatch(/Apple|App Store/);
    expect(pushLine(null, false, 'ios')?.footer).toMatch(/App Store/);
  });

  it('needs Firebase’s config compiled in before it can be woken', () => {
    expect(canReceivePush(true, 'android', false)).toBe(false);
    expect(canReceivePush(true, 'android', true)).toBe(true);
    expect(canReceivePush(true, 'ios', false)).toBe(true);
    expect(canReceivePush(false, 'android', true)).toBe(false);
  });
});
