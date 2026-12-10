import { describe, expect, it } from 'vitest';
import type { AgentMessage } from './agents';
import { doneCheckReplies, doneCheckWord } from './doneCheck';

let n = 0;
function msg(
  kind: AgentMessage['kind'],
  text: string,
  extra: Partial<AgentMessage> = {}
): AgentMessage {
  n += 1;
  return { id: `m${n}`, agentId: 'a1', ts: n, kind, text, ...extra } as AgentMessage;
}

describe('doneCheckReplies', () => {
  it('puts an ask’s line under the last plain reply before the next ask', () => {
    const ask = msg('user', 'send the pictures', {
      doneCheck: { text: 'The three pictures, sent here', state: 'claimed' },
    });
    const first = msg('agent', 'On it.');
    const note = msg('note', 'npm test · allowed');
    const last = msg('agent', 'Here they are.');
    const card = msg('agent', 'Result', { result: {} as AgentMessage['result'] });
    const next = msg('user', 'thanks');
    const after = msg('agent', 'Anytime.');
    const map = doneCheckReplies([ask, first, note, last, card, next, after]);
    expect(map.get(last.id)?.text).toBe('The three pictures, sent here');
    expect(map.has(first.id)).toBe(false);
    expect(map.has(card.id)).toBe(false);
    // "thanks" carried no done-check: its reply shows none.
    expect(map.has(after.id)).toBe(false);
    expect(map.size).toBe(1);
  });

  it('shows nothing while no reply has come', () => {
    const ask = msg('user', 'where?', { doneCheck: { text: 'The link', state: 'running' } });
    expect(doneCheckReplies([ask]).size).toBe(0);
  });

  it('says Claimed once finished, nothing while running, never Verified', () => {
    expect(doneCheckWord({ text: 'x', state: 'claimed' })).toBe('Claimed');
    expect(doneCheckWord({ text: 'x', state: 'running' })).toBeNull();
  });
});
