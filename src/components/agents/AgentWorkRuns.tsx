/**
 * How a long list of steps stays readable, in one place: a run of steps that
 * read the same is one row with a count (`foldRuns`, shared with the phone),
 * a remark made on the way is held to two lines until it is opened, and while
 * a turn runs only a row that is new to the list arrives.
 *
 * @module components/agents/AgentWorkRuns
 */

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { TextButton } from '../primitives/TextButton';

/**
 * A run folded to one row: "Took a screenshot ×4". Its words open it to each
 * step with its own time; nothing is dropped.
 */
export function RunRow({
  entry,
  kind,
  label,
  count,
  icon,
  time,
  onOpen,
}: {
  /** The first step's place in the turn: what the list knows the row by. */
  entry: number;
  kind: string;
  label: string;
  count: number;
  icon: ReactNode;
  /** When the first of them came. */
  time: ReactNode;
  onOpen: () => void;
}) {
  return (
    <li className="agent-work__step agent-work__step--run" data-kind={kind} data-entry={entry}>
      {icon}
      <TextButton
        tabIndex={0}
        className="agent-work__run"
        aria-expanded={false}
        aria-label={`${label}, ${count} times. Show each`}
        title={`${label} ×${count}`}
        onClick={onOpen}
      >
        <span className="agent-work__run-words">{label}</span>
        <span className="agent-work__run-count">×{count}</span>
      </TextButton>
      {time}
    </li>
  );
}

/**
 * Its own words among the steps: two lines in the list, all of them when
 * opened. The toggle is there only when something is actually cut off.
 */
export function ClampedSaid({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  // Measured, and again when the panel's width changes: cut off means the
  // first paragraph is past two lines, or there are more after it.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || open || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const first = el.querySelector('p');
      setCut(
        Boolean(first) &&
          (first!.scrollHeight > first!.clientHeight + 1 || el.querySelectorAll('p').length > 1)
      );
    };
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [children, open]);
  return (
    <>
      <div ref={box} className="agent-work__said-words" data-clamped={!open || undefined}>
        {children}
      </div>
      {(cut || open) && (
        <TextButton
          tabIndex={0}
          className="agent-work__said-more"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show less' : 'Show all'}
        </TextButton>
      )}
    </>
  );
}

/**
 * While a turn runs its list is a window that rolls: only a row new to it is
 * marked as arriving. A call that came back keeps its place (the same entry),
 * and opening a run, opening history or a different turn mark nothing.
 * `turn` is undefined for a finished turn, which never animates.
 */
export function useThreadArrivals(turn: number | undefined, opened: string, revision: string) {
  const list = useRef<HTMLOListElement>(null);
  const previous = useRef<{ turn: number; opened: string; ids: Set<string> } | null>(null);
  useLayoutEffect(() => {
    const before = previous.current;
    if (turn === undefined || !list.current) {
      previous.current = null;
      return;
    }
    const ids = new Set<string>();
    for (const row of Array.from(list.current.children)) {
      const id = row.getAttribute('data-entry');
      if (!id) continue;
      ids.add(id);
      if (before?.turn === turn && before.opened === opened && !before.ids.has(id)) {
        row.setAttribute('data-arrived', '');
      }
    }
    previous.current = { turn, opened, ids };
  }, [turn, opened, revision]);
  return list;
}
