/**
 * The task list as people read it: the line under an agent's name, the four
 * groups and each row's sub line. The Mac decides every state (`tasks.ts`);
 * this words them, one place for desk and phone.
 */
import type { TaskCounts } from './model';
import { isStanding, type AgentTask, type AgentTasks } from './tasks';

export const TASK_WORDS = {
  title: 'Tasks',
  /** Standing jobs ("every day"): above the rest, until the user drops one. */
  ongoing: 'Ongoing',
  doing: 'Doing',
  next: 'Next',
  waits: 'Waits on you',
  doneToday: 'Done today',
  empty: 'Nothing on the list. Ask for something and it lands here.',
  nothing: 'Nothing on the list',
  /** "Couldn't reach your Mac. This list is from 20:14." */
  stale: (mac: string, at: string) => `Couldn’t reach ${mac}. This list is from ${at}.`,
} as const;

/** "22:05", the 24-hour clock the lists use. */
export const taskClock = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * The line under the agent's name when it has open work (`Agent.tasks`): what
 * it is doing, then "· 5 to do · 1 waits". Null when the Mac sent nothing:
 * nothing open and not working.
 */
export function taskLine(
  tasks: TaskCounts | null | undefined
): { doing: string | null; counts: string; waits: number } | null {
  if (!tasks) return null;
  const parts = [`${tasks.toDo} to do`];
  if (tasks.waits > 0) parts.push(`${tasks.waits} ${tasks.waits === 1 ? 'waits' : 'wait'}`);
  return { doing: tasks.doing?.trim() || null, counts: parts.join(' · '), waits: tasks.waits };
}

/** The ⋯ menu's Tasks subtitle: "1 waits · 5 to do". */
export function taskMenuLine(tasks: TaskCounts | null | undefined): string {
  if (!tasks) return TASK_WORDS.nothing;
  return tasks.waits > 0
    ? `${tasks.waits} ${tasks.waits === 1 ? 'waits' : 'wait'} · ${tasks.toDo} to do`
    : `${tasks.toDo} to do`;
}

/** An owner's done on a goal with the user's time, until the Chief's check. */
export const TASK_CHECKING = 'Checking · the Chief checks it against what was asked';

/**
 * A standing job's sub line: how often, then its last run ("every day at
 * 9:00 AM · last ran 09:04"), or "not run yet". Null for any other line.
 */
export function standingSubLine(t: Pick<AgentTask, 'state' | 'job'>): string | null {
  const s = isStanding(t) ? t.job?.standing : undefined;
  if (!s) return null;
  const last = (s.last_run_at ?? 0) > 0 ? `last ran ${taskClock(s.last_run_at!)}` : 'not run yet';
  return `${s.every.trim() || 'on a schedule'} · ${last}`;
}

/** A row's sub line: who asked and when, or since when it waits. */
export function taskSubLine(t: AgentTask): string {
  const standing = standingSubLine(t);
  if (standing && t.state !== 'waiting' && t.state !== 'stuck') return standing;
  if (t.state !== 'done' && t.state !== 'dropped' && (t.job?.checking_at ?? 0) > 0) {
    return TASK_CHECKING;
  }
  const asked =
    (t.source === 'agent' || t.source === 'assigned') && t.from
      ? `from ${t.from.name} · ${taskClock(t.createdAt)}`
      : t.source === 'own'
        ? `its own step · ${taskClock(t.createdAt)}`
        : `you asked ${taskClock(t.createdAt)}`;
  if (t.state === 'waiting' || t.state === 'stuck') {
    const on = t.waitingOn ? ` · on ${t.waitingOn}` : '';
    return `since ${taskClock(t.updatedAt)}${on}`;
  }
  return asked;
}

export interface TaskGroups {
  /** Standing jobs, first: what it does every day stays in view. */
  ongoing: AgentTask[];
  doing: AgentTask[];
  next: AgentTask[];
  waits: AgentTask[];
  done: AgentTask[];
}

/** The four groups in their fixed order; "Done today" is what closed since midnight. */
export function taskGroups(tasks: AgentTasks, now: number): TaskGroups {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const waits = (t: AgentTask) => t.state === 'waiting' || t.state === 'stuck';
  // A standing job that waits on the user is shown with what waits.
  const ongoing = (t: AgentTask) => isStanding(t) && !waits(t);
  return {
    ongoing: tasks.open.filter(ongoing),
    doing: tasks.open.filter((t) => t.state === 'doing' && !ongoing(t)),
    next: tasks.open.filter((t) => t.state === 'next' && !ongoing(t)),
    waits: tasks.open.filter(waits),
    done: tasks.recent.filter((t) => t.state === 'done' && t.updatedAt >= midnight.getTime()),
  };
}
