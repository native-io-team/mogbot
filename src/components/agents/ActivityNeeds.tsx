/**
 * "Needs you" in the panel beside a chat (`AgentActivity.tsx`): the first
 * thing waiting is open as a card with its real answers, the rest are one
 * line each, and a line opens as the card.
 *
 *   Needs you  5
 *   ┌ [key] Client Sites                       ● 11m ┐
 *   │ 3 steps to go live …                           │
 *   │ 1 of 5                      Deny D  Allow all 3 A │
 *   └────────────────────────────────────────────────┘
 *   [key] Lead Gen   Click “Send” on mail.google.com   4m
 *         1 more ›
 *
 * Nothing about answering lives here. A request is the chat's own card
 * (`ApprovalCard`, its guard, its keys, its "Always allow" and note) answered
 * through the same command (`answerApproval`), so the Mac's one-answer gate
 * decides as it does anywhere. A result is its own card (`ActivityResult`):
 * the work at a glance, its details in place, marked seen with "Looks good"
 * (`markResultReviewed`). A result's line carries its picture, when it has one.
 *
 * Answered: only once the Mac has said yes, the card's contents fade
 * (`--motion-exit`), then the next request comes up from just below in the
 * same card, whose top edge never moves. While that runs nothing in the card
 * can be pressed again. Focus goes to the section's heading, never to the
 * next Allow; a failure leaves the card as it was and says why in it. The
 * swap is a timer, not an animation's end, and under Reduce Motion (or with
 * no engine to animate) it is immediate.
 *
 * @module components/agents/ActivityNeeds
 */

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../primitives/Button';
import { useOptionalToast } from '../../contexts/ToastContext';
import { answerApproval, markResultReviewed } from '../../lib/agents';
import { asCommandError, formatCommandError } from '../../lib/errors';
import { formatAge } from '../../lib/formatAgo';
import { canAnimateExit } from '../../lib/motion';
import { MOTION_DURATION } from '../../../packages/companion-protocol/src/motion';
import { needsLabel, needsLayout, type PanelItem } from '../../lib/teamPanel';
import { showMore } from '../../../packages/companion-protocol/src/teamPanel';
import { ApprovalCard } from './AgentChatItems';
import { ActivityResult } from './ActivityResult';
import { RowThumb } from './ActivityResultParts';
import { MoreRow, Row, RowKey, SectionHead } from './ActivityRows';
import { useNewKeys } from './useAgentMotion';
import { WarningIcon } from '@/components/icons';

interface NeedsProps {
  items: PanelItem[];
  /** The team's panel names whose each is; an agent's own doesn't. */
  team: boolean;
  /** What the count counts, when it isn't plain (`needsNote`). */
  note?: string;
  now: number;
  /** Answered here: gone from the list at once, before the Mac's line catches up. */
  onGone: (key: string) => void;
  /** Opens the chat at a line: a result's card, a failed turn. */
  onOpen?: (item: PanelItem) => void;
}

