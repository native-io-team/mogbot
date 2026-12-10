/**
 * An agent's task list (Designer's G-6): the quiet line under its name and the
 * panel it opens. Four groups in a fixed order (Doing, Next, Waits on you, Done
 * today), the user's own words per row with a small sub line, and amber only on
 * what waits on you. The data is the Mac's task board (`agents_task_board`).
 *
 * @module components/agents/AgentTasksPanel
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AddIcon, CheckIcon, ChevronRightIcon, CloseIcon } from '@/components/icons';
import { IconButton } from '../primitives/IconButton';
import { TextField } from '../primitives/TextField';
import { getTaskBoard, isChecking, type AgentTask } from '../../lib/agentTasks';
import { addAgentTask, type TaskCounts } from '../../lib/agents';
import {
  TASK_CHECKING,
  standingSubLine,
} from '../../../packages/companion-protocol/src/taskWords';
import { isStanding } from '../../../packages/companion-protocol/src/tasks';
import { listen } from '@tauri-apps/api/event';
import { DESK_EVENT, getAwayWaiting, heldTitle, type AwayWaiting } from '../../lib/deskStatus';

export const TASK_COPY = {
  title: 'Tasks',
  ongoing: 'Ongoing',
  doing: 'Doing',
  next: 'Next',
  waits: 'Waits on you',
  done: 'Done today',
  empty: 'Nothing on the list. Ask for something and it lands here.',
  failed: 'Couldn’t reach your Mac. This list is from',
  add: 'Add a task',
  addPlaceholder: 'What needs doing?',
  addFailed: 'Couldn’t add it. Try again.',
  away: 'When you step away',
  awayChip: 'Waiting for you to step away',
  awaySub: 'needs the screen',
  heldSub: 'Chief will show them on your return',
} as const;

/** "5 to do". */
export const toDoLine = (n: number): string => `${n} to do`;

/** The quiet line under the name: a dot, what it is doing, "· 5 to do · 1 waits", a chevron. */
export function TaskLine({ tasks, onOpen }: { tasks: TaskCounts; onOpen: () => void }) {
  const waits = tasks.waits > 0;
  return (
    <button type="button" tabIndex={0} className="agent-task-line" onClick={onOpen}>
      <span className="agent-task-line__dot" data-waits={waits || undefined} aria-hidden="true" />
      {tasks.doing && <span className="agent-task-line__doing">{tasks.doing}</span>}
      <span className="agent-task-line__counts">
        {tasks.doing ? ' · ' : ''}
        {toDoLine(tasks.toDo)}
        {waits && <span className="agent-task-line__waits"> · {tasks.waits} waits</span>}
      </span>
      <ChevronRightIcon size={10} />
    </button>
  );
}

type Group = {
  key: 'ongoing' | 'doing' | 'next' | 'waits' | 'done';
  label: string;
  tasks: AgentTask[];
};

/**
 * The groups, in order: Ongoing (standing jobs, "every day", until the user
 * drops one), then the four; "Done today" is what finished in the last day.
 */
export function groupTasks(open: AgentTask[], recent: AgentTask[], now = Date.now()): Group[] {
  const day = 24 * 60 * 60 * 1000;
  const ongoing = (t: AgentTask) => isStanding(t) && t.state !== 'waiting';
  return [
    { key: 'ongoing', label: TASK_COPY.ongoing, tasks: open.filter(ongoing) },
    {
      key: 'doing',
      label: TASK_COPY.doing,
      tasks: open.filter((t) => t.state === 'doing' && !ongoing(t)),
    },
    {
      key: 'next',
      label: TASK_COPY.next,
      tasks: open.filter((t) => (t.state === 'next' || t.state === 'stuck') && !ongoing(t)),
    },
    { key: 'waits', label: TASK_COPY.waits, tasks: open.filter((t) => t.state === 'waiting') },
    {
      key: 'done',
      label: TASK_COPY.done,
      tasks: recent.filter(
        (t) => (t.state === 'done' || t.state === 'dropped') && now - t.updatedAt < day
      ),
    },
  ];
}

/** A time of day, 24-hour: "22:05". */
function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** A row's sub line: where it came from and when. */
function sub(task: AgentTask): string {
  const at = clock(task.createdAt);
  if (task.state === 'dropped') return task.note ? `Dropped · ${task.note}` : 'Dropped';
  if (isChecking(task)) return TASK_CHECKING;
  const standing = task.state !== 'waiting' ? standingSubLine(task) : null;
  if (standing) return standing;
  if ((task.source === 'agent' || task.source === 'assigned') && task.from)
    return `from ${task.from.name} · ${at}`;
  if (task.state === 'waiting' && task.waitingOn) return `${task.waitingOn}`;
  return task.source === 'user' ? `you asked ${at}` : at;
}

