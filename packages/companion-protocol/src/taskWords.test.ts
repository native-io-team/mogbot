import { describe, expect, it } from 'vitest';
import type { AgentTask, AgentTasks } from './tasks';
import { TASK_CHECKING, taskGroups, taskLine, taskMenuLine, taskSubLine } from './taskWords';

const at = (h: number, m = 0) => new Date(2026, 10, 19, h, m).getTime();
const t = (over: Partial<AgentTask> = {}): AgentTask => ({
  id: 'x',
  title: 'Do it',
  source: 'user',
  state: 'next',
  createdAt: at(9),
  updatedAt: at(9),
  chased: 0,
  lastChasedAt: 0,
  ...over,
});
const list = (open: AgentTask[], recent: AgentTask[] = [], doing: string | null = null) =>
  ({
    agentId: 'a',
    name: 'A',
    role: '',
    doing,
    open,
    recent,
    overloaded: false,
    stuck: 0,
  }) as AgentTasks;

describe('task words', () => {
  it('says the line under the name from the Mac’s counts, or nothing', () => {
    expect(taskLine(undefined)).toBeNull();
    expect(taskLine({ doing: 'Drafting intros', toDo: 5, waits: 1 })).toEqual({
      doing: 'Drafting intros',
      counts: '5 to do · 1 waits',
      waits: 1,
    });
    expect(taskLine({ toDo: 2, waits: 0 })).toEqual({ doing: null, counts: '2 to do', waits: 0 });
    expect(taskLine({ toDo: 2, waits: 3 })?.counts).toBe('2 to do · 3 wait');
  });

  it('says the menu row', () => {
    expect(taskMenuLine({ toDo: 5, waits: 1 })).toBe('1 waits · 5 to do');
    expect(taskMenuLine({ toDo: 5, waits: 0 })).toBe('5 to do');
    expect(taskMenuLine(undefined)).toBe('Nothing on the list');
  });

  it('words who asked and when', () => {
    expect(taskSubLine(t({ createdAt: at(22, 5) }))).toBe('you asked 22:05');
    expect(
      taskSubLine(t({ source: 'agent', from: { id: 'm', name: 'Mail' }, createdAt: at(9, 10) }))
    ).toBe('from Mail · 09:10');
    expect(taskSubLine(t({ state: 'waiting', waitingOn: 'Dana', updatedAt: at(20, 14) }))).toBe(
      'since 20:14 · on Dana'
    );
  });

  it('says Checking for an open line the Chief still has to check, desk and phone alike', () => {
    const checking = t({ state: 'doing', job: { checking_at: at(16) } });
    expect(taskSubLine(checking)).toBe(TASK_CHECKING);
    expect(TASK_CHECKING).toBe('Checking · the Chief checks it against what was asked');
    // Closed, it's what it was: the check is over.
    expect(taskSubLine({ ...checking, state: 'done' })).toBe('you asked 09:00');
    expect(taskSubLine(t({ state: 'doing', job: { checking_at: 0 } }))).toBe('you asked 09:00');
  });

  it('groups in a fixed order, Done being today only', () => {
    const now = at(23);
    const g = taskGroups(
      list(
        [t({ state: 'doing' }), t(), t({ state: 'stuck' })],
        [
          t({ state: 'done', updatedAt: at(21) }),
          t({ state: 'done', updatedAt: at(1) - 86_400_000 }),
          t({ state: 'dropped', updatedAt: at(21) }),
        ]
      ),
      now
    );
    expect([g.doing.length, g.next.length, g.waits.length, g.done.length]).toEqual([1, 1, 1, 1]);
  });
});

describe('Checking', () => {
  it('reads Checking while the Chief checks an owner’s done, never Done', async () => {
    const { taskStateLabel } = await import('./tasks');
    expect(taskStateLabel(t({ state: 'doing', job: { checking_at: at(15) } }))).toBe('Checking');
    expect(taskStateLabel(t({ state: 'doing', job: {} }))).toBe('Doing');
    expect(taskStateLabel(t({ state: 'done', job: { checking_at: 0 } }))).toBe('Done');
  });
});

describe('Ongoing (standing jobs)', () => {
  const aeo = (over: Partial<AgentTask> = {}) =>
    t({
      id: 'aeo',
      title: 'AEO check',
      job: { standing: { every: 'every day at 9:00 AM', runs: 2, last_run_at: at(9, 4) } },
      ...over,
    });

  it('sits first, above Doing, and stays there after a run', async () => {
    const { taskStateLabel } = await import('./tasks');
    const g = taskGroups(list([t({ id: 'n' }), aeo(), t({ id: 'd', state: 'doing' })]), at(12));
    expect(g.ongoing.map((x) => x.id)).toEqual(['aeo']);
    expect(g.next.map((x) => x.id)).toEqual(['n']);
    expect(g.doing.map((x) => x.id)).toEqual(['d']);
    expect(taskStateLabel(aeo())).toBe('Ongoing');
    expect(taskSubLine(aeo())).toBe('every day at 9:00 AM · last ran 09:04');
  });

  it('says not run yet before its first run, and waits with what waits', () => {
    expect(taskSubLine(aeo({ job: { standing: { every: 'every day at 9:00 AM' } } }))).toBe(
      'every day at 9:00 AM · not run yet'
    );
    const waiting = aeo({ state: 'waiting', waitingOn: 'your OK' });
    const g = taskGroups(list([waiting]), at(12));
    expect(g.ongoing).toEqual([]);
    expect(g.waits.map((x) => x.id)).toEqual(['aeo']);
  });

  it('a dropped one is never Ongoing', () => {
    expect(taskSubLine(aeo({ state: 'dropped' }))).not.toMatch(/every day/);
  });
});
