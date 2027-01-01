/**
 * The activity panel opening by itself (`useActivityPanel`'s `auto`), and what
 * the panel says about who is doing what: the running step, a failed one, a
 * turn held for the user's OK, a teammate's steps, a long finished turn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { Agent, AgentMessage, TurnWork } from '../../lib/agents';
import {
  ACTIVITY_AUTO_KEY,
  ACTIVITY_DOCK_MIN,
  ActivityPanel,
  autoTurn,
  useActivityPanel,
  useFitsBeside,
  type AutoActivity,
} from './AgentActivity';
import { FOLD_FROM, FOLD_TO, StepList } from './AgentWork';
import { enterChat, leaveChat, seedWorking } from './activityTestChat';

const T0 = 1_762_290_000_000;
const agent = { id: 'acme', name: 'Acme Site', home: '/h/acme', status: { state: 'working' } };
const acme = agent as Agent;
const turn = (startedAt = T0, agentId = 'acme') => ({ agentId, startedAt });
const work = (over: Partial<TurnWork> = {}): TurnWork => ({
  startedAt: T0,
  stepCount: 1,
  fileCount: 0,
  steps: [{ at: T0 + 1_000, kind: 'read', label: 'Read Footer.tsx' }],
  ...over,
});

interface Props {
  chat: string;
  auto: AutoActivity;
}
const panel = (initial: Props) =>
  renderHook(({ chat, auto }: Props) => useActivityPanel(chat, auto), { initialProps: initial });
const wide = (t: AutoActivity['turn']): AutoActivity => ({ turn: t, fits: true });

beforeEach(() => {
  localStorage.clear();
  enterChat();
});
afterEach(leaveChat);

describe('the panel opens by itself', () => {
  it('opens on the running turn’s first step, not before', () => {
    const hook = panel({ chat: 'a', auto: wide(null) });
    expect(hook.result.current.target).toBeNull();
    hook.rerender({ chat: 'a', auto: wide(turn()) });
    expect(hook.result.current.target).toEqual({ ...turn(), auto: true });
  });

  it('never opens where it would lie over the chat', () => {
    const hook = panel({ chat: 'a', auto: { turn: turn(), fits: false } });
    expect(hook.result.current.target).toBeNull();
    // The window widened mid-turn: there is room now.
    hook.rerender({ chat: 'a', auto: wide(turn()) });
    expect(hook.result.current.target?.auto).toBe(true);
    // And narrowed again: one that opened itself gets out of the chat's way.
    hook.rerender({ chat: 'a', auto: { turn: turn(), fits: false } });
    expect(hook.result.current.target).toBeNull();
  });

  it('stays closed once the user closes it, in every chat, until they open it again', () => {
    const hook = panel({ chat: 'a', auto: wide(turn()) });
    act(() => hook.result.current.close());
    expect(hook.result.current.target).toBeNull();
    expect(localStorage.getItem(ACTIVITY_AUTO_KEY)).toBe('0');
    // The next turn here, and another chat's turn: still closed.
    hook.rerender({ chat: 'a', auto: wide(turn(T0 + 60_000)) });
    expect(hook.result.current.target).toBeNull();
    hook.rerender({ chat: 'b', auto: wide(turn(T0, 'native')) });
    expect(hook.result.current.target).toBeNull();
    expect(panel({ chat: 'c', auto: wide(turn()) }).result.current.target).toBeNull();

    // Opened from the row (or ⌘K): theirs again, and the next turn opens itself.
    act(() => hook.result.current.api.toggle(turn(T0, 'native')));
    expect(localStorage.getItem(ACTIVITY_AUTO_KEY)).toBe('1');
    expect(hook.result.current.target).toEqual(turn(T0, 'native'));
    hook.rerender({ chat: 'b', auto: wide(turn(T0 + 90_000, 'native')) });
    expect(hook.result.current.target).toEqual({ ...turn(T0 + 90_000, 'native'), auto: true });
  });

  it('closing it from the row counts as closing it', () => {
    const hook = panel({ chat: 'a', auto: wide(turn()) });
    act(() => hook.result.current.api.toggle(turn()));
    expect(hook.result.current.target).toBeNull();
    expect(localStorage.getItem(ACTIVITY_AUTO_KEY)).toBe('0');
  });

  it('follows the chat: the next chat’s running turn, or closed when it has none', () => {
    const hook = panel({ chat: 'a', auto: wide(turn()) });
    hook.rerender({ chat: 'b', auto: wide(turn(T0 + 5_000, 'native')) });
    expect(hook.result.current.target).toEqual({ ...turn(T0 + 5_000, 'native'), auto: true });
    hook.rerender({ chat: 'c', auto: wide(null) });
    expect(hook.result.current.target).toBeNull();
  });

  it('keeps showing a turn that ended, until the chat changes', () => {
    const hook = panel({ chat: 'a', auto: wide(turn()) });
    hook.rerender({ chat: 'a', auto: wide(null) });
    expect(hook.result.current.target).toEqual({ ...turn(), auto: true });
    // The next turn in the same chat takes it over at its first step.
    hook.rerender({ chat: 'a', auto: wide(turn(T0 + 60_000)) });
    expect(hook.result.current.target?.startedAt).toBe(T0 + 60_000);
    hook.rerender({ chat: 'a', auto: wide(null) });
    hook.rerender({ chat: 'b', auto: wide(null) });
    expect(hook.result.current.target).toBeNull();
    expect(localStorage.getItem(ACTIVITY_AUTO_KEY)).not.toBe('0');
  });

  it('leaves a finished turn the user opened alone, and closing that changes nothing', () => {
    const hook = panel({ chat: 'a', auto: wide(null) });
    const kept = {
      ...turn(T0 - 600_000),
      kept: { work: work(), agent: acme, messageId: 'm1', ownerId: 'acme' },
    };
    act(() => hook.result.current.api.toggle(kept));
    hook.rerender({ chat: 'a', auto: wide(turn()) });
    expect(hook.result.current.target).toBe(kept);
    act(() => hook.result.current.close());
    expect(localStorage.getItem(ACTIVITY_AUTO_KEY)).not.toBe('0');
  });

  it('in a room, shows the member that has been at it longest, once it has a step', () => {
    const member = (id: string, state: string, w?: TurnWork) =>
      ({ id, status: { state, work: w } }) as Agent;
    expect(
      autoTurn([
        member('a', 'working', work({ startedAt: T0 + 9_000 })),
        member('b', 'working', work({ startedAt: T0 + 2_000 })),
        member('c', 'working', work({ startedAt: T0, stepCount: 0, steps: [] })),
        member('d', 'idle', work({ startedAt: T0 - 9_000 })),
      ])
    ).toEqual(turn(T0 + 2_000, 'b'));
    expect(autoTurn([member('c', 'working')])).toBeNull();
  });

  it('fits only where the dock is wider than the overlay breakpoint', () => {
    const dock = document.createElement('div');
    let width = ACTIVITY_DOCK_MIN;
    Object.defineProperty(dock, 'clientWidth', { get: () => width });
    const first = renderHook(() => useFitsBeside());
    act(() => first.result.current[0](dock));
    expect(first.result.current[1]).toBe(false);
    width = ACTIVITY_DOCK_MIN + 1;
    const second = renderHook(() => useFitsBeside());
    act(() => second.result.current[0](dock));
    expect(second.result.current[1]).toBe(true);
  });

  it('takes no focus when it opened itself, and does when the user opened it', async () => {
    await seedWorking(acme, work(), 'Reading Footer.tsx');
    const ui = (auto: boolean) => (
      <>
        <textarea aria-label="Message" />
        <ActivityPanel target={{ ...turn(), auto }} messages={[]} onClose={() => {}} />
      </>
    );
    const view = render(ui(true));
    const box = screen.getByLabelText('Message');
    box.focus();
    view.rerender(ui(true));
    expect(document.activeElement).toBe(box);
    view.rerender(ui(false));
    expect(document.activeElement).toBe(screen.getByLabelText('What Acme Site is doing'));
  });
});

describe('who is doing what, in the panel', () => {
  const current = {
    call: { kind: 'command', label: 'Running npm test', startedAt: T0 + 5_000 },
    elapsed: '0:07',
    details: null,
  } as never;

  it('marks the running step apart from the finished ones, and a failure with an icon', () => {
    const { container } = render(
      <StepList
        work={work({
          stepCount: 2,
          steps: [
            { at: T0 + 1_000, kind: 'read', label: 'Read Footer.tsx' },
            { at: T0 + 2_000, kind: 'command', label: 'Tried to run npm test', outcome: 'failed' },
          ],
        })}
        agent={acme}
        live={{ activity: null, current }}
      />
    );
    const rows = container.querySelectorAll('.agent-work__step');
    expect(rows).toHaveLength(3);
    expect(rows[0].querySelector('.agent-work__dot')).toBeNull();
    expect(rows[1].querySelector('.agent-work__icon[data-failed]')).not.toBeNull();
    expect(rows[2]).toHaveAttribute('data-current');
    expect(rows[2]).toHaveAttribute('aria-current', 'step');
    expect(rows[2].querySelector('.agent-work__dot')).not.toBeNull();
    expect(rows[2]).toHaveTextContent('0:07');
  });

  it('no step is marked running while it is held for the user’s OK', () => {
    const { container } = render(
      <StepList work={work()} agent={acme} live={{ activity: null, current, waiting: true }} />
    );
    expect(container.querySelector('.agent-work__dot')).toBeNull();
  });

  it('a turn waiting on the user says so and leads to its card', async () => {
    await seedWorking(acme, work(), null);
    await seedWaiting();
    const onReview = vi.fn();
    render(
      <ActivityPanel
        target={turn()}
        messages={[]}
        needsOk={{ line: 'Needs your OK on 1 request', onReview }}
        onClose={() => {}}
      />
    );
    expect(screen.getByText('Waiting for you')).toBeInTheDocument();
    expect(document.querySelector('[data-waiting] .agent-work__dot[data-waiting]')).not.toBeNull();
    expect(screen.getByText('Needs your OK on 1 request')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(onReview).toHaveBeenCalledOnce();
  });

  it('a room’s panel says it waits, with no way to a card it doesn’t have', async () => {
    await seedWaiting();
    render(<ActivityPanel target={turn()} messages={[]} onClose={() => {}} />);
    expect(screen.getByText('Waiting for your OK')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
  });

  it('heads a teammate’s steps with its key and name, and keys the step that asked one', async () => {
    const native = {
      id: 'native',
      name: 'Native App',
      home: '/h/native',
      color: 'amber',
      status: {
        state: 'working',
        work: work({ steps: [{ at: T0 + 3_000, kind: 'read', label: 'Read app.json' }] }),
      },
    };
    await seedWorking(acme, work(), null, [native]);
    const { container } = render(
      <StepList
        work={work({
          steps: [
            { at: T0 + 1_000, kind: 'message', label: 'Messaged Native App', agentId: 'native' },
          ],
        })}
        agent={acme}
        live={{
          activity: null,
          current: {
            call: {
              kind: 'message',
              label: 'Messaging Native App',
              startedAt: T0 + 2_000,
              agentId: 'native',
            },
            elapsed: '0:10',
            details: null,
          } as never,
        }}
      />
    );
    // The finished ask: the teammate's own key in the icon column.
    expect(
      container.querySelector('.agent-work__steps > li:first-child .agent-work__icon .agent-key')
    ).not.toBeNull();
    const who = container.querySelector('.agent-work__nested .agent-work__who');
    expect(who).toHaveTextContent('Native App');
    expect(who).toHaveTextContent(/Working · \d/);
    expect(who?.querySelector('.agent-key')).not.toBeNull();
    expect(container.querySelector('.agent-work__nested')).toHaveTextContent('Read app.json');
  });

  it('folds neighbours that read the same into one row with a count, opened to each with its time', () => {
    const shot = (i: number) => ({
      at: T0 + i * 1_000,
      kind: 'screenshot' as const,
      label: 'Took a screenshot in your Chrome · localhost',
    });
    const steps = [
      { at: T0, kind: 'web' as const, label: 'Opened a page in your Chrome · localhost' },
      shot(1),
      shot(2),
      shot(3),
      shot(4),
      { at: T0 + 5_000, kind: 'web' as const, label: 'Clicked in your Chrome · localhost' },
    ];
    const { container } = render(
      <StepList
        work={work({ stepCount: steps.length, steps, endedAt: T0 + 60_000 })}
        agent={acme}
      />
    );
    expect(container.querySelectorAll('.agent-work__step')).toHaveLength(3);
    const run = screen.getByRole('button', {
      name: 'Took a screenshot in your Chrome · localhost, 4 times. Show each',
    });
    expect(run).toHaveTextContent('×4');
    expect(run).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(run);
    expect(container.querySelectorAll('.agent-work__step')).toHaveLength(6);
    expect([...container.querySelectorAll('.agent-work__time')].map((t) => t.textContent)).toEqual([
      '0:00',
      '0:01',
      '0:02',
      '0:03',
      '0:04',
      '0:05',
    ]);
  });

  it('while it runs only a row new to the list arrives: never a call coming back or a run opening', () => {
    const steps: TurnWork['steps'] = Array.from({ length: 13 }, (_, i) => ({
      at: T0 + i * 1000,
      kind: 'read',
      label: `Read file-${i}.ts`,
    }));
    const list = (count: number, running = false) => (
      <StepList
        agent={acme}
        work={work({ stepCount: count, steps: steps.slice(count - 12, count) })}
        live={{
          activity: null,
          current: running
            ? {
                call: {
                  kind: 'read',
                  label: 'Reading file-12.ts',
                  startedAt: T0 + 12000,
                  streams: false,
                  canStop: false,
                },
                elapsed: '0:01',
                details: null,
              }
            : null,
        }}
      />
    );
    const view = render(list(12));
    const arrived = () => view.container.querySelectorAll('[data-arrived]');
    expect(arrived()).toHaveLength(0);
    const retained = screen.getByText('Read file-10.ts');
    // The window rolls: the call in flight is the one new row.
    view.rerender(list(13, true));
    expect(arrived()).toHaveLength(1);
    expect(arrived()[0]).toHaveTextContent('Reading file-12.ts');
    // It comes back: its step takes the same place, and nothing arrives.
    view.rerender(list(13));
    expect(screen.getByText('Read file-10.ts')).toBe(retained);
    expect(arrived()).toHaveLength(0);
  });

  it('a 388-step turn rests on a dozen rows under one line, runs folded, nothing by the hundred', () => {
    // What the Mac keeps of it: the newest 60, most of them a browser run.
    const words = [
      'Opened a page in your Chrome · localhost',
      'Took a screenshot in your Chrome · localhost',
      'Took a screenshot in your Chrome · localhost',
      'Took a screenshot in your Chrome · localhost',
      'Clicked in your Chrome · localhost',
      'Read script.js',
    ];
    const steps = Array.from({ length: 60 }, (_, i) => ({
      at: T0 + i * 1_000,
      kind: 'web' as const,
      label: words[i % words.length],
    }));
    const { container } = render(
      <StepList work={work({ stepCount: 388, steps, endedAt: T0 + 420_000 })} agent={acme} />
    );
    const rows = () => container.querySelectorAll('.agent-work__step');
    // 60 steps are 40 rows once each run of three is one; 12 of them show.
    expect(rows()).toHaveLength(FOLD_TO + 1);
    const head = rows()[0];
    // 328 not kept and the 42 steps behind the fold, said once.
    expect(head.textContent).toBe('370 earlier steps · Show the last 42');
    expect(container.querySelectorAll('.agent-work__run')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Show the last 42 earlier steps' }));
    expect(rows()).toHaveLength(41);
    expect(rows()[0].textContent).toBe('328 earlier steps');
  });

  it('folds a long finished turn to its last rows, the rest one click away', () => {
    const steps = Array.from({ length: FOLD_FROM + 60 }, (_, i) => ({
      at: T0 + i * 1_000,
      kind: 'read' as const,
      label: `Read file-${i}.ts`,
    }));
    const { container } = render(
      <StepList
        work={work({ stepCount: steps.length, steps, endedAt: T0 + 900_000 })}
        agent={acme}
      />
    );
    expect(container.querySelectorAll('.agent-work__label')).toHaveLength(FOLD_TO);
    expect(screen.getByText(`Read file-${steps.length - 1}.ts`)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: `Show ${steps.length - FOLD_TO} earlier steps` })
    );
    expect(container.querySelectorAll('.agent-work__label')).toHaveLength(steps.length);
  });

  it('says how a turn that is over ended: finished, stopped or didn’t finish', async () => {
    await seedIdle();
    const done = work({ endedAt: T0 + 41_000 });
    const line = (over: Partial<AgentMessage>) =>
      ({
        id: 'm1',
        agentId: 'acme',
        kind: 'agent',
        text: '',
        ts: T0,
        work: done,
        ...over,
      }) as AgentMessage;
    const status = (m: AgentMessage) => {
      const view = render(<ActivityPanel target={turn()} messages={[m]} onClose={() => {}} />);
      const text = view.container.querySelector('.agent-activity__title > p')?.textContent;
      view.unmount();
      return text;
    };
    expect(status(line({}))).toBe('Finished · 41s · 1 step');
    expect(status(line({ stopped: true }))).toBe('Stopped · 41s · 1 step');
    expect(
      status(line({ kind: 'error', failure: { kind: 'interrupted' } } as Partial<AgentMessage>))
    ).toBe('Didn’t finish · 41s · 1 step');
  });
});

/** Acme Site held for the user's OK, one step in. */
const seedWaiting = () => seedState({ state: 'waiting', activity: null, work: work() });
const seedIdle = () => seedState({ state: 'idle', activity: null });

async function seedState(status: object) {
  const { mockIPC } = await import('@tauri-apps/api/mocks');
  const { refreshAgents } = await import('../../lib/agentsStore');
  mockIPC(
    (cmd) =>
      cmd === 'agents_overview' ? { agents: [{ ...agent, status }], engineReady: true } : null,
    { shouldMockEvents: true }
  );
  await act(async () => {
    await refreshAgents();
  });
}
