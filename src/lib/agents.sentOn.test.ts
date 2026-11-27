/**
 * An answer on the Chief's question for another agent shows once, as the
 * Mac's "Sent to" line (`chief_decisions::sent_line`), never as the user's
 * bubble too.
 */
import { describe, expect, it } from 'vitest';
import { buildChatItems, type AgentMessage } from './agents';
import { sentLine } from '../../packages/companion-protocol/src/sentOn';

const at = (
  id: string,
  kind: AgentMessage['kind'],
  text: string,
  ts: number,
  more: Partial<AgentMessage> = {}
) => ({ id, agentId: 'chief', kind, text, ts, ...more }) as AgentMessage;

const shownIds = (messages: AgentMessage[]) =>
  buildChatItems(messages).flatMap((i) => (i.type === 'message' ? [i.message.id] : []));

describe('an answer the Chief sent on', () => {
  const card = at('card1', 'agent', 'Where should the staging site live?', 1, {
    blocks: {
      v: 1,
      items: [
        {
          kind: 'choices',
          summary: 's',
          question: 'Where should the staging site live?',
          options: [
            { label: 'Vercel', reply: 'Vercel' },
            { label: 'Netlify', reply: 'Netlify' },
          ],
        },
      ],
    },
  } as Partial<AgentMessage>);
  const owner = { id: 'native', name: 'Native App' };

  it('a tap shows only its Sent line, not the bubble as well', () => {
    const messages = [
      card,
      at('u1', 'user', 'Vercel', 2, { answers: 'card1' }),
      at('n1', 'note', 'Sent to Native App: “Vercel”', 3, { peer: owner }),
    ];
    expect(shownIds(messages)).toEqual(['card1', 'n1']);
  });

  it('typed words keep their bubble above the Sent line', () => {
    const typed = 'Lead with Globex';
    const messages = [
      card,
      at('u1', 'user', typed, 2, { answers: 'card1' }),
      at('n1', 'note', `Sent to Native App: “${typed}”`, 3, { peer: owner }),
    ];
    expect(shownIds(messages)).toEqual(['card1', 'u1', 'n1']);
  });

  it('keeps the bubble when nothing was sent on', () => {
    const messages = [
      card,
      at('u1', 'user', 'Vercel', 2, { answers: 'card1' }),
      at('a1', 'agent', 'OK', 3),
    ];
    expect(shownIds(messages)).toEqual(['card1', 'u1', 'a1']);
  });

  it('keeps a plain message that says the same words', () => {
    const messages = [
      card,
      at('u1', 'user', 'Vercel', 2),
      at('n1', 'note', 'Sent to Native App: “Vercel”', 3, { peer: owner }),
    ];
    expect(shownIds(messages)).toEqual(['card1', 'u1', 'n1']);
  });

  it('says the words as the Mac does, long ones cut at 200 characters', () => {
    expect(sentLine('Lead Gen', '  Keep it short. ')).toBe('Sent to Lead Gen: “Keep it short.”');
    const long = 'x'.repeat(250);
    expect(sentLine('A', long)).toBe(`Sent to A: “${'x'.repeat(200)}…”`);
  });
});