export function ActivityNeeds({ items, team, note, now, onGone, onOpen }: NeedsProps) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const { showToast } = useOptionalToast();
  const toast = useCallback(
    (error: unknown) => showToast(formatCommandError(asCommandError(error)), 'error'),
    [showToast]
  );
  const isNew = useNewKeys(items.map((i) => i.key));
  const section = useRef<HTMLElement>(null);
  // The card being answered: nothing in it can be pressed again meanwhile.
  const busy = useRef<string | null>(null);
  // Answered and fading out; the list lets go of it when the fade is over.
  const [leaving, setLeaving] = useState<string | null>(null);
  // Why the open card's answer didn't go through, said in the card.
  const [failed, setFailed] = useState<{ key: string; why: string } | null>(null);
  // Said once to a screen reader after an answer.
  const [said, setSaid] = useState('');
  // After an answer made from in here, focus lands on the heading.
  const refocus = useRef(false);
  const swap = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (swap.current !== null) window.clearTimeout(swap.current);
    },
    []
  );
  const { open, position, rows, more } = needsLayout(items, openKey, all);
  const shownKey = open?.key ?? null;
  // The card the panel opened on never animates in; one that follows an answer does.
  const [firstKey] = useState(shownKey);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const heading = section.current?.querySelector<HTMLElement>('.activity-h');
    const panel = document.querySelector<HTMLElement>('.agent-activity');
    (heading ?? panel)?.focus({ preventScroll: true });
  }, [shownKey]);

  /** The Mac said yes: the card's contents leave, then the list lets go of it. */
  const settle = (key: string, next: string) => {
    const from = document.activeElement;
    refocus.current = !from || from === document.body || Boolean(section.current?.contains(from));
    setFailed(null);
    setSaid(next);
    const gone = () => {
      swap.current = null;
      busy.current = null;
      setLeaving(null);
      onGone(key);
    };
    if (!canAnimateExit()) return gone();
    setLeaving(key);
    swap.current = window.setTimeout(gone, MOTION_DURATION.exitQuick);
  };
  /** It didn't go through: the card stays as it was, with the reason in it. */
  const fail = (key: string, error: unknown) => {
    busy.current = null;
    setFailed({ key, why: formatCommandError(asCommandError(error)) });
  };
  if (items.length === 0 || !open) {
    return said ? (
      <p className="sr-only" role="status">
        {said}
      </p>
    ) : null;
  }
  const nextText = rows[0]
    ? `Answered. Next: ${rows[0].text}`
    : 'Answered. Nothing else needs you.';

  const looksGood = async (item: Extract<PanelItem, { kind: 'result' }>) => {
    if (busy.current) return;
    busy.current = item.key;
    try {
      await markResultReviewed(item.agent.id, item.card.id, item.card.version);
      settle(item.key, nextText);
    } catch (error) {
      fail(item.key, error);
    }
  };
  const age = (
    <span className="activity-card__age">
      <i className="activity-dot" data-tone="wait" aria-hidden />
      Waiting {formatAge(open.ts, now)}
    </span>
  );
  // Its place among what waits: said only when there is more than one.
  const at = items.length > 1 ? `${position} of ${items.length}` : '';
  // Results alone are "To review": Needs you is what the sidebar counts.
  const label = needsLabel(items);
  const place = at ? <span className="activity-card__at">{at}</span> : null;
  return (
    <section
      ref={section}
      aria-label={`${label}: ${items.length}`}
      className="activity-needs"
      data-settle="needs"
    >
      <p className="sr-only" role="status">
        {said}
      </p>
      <SectionHead label={label} count={items.length} right={note || undefined} />
      <div
        className="agent-card activity-card"
        data-kind={open.kind}
        data-who={team || undefined}
        data-open-card
        data-swapped={open.key !== firstKey || undefined}
        data-leaving={leaving === open.key || undefined}
        inert={leaving === open.key}
      >
        {team ? (
          <p className="activity-card__who" key={`who:${open.key}`}>
            <RowKey agent={open.agent} />
            <span className="activity-row__name">{open.agent.name}</span>
            {age}
          </p>
        ) : (
          <Fragment key={`age:${open.key}`}>{age}</Fragment>
        )}
        {failed?.key === open.key && (
          <p className="activity-card__error" role="alert">
            <WarningIcon size={14} />
            <span>{failed.why}</span>
          </p>
        )}
        {open.kind === 'card' && (
          <Fragment key={open.key}>
            <ApprovalCard
              message={open.message}
              agentName={open.agent.name}
              paused={open.agent.status.state === 'idle'}
              arrived={false}
              onAnswer={async (requestId, allow, always, note, choice) => {
                if (busy.current) return false;
                busy.current = open.key;
                try {
                  await answerApproval(
                    open.message.agentId,
                    requestId,
                    allow,
                    always,
                    note,
                    choice
                  );
                } catch (error) {
                  fail(open.key, error);
                  return false;
                }
                settle(open.key, nextText);
                return true;
              }}
            />
            {place}
          </Fragment>
        )}
        {open.kind === 'result' && (
          <ActivityResult
            key={open.key}
            agent={open.agent}
            message={open.message}
            card={open.card}
            place={at}
            onOpenChat={onOpen ? () => onOpen(open) : undefined}
            onLooksGood={() => void looksGood(open)}
            onAsked={() => settle(open.key, nextText)}
            onError={toast}
          />
        )}
        {(open.kind === 'failed' || open.kind === 'asks') && (
          <Fragment key={open.key}>
            <p className="activity-card__ask">{open.text}</p>
            <div className="activity-card__foot">
              {place}
              <span className="activity-card__actions">
                {onOpen && (
                  <Button tabIndex={0} variant="secondary" data-open onClick={() => onOpen(open)}>
                    Open chat
                    <kbd className="agent-approval__key" aria-hidden>
                      O
                    </kbd>
                  </Button>
                )}
              </span>
            </div>
          </Fragment>
        )}
      </div>
      {rows.map((item) => (
        <Row
          key={item.key}
          settle={item.key}
          arrived={isNew(item.key)}
          agent={team ? item.agent : undefined}
          tone="wait"
          bad={item.kind === 'failed'}
          text={item.text}
          thumb={
            item.kind === 'result' ? <RowThumb agent={item.agent} card={item.card} /> : undefined
          }
          time={formatAge(item.ts, now)}
          label={`${team ? `${item.agent.name}: ` : ''}${item.text}. Waiting ${formatAge(item.ts, now)}. Open it`}
          onClick={() => setOpenKey(item.key)}
        />
      ))}
      {more > 0 && <MoreRow label={showMore(more)} onClick={() => setAll(true)} />}
    </section>
  );
}
