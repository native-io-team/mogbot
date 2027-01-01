/**
 * An agent's own task list (`agents::tasks` on the Mac), read with
 * `agents.tasks`. (`EndOfDay` stays for older phones: the check-in was
 * removed, and `agents.endOfDay` answers off.) The Mac decides every state;
 * a client only shows them, in the words below.
 */

/** Doing now, next in line, blocked on someone, nudged twice and still open, or closed. */
export type TaskState = 'doing' | 'next' | 'waiting' | 'stuck' | 'done' | 'dropped';

/** The user said it, another agent asked (`message_agent`) or assigned it (`task_assign`), or the agent's own step. */
export type TaskSource = 'user' | 'agent' | 'assigned' | 'own';

export interface AgentTask {
  id: string;
  title: string;
  source: TaskSource;
  /** Who asked, when another agent did. */
  from?: { id: string; name: string };
  state: TaskState;
  createdAt: number;
  updatedAt: number;
  /** On whom or what it waits, when `waiting`. */
  waitingOn?: string;
  note?: string;
  chased: number;
  lastChasedAt: number;
  /** Counts up with every change; an update naming an older one is refused. */
  version?: number;
  /** The message that asked, and the agent's that delivered it (when done). */
  askedMsg?: string;
  deliveredMsg?: string;
  /** The user has looked at it since it finished; only the user sets it. */
  seen?: boolean;
  /** Moved out of Done (after 3 days, or by hand); never deleted. */
  archived?: boolean;
}

/** One agent's list: open asks oldest first, the last few closed. */
export interface AgentTasks {
  agentId: string;
  name: string;
  role: string;
  /** What it is doing this moment, when a turn is running. */
  doing?: string | null;
  open: AgentTask[];
  recent: AgentTask[];
  overloaded: boolean;
  overloadedWhy?: string;
  stuck: number;
}

/** Deprecated: the removed end-of-day check-in (on or off, minutes after midnight). */
export interface EndOfDay {
  on: boolean;
  at: number;
}

/** The state's word in a list. */
export function taskStateLabel(t: Pick<AgentTask, 'state' | 'waitingOn'>): string {
  switch (t.state) {
    case 'doing':
      return 'Doing';
    case 'next':
      return 'Next';
    case 'waiting':
      return t.waitingOn ? `Waiting on ${t.waitingOn}` : 'Waiting';
    case 'stuck':
      return 'Stuck';
    case 'done':
      return 'Done';
    case 'dropped':
      return 'Dropped';
  }
}
