/**
 * The Chief's chat folds agent traffic into one "N agents reported" row
 * (`ChatFolding.reports`); every other chat keeps a row per agent.
 */
import { describe, expect, it } from 'vitest';
import {
  buildChatItems,
  reportLines,
  reportsLabel,
  reportSummary,
  type AgentMessage,
} from './agents';

const MIN = 60_000;
let n = 0;
const line = (kind: string, text: string, at: number, over: Partial<AgentMessage> = {}) =>
  ({ id: `m${++n}`, agentId: 'chief', ts: at * MIN, kind, text, ...over }) as AgentMessage;
const LEAD = { id: 'leadgen', name: 'Lead Gen' };
const MAIL = { id: 'mail', name: 'Mail' };

const chat = () => [
  line('user', 'Get the intros ready.', 0),
  line('sent_to_agent', 'Draft the intros.', 1, { peer: LEAD }),
  line('from_agent', 'Drafted 10 intros.', 2, { peer: LEAD, summary: 'Drafted 10, 2 skipped' }),
  line('agent', 'On it.', 2),
  line('from_agent', 'Three replies came in overnight, none urgent.', 3, { peer: MAIL }),
  line('sent_to_agent', 'Thanks.', 3, { peer: MAIL, answer: true }),
];

describe('the Chief’s reports row', () => {
  it('folds every line between agents since your message into one row, where the first one was', () => {
    const items = buildChatItems(chat(), { reports: true });
    const kinds = items.map((i) => i.type);
    expect(kinds).toEqual(['day', 'message', 'reports', 'message']);
    const row = items[2];
    expect(row.type === 'reports' && row.messages).toHaveLength(4);
  });

  it('your next message starts a new row', () => {
    const items = buildChatItems(
      [
        ...chat(),
        line('user', 'And the calendar?', 4),
        line('from_agent', 'Free at 3.', 5, { peer: MAIL }),
      ],
      { reports: true }
    );
    expect(items.filter((i) => i.type === 'reports')).toHaveLength(2);
  });

  it('a long gap starts a new row too', () => {
    const items = buildChatItems(
      [...chat(), line('from_agent', 'Free at 3.', 300, { peer: MAIL })],
      { reports: true }
    );
    expect(items.filter((i) => i.type === 'reports')).toHaveLength(2);
  });

  it('elsewhere, a row per agent as before', () => {
    const items = buildChatItems(chat());
    expect(items.some((i) => i.type === 'reports')).toBe(false);
    expect(items.filter((i) => i.type === 'peer-group').length).toBeGreaterThan(1);
  });

  it('lists each agent once, in order, with what it reported', () => {
    const lines = reportLines(chat().slice(1));
    expect(lines.map((l) => [l.peer.name, l.summary])).toEqual([
      ['Lead Gen', 'Drafted 10, 2 skipped'],
      ['Mail', 'Three replies came in overnight, none…'],
    ]);
    expect(reportsLabel(lines)).toBe('2 agents reported');
  });

  it('says who reported, or who was only messaged', () => {
    const asked = reportLines([line('sent_to_agent', 'Draft the intros.', 1, { peer: LEAD })]);
    expect(asked[0].summary).toBe('Asked: Draft the intros');
    expect(reportsLabel(asked)).toBe('Messaged Lead Gen');
    const one = reportLines([line('from_agent', 'Done.', 1, { peer: LEAD })]);
    expect(reportsLabel(one)).toBe('Lead Gen reported');
  });
});

describe('reportSummary', () => {
  it('takes the Mac’s summary first', () => {
    expect(reportSummary({ text: 'Long text.', summary: 'Build passed' })).toBe('Build passed');
  });
  it('else the first sentence, markdown dropped, without its full stop', () => {
    expect(reportSummary({ text: '**Found 30 agencies.** The list is in the sheet.' })).toBe(
      'Found 30 agencies'
    );
    expect(reportSummary({ text: '- [Specs](https://x.y) ready\nmore' })).toBe('Specs ready');
  });
  it('cuts a long one at a word near 40 characters', () => {
    const out = reportSummary({
      text: 'Three replies came in overnight from the agencies we wrote to last week.',
    });
    expect(out).toBe('Three replies came in overnight from…');
    expect(out.length).toBeLessThanOrEqual(41);
  });
});
