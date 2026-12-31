/**
 * A chat's two pages (`components/ChatPages.tsx`, `lib/chatPages.ts`): the
 * Chat / Activity switch with its count, and when Activity opens by itself:
 * once when a turn starts in the chat on screen, never over words being
 * typed, and never again once the user went back to Chat mid-turn, until
 * they open Activity themselves.
 */

import type { Agent, TurnWork } from '@shipstudio/companion-protocol';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { ChatPagesSwitch, chatStatusLine } from '../src/components/ChatPages';
import { autoAfter, autoOpens, useChatPages } from '../src/lib/chatPages';
import { defaultPrefs, getApp, setApp } from '../src/lib/store';
import { agent } from './helpers';

jest.mock('expo-haptics', () => ({}));
jest.mock('../src/lib/moving', () => ({ useReduceMotion: () => true, useShowing: () => true }));
jest.mock('../src/lib/haptics', () => ({ haptic: { select: jest.fn() } }));
jest.mock('../src/lib/persist', () => ({
  readJson: jest.fn(() => Promise.resolve(null)),
  writeJson: jest.fn(() => Promise.resolve()),
}));

const work = (startedAt: number): TurnWork => ({ startedAt, stepCount: 0, steps: [], fileCount: 0 });
const working = (startedAt: number): Agent =>
  agent({ id: 'qa', status: { state: 'working', activity: null, since: startedAt, work: work(startedAt) } });
const idle = agent({ id: 'qa' });

beforeEach(() => setApp({ prefs: defaultPrefs, composer: {} }));

describe('the switch', () => {
  it('offers Chat and Activity, and a count while cards wait', async () => {
    const onChange = jest.fn();
    const view = await render(<ChatPagesSwitch page="chat" count={0} onChange={onChange} />);
    expect(screen.getByText('Chat')).toBeTruthy();
    expect(screen.queryByTestId('segment-activity-count')).toBeNull();
    await view.rerender(<ChatPagesSwitch page="chat" count={2} onChange={onChange} />);
    expect(screen.getByTestId('segment-activity-count')).toBeTruthy();
    expect(screen.getByLabelText('Activity, 2 waiting')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('segment-activity'));
    expect(onChange).toHaveBeenCalledWith('activity');
  });

  it('marks the page on screen as selected', async () => {
    await render(<ChatPagesSwitch page="activity" count={0} onChange={() => {}} />);
    expect(screen.getByTestId('segment-activity').props.accessibilityState).toMatchObject({
      selected: true,
    });
    expect(screen.getByTestId('segment-chat').props.accessibilityState).toMatchObject({
      selected: false,
    });
  });
});

describe('opening by itself', () => {
  const base = { turn: 10, seen: null, auto: true, typing: false, page: 'chat' as const };
  it('opens when a turn starts here', () => expect(autoOpens(base)).toBe(true));
  it('not for the turn already answered for', () =>
    expect(autoOpens({ ...base, seen: 10 })).toBe(false));
  it('not with nothing running', () => expect(autoOpens({ ...base, turn: null })).toBe(false));
  it('not once the user turned it off', () => expect(autoOpens({ ...base, auto: false })).toBe(false));
  it('never over words being typed', () => expect(autoOpens({ ...base, typing: true })).toBe(false));

  it('going back to Chat mid-turn turns it off; opening Activity turns it on', () => {
    expect(autoAfter('chat', 'activity', true)).toBe(false);
    expect(autoAfter('chat', 'activity', false)).toBeNull();
    expect(autoAfter('activity', 'chat', true)).toBe(true);
    expect(autoAfter('chat', 'chat', true)).toBeNull();
  });

  it('a chat opened mid-turn stays on Chat; the next turn opens Activity once', async () => {
    const hook = await renderHook(({ a }: { a: Agent }) => useChatPages(a), {
      initialProps: { a: working(10) },
    });
    expect(hook.result.current.page).toBe('chat');
    await hook.rerender({ a: idle });
    await hook.rerender({ a: working(20) });
    expect(hook.result.current.page).toBe('activity');
  });

  it('back to Chat while it runs: never again, and the choice is kept', async () => {
    const hook = await renderHook(({ a }: { a: Agent }) => useChatPages(a), {
      initialProps: { a: idle },
    });
    await hook.rerender({ a: working(20) });
    expect(hook.result.current.page).toBe('activity');
    await act(() => hook.result.current.select('chat'));
    expect(hook.result.current.page).toBe('chat');
    expect(getApp().prefs.activityAuto).toBe(false);
    await hook.rerender({ a: idle });
    await hook.rerender({ a: working(30) });
    expect(hook.result.current.page).toBe('chat');
    // Opening it themselves makes it theirs to have again.
    await act(() => hook.result.current.select('activity'));
    expect(getApp().prefs.activityAuto).toBe(true);
  });

  it('holds still while the user is typing', async () => {
    setApp({ composer: { qa: { text: 'half a thought' } } as never });
    const hook = await renderHook(({ a }: { a: Agent }) => useChatPages(a), {
      initialProps: { a: idle },
    });
    await hook.rerender({ a: working(20) });
    expect(hook.result.current.page).toBe('chat');
  });

  it('the live row and “Worked …” open Activity on that turn', async () => {
    const hook = await renderHook(({ a }: { a: Agent }) => useChatPages(a), {
      initialProps: { a: idle },
    });
    await act(() => hook.result.current.open('qa', 5));
    expect(hook.result.current.page).toBe('activity');
    expect(hook.result.current.turn).toEqual({ agentId: 'qa', startedAt: 5 });
    // A finished turn read back changes nothing about opening by itself.
    expect(getApp().prefs.activityAuto).toBe(true);
  });

  it('with no pages (beside its own Activity pane) it is always Chat', async () => {
    const hook = await renderHook(({ a }: { a: Agent }) => useChatPages(a, false), {
      initialProps: { a: idle },
    });
    await hook.rerender({ a: working(20) });
    expect(hook.result.current.page).toBe('chat');
  });
});

describe('the status under the name', () => {
  it('says how long it has worked, that it waits for you, or nothing', () => {
    expect(chatStatusLine(working(0), 61_000)).toBe('Working · 1m 1s');
    expect(chatStatusLine(agent({ id: 'qa', pendingApprovals: 1 }), 0)).toBe('Waiting for you');
    expect(chatStatusLine(idle, 0)).toBeNull();
  });
});
