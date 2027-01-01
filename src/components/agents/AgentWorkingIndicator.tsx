/**
 * The live row at the end of the chat while an agent works, the top of the
 * composer's stack (8px above it, a clear gap under the last line). One row:
 * the agent's key (`AgentKey`) at rest, what it's doing now in body text with a soft shimmer, then
 * muted how many steps so far and how long the turn has run, and "View":
 *
 *   [key] Running the Cypress tests  5 steps · 6:02      View ›   Stop this step
 *         Test runs usually take a few minutes
 *         [its browser, live]
 *
 * The whole row is one button: it opens the activity panel beside the chat
 * (`AgentActivity`) on this turn, where the steps and what it said on the way
 * are. Nothing opens inside the chat. A hint, what a check found and the live
 * browser card hang under the row on the text's left edge; "Stop this step"
 * and "Check on it" sit outside the button at the row's right end. When the
 * turn ends the row gives way to "› Worked 6 min · 5 steps" under the reply,
 * which opens the same panel.
 *
 * The words are steadied (`useSteadyLine`), so they don't flicker step to
 * step; the time sits in tabular figures, so ticking moves nothing.
 *
 * @module components/agents/AgentWorkingIndicator
 */

import { useState, type ReactNode } from 'react';
import { ChevronRightIcon } from '@/components/icons';
import { TypingDots } from '../primitives/TypingDots';
import { useSteadyLine } from '../../hooks/useSteadyLine';
import type { Agent, TurnWork } from '../../lib/agents';
import { indicatorWords } from '../../../packages/companion-protocol/src/workIndicator';
import { Button } from '../primitives/Button';
import { AgentKey } from './AgentKey';
import { useLiveStep } from './AgentLiveStep';
import { helperWork, useHelper } from './AgentWork';
import { showsTurn, useActivity } from './AgentActivity';
import { plainActivity } from '../../lib/agents';

interface WorkingIndicatorProps {
  activity: string | null;
  /** The turn's steps so far (`status.work`), and whose they are. */
  work?: TurnWork;
  agent?: Agent;
  /** It appeared after the chat opened: open its height rather than pop in. */
  entering?: boolean;
  /** The turn ended: collapse, then `onExited` unmounts it. */
  leaving?: boolean;
  onExited?: () => void;
  /** Where the turn answers, when it isn't this chat (a room). */
  place?: ReactNode;
  /**
   * Nothing to say yet stays wordless (the import bar above the composer
   * says what's happening). Otherwise a turn with no step yet says
   * "Thinking", as its sidebar row does.
   */
  bare?: boolean;
  /**
   * What waits on the user ("12 emails"): the row says "Needs your OK on …"
   * with a real Review, instead of a status.
   */
  needsOk?: { line: string; onReview: () => void };
  /** Its reply is streaming in: dots in a pill, no phrase. */
  typing?: boolean;
}

/**
 * What the line says before the engine has reported anything: the turn has
 * started (the engine is loading, or reading the message). Measured on the
 * fake engine and Claude Code, that is the first one to five seconds after
 * Send, and a pressed key with no words read as nothing happening. The
 * sidebar row has always said this word here (`workingRowLine`).
 */
export const NO_STEP_YET = 'Thinking';

