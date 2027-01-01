/**
 * The panel's plain parts (`AgentActivity.tsx`): a section header, the one
 * row shape (key · what, over who · time), the fold under a capped list, and
 * the Now and Done lists for the team and for one agent.
 *
 *   Now  3
 *   [key] Building the iOS app                    ● 3m 12s
 *         Native App
 *   Done
 *   [key] Footer year updated to 2026              2:08 PM
 *         Client Sites
 *         Earlier today ›
 *
 * The work is the first line and has the row's width; whose it is sits
 * under it. One time language: how long under Now, how long it has waited
 * under Needs you, when it ended under Done (the whole date on hover).
 *
 * Keys are the app's own keycap at rest: a blue dot beside a timer says
 * working, an amber one beside an age says waiting, a warning icon says a
 * turn failed. Nothing else carries state.
 *
 * @module components/agents/ActivityRows
 */

import { useState, type ReactNode } from 'react';
import { ChevronRightIcon, WarningIcon } from '@/components/icons';
import type { Agent, TurnWork } from '../../lib/agents';
import { plainActivity, formatClock } from '../../lib/agents';
import { DONE_ROWS, capped, type DoneRow, type NowRow, type TurnRow } from '../../lib/teamPanel';
import { formatDuration, ranOnLine } from '../../../packages/companion-protocol/src/work';
import { useNow } from '../../hooks/useNow';
import { AgentKey } from './AgentKey';
import { useNewKeys } from './useAgentMotion';
import { FinishedSteps } from './AgentWork';
import { RowThumb } from './ActivityResultParts';

/** "Needs you 5", "Now 3", "Done": one quiet header, an optional count, an optional right side. */
export function SectionHead({
  label,
  count,
  right,
}: {
  label: string;
  count?: number;
  right?: ReactNode;
}) {
  return (
    <h4 className="activity-h" tabIndex={-1}>
      {label}
      {count !== undefined && <span className="activity-h__n">{count}</span>}
      {right && <span className="activity-h__right">{right}</span>}
    </h4>
  );
}

/** The key a row leads with: the app's keycap, at rest. */
export function RowKey({ agent }: { agent: Agent }) {
  return <AgentKey id={agent.id} name={agent.name} color={agent.color} size="sm" state="idle" />;
}

interface RowProps {
  /** Whose it is; absent in an agent's own panel, where every row is its. */
  agent?: Agent;
  text: ReactNode;
  /** A result's tiny picture (`RowThumb`), after the words. */
  thumb?: ReactNode;
  time: ReactNode;
  /** What the time says in full (a date), on hover. */
  timeTitle?: string;
  tone: 'wait' | 'now' | 'done';
  /** It failed or was stopped. */
  bad?: boolean;
  label: string;
  /** Its key among what moves when the lists change (`usePanelSettle`). */
  settle?: string;
  /** It joined while the panel was open: it fades in where it lands. */
  arrived?: boolean;
  onClick?: () => void;
}

/** One row: key · what, over who · time. A button when it leads somewhere. */
export function Row({
  agent,
  text,
  thumb,
  time,
  timeTitle,
  tone,
  bad,
  label,
  settle,
  arrived,
  onClick,
}: RowProps) {
  const body = (
    <>
      {agent && <RowKey agent={agent} />}
      <span className="activity-row__text">
        {bad && (
          <span className="activity-warn" aria-hidden>
            <WarningIcon size={14} />
          </span>
        )}
        <span className="activity-row__words">{text}</span>
      </span>
      {agent && <span className="activity-row__name">{agent.name}</span>}
      {thumb}
      <span className="activity-row__time" title={timeTitle}>
        {tone === 'now' && <i className="activity-dot" data-tone="now" aria-hidden />}
        {time}
      </span>
    </>
  );
  const props = {
    className: 'activity-row',
    'data-tone': tone,
    'data-wide': agent ? undefined : true,
    'data-bad': bad || undefined,
    'data-settle': settle,
    'data-arrived': arrived || undefined,
  };
  return onClick ? (
    <button type="button" tabIndex={0} {...props} aria-label={label} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div {...props}>{body}</div>
  );
}

/** When something ended, in full: what a clock time says on hover. */
export const fullDate = (ts: number) =>
  new Date(ts).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' });

/**
 * "Ran on Claude Code · Opus": the record of one turn, in the panel's body.
 * Only what was recorded for that turn; nothing when nothing was. The
 * account it ran on is on hover and keyboard focus (and in the turn's own
 * details), not on the line: an address beside every turn read as clutter
 * (panel critique 8). The header's menu is the next turn's settings, not this.
 */
export function RanOnRecord({
  work,
}: {
  work: Pick<TurnWork, 'engine' | 'account' | 'model'> | null | undefined;
}) {
  const full = ranOnLine(work, true);
  if (!full || !work) return null;
  // With nothing but an account recorded, the account is the line.
  const line = ranOnLine({ engine: work.engine, model: work.model }) ?? ranOnLine(work);
  return (
    <p
      className="activity-ran-on"
      title={`Ran on ${full}`}
      aria-label={`This turn ran on ${full}`}
      tabIndex={0}
    >
      Ran on {line}
    </p>
  );
}

