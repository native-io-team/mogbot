import { describe, expect, it } from 'vitest';
import type { Agent } from './agents';
import { noticeText, noticeTransition, shouldShowNotice } from './agentNotice';

const agent = (over: Partial<Agent> & { state?: 'idle' | 'working' | 'waiting' } = {}) =>
  ({
    id: 'a1',
    name: 'Ada',
    hidden: false,
    pendingApprovals: 0,
    failure: undefined,
    status: { state: over.state ?? 'idle', activity: null, since: null },
    ...over,
  }) as unknown as Agent;

describe('the desk corner notice rule', () => {
  it('says what changed: a turn that ended, or a change into needs-your-OK', () => {
    const working = agent({ state: 'working' });
    expect(noticeTransition(working, agent({ state: 'idle' }))).toBe('finished');
    expect(noticeTransition(agent({ state: 'working' }), agent({ state: 'waiting' }))).toBe(
      'waiting'
    );
    expect(noticeTransition(agent(), agent({ pendingApprovals: 1 }))).toBe('waiting');
    // Nothing to say: no earlier reading, still working, or idle already.
    expect(noticeTransition(undefined, agent({ state: 'idle' }))).toBeNull();
    expect(noticeTransition(agent(), agent({ state: 'working' }))).toBeNull();
    expect(noticeTransition(agent(), agent())).toBeNull();
    // A usage limit resets by itself: quiet. A hidden agent never asks.
    const limited = agent({ failure: { kind: 'usage_limit' } as Agent['failure'] });
    expect(noticeTransition(working, limited)).toBeNull();
    expect(noticeTransition(working, agent({ state: 'idle', hidden: true }))).toBeNull();
  });

  it('shows only when the conversation is not on screen and the user is not typing', () => {
    const away = { onScreen: false, typing: false };
    expect(shouldShowNotice('finished', away)).toBe(true);
    expect(shouldShowNotice('waiting', away)).toBe(true);
    expect(shouldShowNotice('failed', away)).toBe(true);
    // Watching it happen, or looking at it now: no.
    expect(shouldShowNotice('finished', { onScreen: true, typing: false })).toBe(false);
    // Typing in a chat: no.
    expect(shouldShowNotice('waiting', { onScreen: false, typing: true })).toBe(false);
    // No transition: no.
    expect(shouldShowNotice(null, away)).toBe(false);
    expect(noticeText('waiting', 'Ada')).toBe('Ada needs your OK');
    expect(noticeText('finished', 'Ada')).toBe('Ada finished');
  });
});