export function AgentTasksPanel({
  agentId,
  counts,
  onClose,
}: {
  agentId: string;
  counts?: TaskCounts;
  onClose: () => void;
}) {
  const [lists, setLists] = useState<{ open: AgentTask[]; recent: AgentTask[] } | null>(null);
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const [, setAsOf] = useState<number>(() => Date.now());
  // "＋ Add a task": one line that becomes an input; the new line lands in Next.
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [addFailed, setAddFailed] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // Work waiting on the desk status (presence): read with the board, and
  // again whenever the status changes (going away runs the queue; coming
  // back empties what was held). Older Macs lack the command: no rows.
  const [away, setAway] = useState<AwayWaiting | null>(null);
  const loadAway = useCallback(() => {
    getAwayWaiting(agentId)
      .then((w) => live.current && setAway(w))
      .catch(() => live.current && setAway(null));
  }, [agentId]);
  useEffect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    listen(DESK_EVENT, () => loadAway())
      .then((un) => (gone ? un() : (stop = un)))
      .catch(() => undefined);
    return () => {
      gone = true;
      stop?.();
    };
  }, [loadAway]);
  const load = useCallback(() => {
    getTaskBoard()
      .then((board) => {
        if (!live.current) return;
        const mine = board.find((b) => b.agentId === agentId);
        setLists({ open: mine?.open ?? [], recent: mine?.recent ?? [] });
        setAsOf(Date.now());
        setFailedAt(null);
      })
      .catch(() => live.current && setFailedAt(Date.now()));
    loadAway();
  }, [agentId, loadAway]);
  useEffect(() => {
    // The board is read when the panel opens; a registry change re-opens it.
    load();
  }, [load, counts?.toDo, counts?.waits, counts?.doing]);
  const submit = () => {
    const title = draft.trim();
    if (!title) return;
    setAddFailed(false);
    addAgentTask(agentId, title)
      .then(() => {
        if (!live.current) return;
        setDraft('');
        setAdding(false);
        load();
      })
      .catch(() => live.current && setAddFailed(true));
  };

  const groups = lists ? groupTasks(lists.open, lists.recent) : [];
  const openCount = counts?.toDo ?? lists?.open.filter((t) => t.state !== 'doing').length ?? 0;
  const queued = away?.queued ?? [];
  const held = away?.held ?? 0;
  const empty =
    lists !== null && groups.every((g) => g.tasks.length === 0) && !queued.length && !held;
  return (
    <aside className="agent-tasks" aria-label={TASK_COPY.title}>
      <header className="agent-tasks__head">
        <h3>{TASK_COPY.title}</h3>
        <span className="agent-tasks__count">{toDoLine(openCount)}</span>
        <IconButton
          tabIndex={0}
          variant="ghost"
          size="compact"
          className="agent-tasks__close"
          icon={<CloseIcon size={12} />}
          onClick={onClose}
          aria-label="Close tasks"
        />
      </header>
      {failedAt !== null && (
        <p className="agent-tasks__failed" role="status">
          {TASK_COPY.failed}{' '}
          {new Date(failedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
        </p>
      )}
      {(queued.length > 0 || held > 0) && (
        <section className="agent-tasks__group">
          <h4>{TASK_COPY.away}</h4>
          {queued.map((q) => (
            <div key={`${q.at}:${q.what}`} className="agent-tasks__row" data-state="away">
              <span className="agent-tasks__text">
                <span className="agent-tasks__title">{q.what}</span>
                <span className="agent-tasks__sub">{TASK_COPY.awaySub}</span>
              </span>
              <span className="agent-tasks__chip">{TASK_COPY.awayChip}</span>
            </div>
          ))}
          {held > 0 && (
            <div className="agent-tasks__row" data-state="held">
              <span className="agent-tasks__text">
                <span className="agent-tasks__title">{heldTitle(held)}</span>
                <span className="agent-tasks__sub">{TASK_COPY.heldSub}</span>
              </span>
              <span className="agent-tasks__held-count">{held}</span>
            </div>
          )}
        </section>
      )}
      {empty ? (
        <p className="agent-tasks__empty">{TASK_COPY.empty}</p>
      ) : (
        groups
          .filter((g) => g.tasks.length > 0)
          .map((g) => (
            <section key={g.key} className="agent-tasks__group">
              <h4>{g.label}</h4>
              {g.tasks.map((t) => (
                <div
                  key={t.id}
                  className="agent-tasks__row"
                  data-state={g.key}
                  data-dropped={t.state === 'dropped' || undefined}
                >
                  <span className="agent-tasks__mark" aria-hidden="true">
                    {g.key === 'done' && t.state !== 'dropped' && <CheckIcon size={10} />}
                  </span>
                  <span className="agent-tasks__text">
                    <span className="agent-tasks__title">{t.title}</span>
                    <span className="agent-tasks__sub">{sub(t)}</span>
                  </span>
                </div>
              ))}
            </section>
          ))
      )}
      <div className="agent-tasks__add">
        {adding ? (
          <>
            <TextField
              className="agent-tasks__add-input"
              aria-label={TASK_COPY.add}
              placeholder={TASK_COPY.addPlaceholder}
              value={draft}
              maxLength={400}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
                if (e.key === 'Escape') {
                  setAdding(false);
                  setDraft('');
                  setAddFailed(false);
                }
              }}
            />
            {addFailed && (
              <p className="agent-tasks__failed" role="status">
                {TASK_COPY.addFailed}
              </p>
            )}
          </>
        ) : (
          <button type="button" className="agent-tasks__add-row" onClick={() => setAdding(true)}>
            <AddIcon size={14} />
            {TASK_COPY.add}
          </button>
        )}
      </div>
    </aside>
  );
}
