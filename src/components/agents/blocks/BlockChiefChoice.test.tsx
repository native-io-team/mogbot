import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { AgentBlocks } from './AgentBlocks';
import { BlockReplyContext, type BlockReply } from './blockReply';
import { exampleLine, pickFirst } from './BlockChiefChoice';
import type { Agent } from '../../../lib/agents';
import type { Block, ChoiceOption } from '../../../../packages/companion-protocol/src/blocks';

const chief = { id: 'chief', name: 'Chief of Staff', isMain: true } as Agent;
const other = { id: 'acme', name: 'Acme Site', isMain: false } as Agent;

const question = (over: Partial<Extract<Block, { kind: 'choices' }>> = {}): Block => ({
  kind: 'choices',
  summary: '',
  question: 'When should the 10 intros go out?',
  decision: 'd1',
  // The pick arrives second: it is drawn first.
  options: [
    { label: 'Hold until Monday', reply: 'Hold until Monday.', example: 'Sent Monday at 9:00 am.' },
    {
      label: '9:00 am their time',
      reply: 'Send at 9:00 am their time.',
      example: 'Globex gets it Tuesday at 9:00 am.',
      recommended: true,
    },
    { label: 'Tomorrow at 3 pm', reply: 'Tomorrow at 3 pm.', description: 'Your afternoon.' },
  ],
  ...over,
});

function draw(block: Block, agent = chief, reply: Partial<BlockReply> = {}) {
  const value: BlockReply = { send: vi.fn(), stage: vi.fn(), answerOf: () => null, ...reply };
  render(
    <BlockReplyContext.Provider value={value}>
      <AgentBlocks messageId="card1" agent={agent} set={{ v: 1, items: [block] }} />
    </BlockReplyContext.Provider>
  );
  return value;
}

afterEach(() => {
  cleanup();
  clearMocks();
});

describe('the Chief’s choice card', () => {
  it('has the eyebrow, the hint, the pick first and selected, an example under each, Other last', () => {
    draw(question());
    expect(screen.getByText('Chief needs a choice')).toBeTruthy();
    expect(screen.getByText('Pick one. Chief’s pick is first.')).toBeTruthy();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(4);
    expect(radios[0]).toHaveProperty('checked', true);
    expect(radios[0].closest('label')?.textContent).toContain('9:00 am their time');
    expect(radios[0].closest('label')?.textContent).toContain('Chief’s pick');
    expect(screen.getByText('Example: Globex gets it Tuesday at 9:00 am.')).toBeTruthy();
    // No example: the description stands as written.
    expect(screen.getByText('Your afternoon.')).toBeTruthy();
    expect(radios[3].getAttribute('aria-label')).toBe('Other');
  });

  it('Choose sends the selected option as your words, on this card', () => {
    const reply = draw(question());
    fireEvent.click(screen.getByRole('radio', { name: /Tomorrow at 3 pm/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose' }));
    expect(reply.send).toHaveBeenCalledWith('Tomorrow at 3 pm.', 'chief', 'card1');
    expect(screen.getByText('Tomorrow at 3 pm')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Choose' })).toBeNull();
  });

  it('typing in Other selects it, and Choose (or Enter) sends the words', () => {
    const reply = draw(question());
    const field = screen.getByRole('textbox', { name: 'Other: your own answer' });
    fireEvent.change(field, { target: { value: 'Tuesday at 9:30, Globex first' } });
    expect(screen.getByRole('radio', { name: 'Other' })).toHaveProperty('checked', true);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(reply.send).toHaveBeenCalledWith('Tuesday at 9:30, Globex first', 'chief', 'card1');
  });

  it('an empty Other can’t be chosen', () => {
    draw(question());
    fireEvent.click(screen.getByRole('radio', { name: 'Other' }));
    expect(screen.getByRole('button', { name: 'Choose' })).toHaveProperty('disabled', true);
  });

  it('Not now parks a queued decision and sends nothing', async () => {
    const calls: string[] = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      return true;
    });
    const reply = draw(question());
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.getByText('Parked')).toBeTruthy());
    expect(calls).toEqual(['agents_decision_later']);
    expect(reply.send).not.toHaveBeenCalled();
  });

  it('with no pick nothing is preselected; not queued, there is no Not now', () => {
    draw(
      question({
        decision: undefined,
        options: [
          { label: 'A', reply: 'A' },
          { label: 'B', reply: 'B' },
        ],
      })
    );
    expect(screen.getByText('Pick one.')).toBeTruthy();
    expect(screen.getAllByRole('radio').map((r) => (r as HTMLInputElement).checked)).not.toContain(
      true
    );
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
  });

  it('names the agent it is for', () => {
    draw(question({ owner: 'leadgen', ownerName: 'Lead Gen' }));
    expect(screen.getByText('Chief needs a choice · for Lead Gen')).toBeTruthy();
  });

  it('answered, keeps its eyebrow and question and ticks the pick', () => {
    draw(question(), chief, { answerOf: () => 'Send at 9:00 am their time.' });
    expect(screen.getByText('When should the 10 intros go out?')).toBeTruthy();
    expect(screen.getByText('9:00 am their time')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('only in the Chief’s chat: another agent’s question is the list card', () => {
    draw(question(), other);
    expect(screen.queryByText('Chief needs a choice')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('several questions stay the paged card, even in the Chief’s chat', () => {
    draw(
      question({
        options: [],
        questions: [
          { question: 'Host?', options: [{ label: 'Vercel', reply: 'Vercel' }] },
          { question: 'Domain?', options: [{ label: 'acme.com', reply: 'acme.com' }] },
        ],
      })
    );
    expect(screen.queryByText('Chief needs a choice')).toBeNull();
  });
});

describe('pickFirst and exampleLine', () => {
  const o = (label: string, recommended = false): ChoiceOption => ({
    label,
    reply: label,
    recommended,
  });
  it('moves the pick to the front and keeps the rest in order', () => {
    expect(pickFirst([o('a'), o('b'), o('c', true)]).map((x) => x.label)).toEqual(['c', 'a', 'b']);
    expect(pickFirst([o('a'), o('b')]).map((x) => x.label)).toEqual(['a', 'b']);
  });
  it('prefixes an example, else gives the description as written', () => {
    expect(exampleLine({ label: 'x', reply: 'x', example: 'Sent Monday.' })).toBe(
      'Example: Sent Monday.'
    );
    expect(exampleLine({ label: 'x', reply: 'x', description: 'Monday.' })).toBe('Monday.');
    expect(exampleLine({ label: 'x', reply: 'x' })).toBeNull();
  });
});