export function WorkingIndicator({
  activity,
  work,
  agent,
  entering,
  leaving,
  onExited,
  place,
  bare,
  needsOk,
  typing,
}: WorkingIndicatorProps) {
  // Each step holds a moment and a blink of "Thinking" between two never
  // shows (the sidebar's rule), so the line doesn't flicker step to step.
  const steady = useSteadyLine(activity ?? '') || null;
  // Keep the last thing it said while it collapses, rather than blanking it.
  const [shown, setShown] = useState(steady);
  if (!leaving && steady !== shown) setShown(steady);
  // Only a change of activity crossfades; the first one is just there.
  const [first] = useState(shown);
  const step = useLiveStep({ agent, work, activity, leaving });
  // The row opens the panel on this turn (and closes it again).
  const panel = useActivity();
  const turn =
    panel && work && agent && !leaving ? { agentId: agent.id, startedAt: work.startedAt } : null;
  const viewing = Boolean(turn && showsTurn(panel?.target ?? null, turn.agentId, turn.startedAt));
  const [frozen, setFrozen] = useState<string | null>(null);
  // Once it has opened it stops clipping (the open clips its height).
  const [opened, setOpened] = useState(false);
  if (!entering && opened) setOpened(false);

  // One phrase from what was observed (`indicatorWords`): the step's own words,
  // "Working on it" before any, "Still working" when quiet, "3 of 8" only when
  // the step reports it, the timer from 8s. The Mac's own "No progress" line
  // (`step.text`) still wins when it says so.
  // Waiting on a teammate it asked (`message_agent`): what that teammate is
  // doing now, from its own turn: "Native Builder: Running the tests".
  const helper = useHelper(work?.current?.agentId);
  const helped = helperWork(helper);
  const own = indicatorWords(shown, work, step.now);
  const said = helped
    ? indicatorWords(plainActivity(helper?.status.activity), helped, step.now)
    : own;
  const counted = helped ?? work;
  const phrase = helped && helper ? `${helper.name}: ${said.phrase}` : said.phrase;
  const words = needsOk
    ? needsOk.line
    : ((helped && !step.quiet ? null : step.text) ??
      (bare || leaving ? null : shown && !work ? shown : (phrase ?? NO_STEP_YET)));
  const steps =
    counted && counted.stepCount > 0
      ? `${counted.stepCount} ${counted.stepCount === 1 ? 'step' : 'steps'}`
      : null;
  const meta =
    needsOk || step.quiet ? '' : [said.progress, steps, said.elapsed].filter(Boolean).join(' · ');
  // While it collapses the time holds where it was.
  if (!leaving && frozen !== meta) setFrozen(meta);
  const tail = leaving ? frozen : meta;
  const shimmering = !step.quiet && !said.quiet && !needsOk && !leaving;

  const text = (
    <span className="agent-working__text">
      {words && (
        <span
          key={words}
          className="agent-working__activity"
          data-live={shimmering || undefined}
          data-changed={words !== first || undefined}
        >
          {words}
          {/* The light passing over the words: a brighter copy of them seen
              through a moving band, all transforms, so the compositor runs it
              (agents-work.css, "The shimmer"). The copy is CSS content, so the
              words are in the DOM once. */}
          {shimmering && (
            <span className="agent-working__glint" aria-hidden="true">
              <span className="agent-working__glint-band" data-text={words} />
            </span>
          )}
        </span>
      )}
      {/* The time ticks every second: read when asked, never announced. */}
      {tail && (
        <span className="agent-working__meta" aria-live="off">
          {tail}
        </span>
      )}
    </span>
  );
  const lead = (
    <span className="agent-working__lead" aria-hidden>
      {agent ? (
        <AgentKey
          id={agent.id}
          name={agent.name}
          color={agent.color}
          // At rest: the words' shimmer says it is working, the key says who.
          state="idle"
          size="sm"
        />
      ) : (
        <TypingDots />
      )}
    </span>
  );
  const under = step.under || step.browser;
  return (
    <div
      className="agent-chat__row agent-chat__row--agent agent-chat__row--working"
      data-work={work ? true : undefined}
      data-open={viewing || undefined}
      data-entering={(entering && !opened) || undefined}
      data-leaving={leaving || undefined}
      onAnimationEnd={(e) => {
        if (e.target !== e.currentTarget) return;
        if (leaving) onExited?.();
        else if (entering) setOpened(true);
      }}
      aria-live="polite"
    >
      <div
        className="agent-working__line"
        data-quiet={step.quiet || said.quiet || undefined}
        data-needs-ok={needsOk ? true : undefined}
      >
        {!(turn && !needsOk && !typing) && lead}
        {place && <span className="agent-working__place">{place}</span>}
        {typing ? (
          // The reply is being written: the three dots in a pill, and nothing else.
          <span className="agent-working__pill" role="status">
            <TypingDots label={`${agent?.name ?? 'It'} is writing`} />
          </span>
        ) : turn && !needsOk ? (
          // A plain button, not a text link: the row is the control.
          <button
            type="button"
            className="agent-working__toggle"
            aria-expanded={viewing}
            // The clock ticks every second; assistive tech reads it when asked.
            aria-label={[words, tail].filter(Boolean).join(' · ')}
            title={viewing ? 'Hide what it’s doing' : 'Show what it’s doing'}
            onClick={() => panel?.toggle(turn)}
          >
            {lead}
            {text}
            <span className="agent-working__view" aria-hidden="true">
              {viewing ? 'Hide' : 'View'}
              <ChevronRightIcon size={12} />
            </span>
          </button>
        ) : (
          text
        )}
        {needsOk && !typing && (
          <Button
            tabIndex={0}
            variant="secondary"
            size="compact"
            className="agent-working__review"
            onClick={needsOk.onReview}
          >
            Review
          </Button>
        )}
        {step.actions && <span className="agent-working__actions">{step.actions}</span>}
      </div>
      {under && (
        <div className="agent-working__under">
          {step.under}
          {step.browser}
        </div>
      )}
    </div>
  );
}
