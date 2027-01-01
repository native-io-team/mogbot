/**
 * How long one OK for a whole plan lasts is said in one way everywhere: the
 * card, the chat, what the agent is told, and the docs. It was said four ways
 * ("an hour", "60 minutes", "an hour after the last of them"), none of them
 * with the 8-hour end.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PLAN_LASTS } from './approvalTitle';
import { planLead } from '../components/agents/AgentPlanList';

const read = (path: string) => readFileSync(path, 'utf8').replace(/\s+/g, ' ');

const SAID_IN = [
  'src-tauri/src/agents/plan_grant.rs',
  'packages/companion-protocol/src/approvalTitle.ts',
  'docs/agents.md',
  'docs/guide/chat.md',
  'docs/guide/independence.md',
  'CLAUDE.md',
];
const OLD_WAYS = [
  /covers an hour/,
  /for the next 60 minutes/,
  /for an hour after the last of them/,
  /for an hour from the OK or its last use/,
  /without asking( again)? for an hour(?! after the last step, 8 hours at most)/,
  /covers exactly those steps for an hour(?! after)/,
];

describe('how long a plan lasts', () => {
  it('is said with both ends', () => {
    expect(PLAN_LASTS).toBe('for an hour after the last step, 8 hours at most');
    expect(planLead(3)).toBe(`3 steps · one OK covers them ${PLAN_LASTS}`);
    expect(planLead(1)).toBe(`1 step · one OK covers it ${PLAN_LASTS}`);
  });

  it.each(SAID_IN)('in %s', (path) => {
    const text = read(path);
    expect(text).toContain('for an hour after the last step, 8 hours at most');
    for (const old of OLD_WAYS) expect(text).not.toMatch(old);
  });

  it.each(['src/components/agents/AgentChatItems.tsx', 'src/components/agents/AgentPlanList.tsx'])(
    'by its one name in %s',
    (path) => {
      const text = read(path);
      expect(text).toContain('PLAN_LASTS');
      for (const old of OLD_WAYS) expect(text).not.toMatch(old);
    }
  );
});
