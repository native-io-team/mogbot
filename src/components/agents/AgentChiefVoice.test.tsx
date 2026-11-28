/**
 * The Chief's chat as one voice: agent traffic as one "N agents reported"
 * row, and finished work as a short FINISHED card whose Open draws it whole.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { clearMocks } from '@tauri-apps/api/mocks';
import { ReportsRow } from './AgentReportsRow';
import { ResultCardView } from './AgentResult';
import type { Agent, AgentMessage, ResultCard } from '../../lib/agents';

afterEach(() => {
  cleanup();
  clearMocks();
});

let n = 0;
const line = (kind: string, text: string, over: Partial<AgentMessage> = {}) =>
  ({ id: `m${++n}`, agentId: 'chief', ts: n, kind, text, ...over }) as AgentMessage;

describe('the reports row', () => {
  const lines = [
    line('from_agent', 'Drafted 10 intros.', {
      peer: { id: 'leadgen', name: 'Lead Gen' },
      summary: 'Drafted 10 intros, 2 skipped',
    }),
    line('from_agent', 'Build 43 passed.', { peer: { id: 'builder', name: 'Builder' } }),
  ];

  it('is one closed row: a key per agent, the count, a chevron', () => {
    const { container } = render(<ReportsRow messages={lines} onOpenPeer={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: /2 agents reported/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelectorAll('.agent-reports__keys .agent-key')).toHaveLength(2);
    expect(screen.queryByText('Drafted 10 intros, 2 skipped')).toBeNull();
  });

  it('opens to one line per agent, its name and what it reported', () => {
    render(<ReportsRow messages={lines} onOpenPeer={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /2 agents reported/ }));
    const list = screen.getByRole('list', { name: '2 agents reported' });
    expect(list.querySelectorAll('li')).toHaveLength(2);
    expect(screen.getByText('Drafted 10 intros, 2 skipped')).toBeTruthy();
    expect(screen.getByText('Build 43 passed')).toBeTruthy();
  });
});

describe('finished work in the Chief’s chat', () => {
  const chief = {
    id: 'chief',
    name: 'Chief of Staff',
    isMain: true,
    home: '/h/chief',
    status: { state: 'idle', activity: null, since: null },
  } as Agent;
  const card: ResultCard = {
    id: 'res-1',
    version: 1,
    title: 'Lead Gen intros are ready',
    summary: '10 drafted, 2 skipped.',
    checked: ['Every intro names the agency'],
  };
  const message = line('agent', card.summary, { result: card });

  it('is a short card, FINISHED, its title, one line and Open; Open draws it whole', () => {
    render(<ResultCardView message={message} card={card} agent={chief} newest />);
    expect(screen.getByText('Finished')).toBeTruthy();
    expect(screen.getByText('Lead Gen intros are ready')).toBeTruthy();
    expect(screen.getByText('10 drafted, 2 skipped.')).toBeTruthy();
    expect(screen.queryByText('Every intro names the agency')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    const opened = screen.getByRole('article', { name: 'Result: Lead Gen intros are ready' });
    // Opened, the same flat look: the status a word over the title, no pill, no kind tile.
    expect(opened.hasAttribute('data-flat')).toBe(true);
    expect(opened.querySelector('.agent-finished__eyebrow')?.textContent).toBe('Finished');
    expect(opened.querySelector('.agent-result__status, .agent-result__kind')).toBeNull();
  });

  it('partway work, and other agents’ results, are the full card as before', () => {
    render(
      <ResultCardView message={message} card={{ ...card, checkpoint: true }} agent={chief} newest />
    );
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    cleanup();
    render(
      <ResultCardView message={message} card={card} agent={{ ...chief, isMain: false }} newest />
    );
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    // Another agent's chat keeps its card with the status pill.
    const theirs = screen.getByRole('article', { name: 'Result: Lead Gen intros are ready' });
    expect(theirs.hasAttribute('data-flat')).toBe(false);
    expect(theirs.querySelector('.agent-result__status')).toBeTruthy();
  });
});
