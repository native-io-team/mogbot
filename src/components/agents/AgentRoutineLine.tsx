/**
 * A routine's run in a chat, as Lines (docs/agents.md, "Lines, cards and
 * bars"):
 *
 *   ⟳ Routine · Services health check   Show
 *
 * The line names the routine (`routineLabel`); the instruction it was given,
 * which can be a paragraph with a shell path in it, is behind Show and never
 * on screen at rest. "Scheduled" for a one-time check-in; what fired a
 * "When…" routine, "run now" and "late, was due …" follow the name.
 *
 * Runs of one routine that each gave the same short answer fold into one
 * line (`quietRunGroups`), with the answer said once:
 *
 *   ⟳ Routine · Services health check · ran 3 times, same answer   Show
 *     All six services are healthy. Nothing needs you.
 *
 * Show lists the runs as the chat stores them. Display only.
 *
 * @module components/agents/AgentRoutineLine
 */

import { Fragment, isValidElement, memo, useState, type ReactElement } from 'react';
import { RoutineIcon } from '@/components/icons';
import { TextButton } from '../primitives/TextButton';
import type { AgentMessage } from '../../lib/agents';
import { checkInHead } from '../../../packages/companion-protocol/src/cardWords';
import {
  labelIsWholeNote,
  quietRunsLine,
  routineLabel,
  type QuietRunGroup,
} from '../../lib/routineLines';

/** "Routine · Services health check · late, was due today at 9:00 AM". */
function RoutineHead({ kind, name, rest }: { kind: string; name: string; rest?: string }) {
  return (
    <>
      <RoutineIcon size={12} />
      <span className="agent-checkin__head">
        {kind}
        {name && <span className="agent-checkin__name"> · {name}</span>}
        {rest && <span className="agent-checkin__late"> · {rest}</span>}
      </span>
    </>
  );
}

export const CheckInLine = memo(function CheckInLine({
  message,
  arrived,
}: {
  message: AgentMessage;
  arrived?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Worded once for the desk and the phone (`checkInHead`).
  const [kind, ...rest] = checkInHead(message.checkIn).split(' · ');
  const name = routineLabel(message.text);
  const more = !labelIsWholeNote(message.text, name);
  return (
    <div
      className="agent-checkin"
      data-arrived={arrived || undefined}
      data-message-ids={message.id}
    >
      <span className="agent-peer__line">
        <RoutineHead kind={kind} name={name} rest={rest.join(' · ')} />
        {more && (
          <TextButton tabIndex={0} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? 'Hide' : 'Show'}
          </TextButton>
        )}
      </span>
      {open && <span className="agent-checkin__note">{message.text}</span>}
    </div>
  );
});

/** The fold's id in the chat's one set of open folds. */
export const quietFoldId = (group: QuietRunGroup) => `quiet:${group.key}`;

function QuietRunsLine({
  group,
  open,
  onToggle,
}: {
  group: QuietRunGroup;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="agent-checkin agent-quiet-runs" data-open={open || undefined}>
      <span className="agent-peer__line">
        <RoutineHead
          kind="Routine"
          name={routineLabel(group.note)}
          rest={quietRunsLine(group.count)}
        />
        <TextButton tabIndex={0} aria-expanded={open} onClick={onToggle}>
          {open ? 'Hide' : 'Show'}
        </TextButton>
      </span>
      {!open && <span className="agent-quiet-runs__reply">{group.reply}</span>}
    </div>
  );
}

/**
 * The chat's rows with each quiet group folded into its one line: the line
 * takes the group's first row, and the rest draw only while it is open.
 * `rows[i]` is the row of item `start + i`; a group reaching back past
 * `start` (older lines not mounted yet) folds what is mounted of it, with its
 * whole count. A group whose first mounted row is already folded away by
 * something else (a rewind) is left as it is.
 */
export function foldQuietRuns(
  rows: (ReactElement | null)[],
  groups: readonly QuietRunGroup[],
  start: number,
  open: ReadonlySet<string>,
  onToggle: (id: string) => void
): (ReactElement | null)[] {
  if (groups.length === 0) return rows;
  let out = rows;
  for (const group of groups) {
    const from = Math.max(0, group.from - start);
    const to = group.to - start;
    if (to < 0 || from >= rows.length) continue;
    const first = rows[from];
    if (!first) continue;
    if (out === rows) out = [...rows];
    const id = quietFoldId(group);
    const isOpen = open.has(id);
    const key = isValidElement(first) && first.key != null ? String(first.key) : id;
    out[from] = (
      <Fragment key={key}>
        <QuietRunsLine group={group} open={isOpen} onToggle={() => onToggle(id)} />
        {isOpen && first}
      </Fragment>
    );
    if (!isOpen) for (let i = from + 1; i <= to && i < rows.length; i++) out[i] = null;
  }
  return out;
}