/** "Show 2 more ›", "Earlier today ›": what a capped list holds back. */
export function MoreRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" tabIndex={0} className="activity-more" onClick={onClick}>
      <span>{label}</span>
      <ChevronRightIcon size={12} />
    </button>
  );
}

/** The team's Now: one row per agent mid-turn, its timer ticking; a row opens that agent's steps. */
export function TeamNow({ rows, onDrill }: { rows: NowRow[]; onDrill?: (row: NowRow) => void }) {
  const now = useNow(rows.length > 0);
  const isNew = useNewKeys(rows.map((r) => r.agent.id));
  if (rows.length === 0) return null;
  return (
    <section aria-label="Working now" data-settle="now">
      <SectionHead label="Now" count={rows.length} />
      {rows.map((row) => {
        const doing =
          row.work?.current?.label ?? plainActivity(row.agent.status.activity) ?? 'Working';
        const timer = row.since ? formatDuration(now - row.since) : '';
        return (
          <Row
            key={row.agent.id}
            agent={row.agent}
            tone="now"
            settle={row.agent.id}
            arrived={isNew(row.agent.id)}
            text={doing}
            time={timer}
            label={`${row.agent.name}: ${doing}. Show its steps`}
            onClick={onDrill ? () => onDrill(row) : undefined}
          />
        );
      })}
    </section>
  );
}

/** The team's Done: each agent's latest finished turn today, newest first. */
export function TeamDone({ rows, onOpen }: { rows: DoneRow[]; onOpen?: (row: DoneRow) => void }) {
  const [all, setAll] = useState(false);
  // A turn that just finished is a new line here, whoever's it is.
  const isNew = useNewKeys(rows.map((r) => r.message.id));
  if (rows.length === 0) return null;
  const { shown, more } = capped(rows, DONE_ROWS, all);
  return (
    <section aria-label="Done today" data-settle="done">
      <SectionHead label="Done" />
      {shown.map((row) => (
        <Row
          key={row.agent.id}
          agent={row.agent}
          tone="done"
          settle={row.agent.id}
          arrived={isNew(row.message.id)}
          bad={row.bad}
          text={row.text}
          thumb={<RowThumb agent={row.agent} card={row.message.result} />}
          time={formatClock(row.ts)}
          timeTitle={fullDate(row.ts)}
          label={`${row.agent.name}: ${row.bad ? 'didn’t finish. ' : ''}${row.text}. Open its chat`}
          onClick={onOpen ? () => onOpen(row) : undefined}
        />
      ))}
      {more > 0 && <MoreRow label="Earlier today" onClick={() => setAll(true)} />}
    </section>
  );
}

/**
 * One agent's Done: its turns finished today, "Worked 41s · 3 steps" each,
 * opening that turn's steps in place. `open` is the turn the panel was
 * opened on, shown open.
 */
export function AgentDone({ rows, agent, open }: { rows: TurnRow[]; agent: Agent; open?: number }) {
  const [all, setAll] = useState(false);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  if (rows.length === 0) return null;
  // The turn it was opened on is never behind the fold.
  const at = rows.findIndex((r) => r.work.startedAt === open);
  const { shown, more } = capped(rows, Math.max(DONE_ROWS, at + 1), all);
  const flip = (id: string, isOpen: boolean) => {
    const drop = (set: ReadonlySet<string>) => new Set([...set].filter((k) => k !== id));
    setOpened(isOpen ? drop(opened) : new Set([...opened, id]));
    setClosed(isOpen ? new Set([...closed, id]) : drop(closed));
  };
  return (
    <section aria-label="Done today" data-settle="done">
      <SectionHead label="Done" />
      {shown.map((row) => {
        const id = row.message.id;
        // A turn is known by what it made, else by what was asked; the
        // count of its work is the row's last resort, and its tooltip.
        const result = row.result;
        const isOpen = opened.has(id) || (row.work.startedAt === open && !closed.has(id));
        return (
          <div key={id} className="activity-turn-group">
            <button
              type="button"
              tabIndex={0}
              className="activity-turn"
              aria-expanded={isOpen}
              data-bad={row.bad || undefined}
              onClick={() => flip(id, isOpen)}
            >
              <span className="activity-turn__chev" aria-hidden>
                {row.bad ? <WarningIcon size={14} /> : <ChevronRightIcon size={12} />}
              </span>
              <span className="activity-turn__label" title={row.title ? row.label : undefined}>
                <span className="activity-turn__words">{row.title ?? row.label}</span>
                {row.title && <span className="activity-turn__took">{row.took}</span>}
                <RowThumb agent={agent} card={result} />
              </span>
              <span className="activity-row__time" title={fullDate(row.work.endedAt!)}>
                {formatClock(row.work.endedAt!)}
              </span>
            </button>
            {isOpen && (
              <div className="activity-timeline agent-work">
                <RanOnRecord work={row.work} />
                <FinishedSteps
                  work={row.work}
                  agent={agent}
                  messageId={id}
                  ownerId={row.message.agentId}
                />
              </div>
            )}
          </div>
        );
      })}
      {more > 0 && <MoreRow label="Earlier today" onClick={() => setAll(true)} />}
    </section>
  );
}
