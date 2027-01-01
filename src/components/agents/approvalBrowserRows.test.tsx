import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { ApprovalCard } from './AgentChatItems';
import type { AgentMessage, Approval } from '../../lib/agents';

/**
 * A browser step's card (the owner's, 18 Dec 2026): under “Click “F Pay 75
 * RSD” on localhost” it listed “Ref ref_2” and “Tab 686937655”. It shows
 * what is clicked, on which page, and why; the call's ids stay on the
 * approval (`input`) for the Mac, never on the card.
 */
const approval: Approval = {
  requestId: 'pay',
  title: 'Click “F Pay 75 RSD” on localhost',
  summary: 'This would spend your money, in your signed-in Chrome.',
  detail: 'Control: button "F Pay 75 RSD"\nPage: localhost/checkout',
  tool: 'mcp__user_chrome__click',
  input: { ref: 'ref_2', tab: 686937655 },
  status: 'pending',
};
const message: AgentMessage = {
  id: 'm1',
  agentId: 'acme',
  ts: Date.now(),
  kind: 'approval',
  text: '',
  approval,
};

describe('a browser step’s approval card', () => {
  it('shows the control, the page and the reason, and no ref or tab id', () => {
    const { container } = render(
      <ApprovalCard message={message} agentName="Acme" paused onAnswer={vi.fn()} />
    );
    const rows = [...container.querySelectorAll('.agent-approval__field')].map((row) => [
      row.querySelector('dt')?.textContent,
      row.querySelector('dd')?.textContent,
    ]);
    expect(rows).toEqual([
      ['Control', 'button "F Pay 75 RSD"'],
      ['Page', 'localhost/checkout'],
    ]);
    const text = container.textContent ?? '';
    expect(text).toContain('This would spend your money, in your signed-in Chrome.');
    expect(text).not.toMatch(/ref_2|686937655|\bRef\b|\bTab\b/);
    // Still a card to answer: nothing about when it asks changed.
    expect(container.querySelector('[data-allow]')).not.toBeNull();
  });
});
