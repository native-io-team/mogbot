/**
 * The body of a "Do these under your name?" card (`ask_plan`,
 * `agents/plan_grant.rs`): every action the agent will take as the user,
 * numbered, each with where it happens, and why. The card around it is the
 * ordinary approval card: one Allow covers each listed action (for `PLAN_LASTS`,
 * and for any agent it hands the work to); Deny covers none of them.
 *
 * @module components/agents/AgentPlanList
 */

import type { PlanCard } from '../../../packages/companion-protocol/src/model';
import { PLAN_LASTS } from '../../lib/approvalTitle';

/**
 * The heading a plan card leads with: the agent's own why ("The footer fix,
 * live on northwind.studio"), so the destination is read before its steps
 * (panel critique 4). Null with no why: the card keeps the Mac's title.
 */
export function planHeading(plan: Pick<PlanCard, 'why'> | null | undefined): string | null {
  const why = typeof plan?.why === 'string' ? plan.why.trim().replace(/\.$/, '') : '';
  return why || null;
}

/** "3 steps · one OK covers them for an hour after the last step, 8 hours at most": under a plan's heading. */
export function planLead(count: number): string {
  return `${count} ${count === 1 ? 'step' : 'steps'} · one OK covers ${count === 1 ? 'it' : 'them'} ${PLAN_LASTS}`;
}

export function AgentPlanList({ plan, led = false }: { plan: PlanCard; led?: boolean }) {
  return (
    <div className="agent-plan">
      {led && plan.actions.length > 0 && (
        <p className="agent-plan__lead">{planLead(plan.actions.length)}</p>
      )}
      {plan.actions.length === 0 && (
        <p className="agent-plan__why">
          No steps came through on this card, so there’s nothing to allow.
        </p>
      )}
      <ol className="agent-plan__actions">
        {plan.actions.map((a, i) => (
          <li key={`${i}-${a.summary}`} className="agent-plan__action">
            <span className="agent-plan__number" aria-hidden="true">{`${i + 1}.`}</span>
            <span className="agent-plan__summary">{a.summary}</span>
            <span className="agent-plan__target">{a.target}</span>
            {a.text && <span className="agent-plan__text">“{a.text}”</span>}
          </li>
        ))}
      </ol>
      {/* Led by its why, the card says it once, as its heading. */}
      {plan.why && !led && <p className="agent-plan__why">Why: {plan.why}</p>}
    </div>
  );
}
