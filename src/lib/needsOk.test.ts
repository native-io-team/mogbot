import { describe, expect, it } from 'vitest';
import type { AgentMessage } from './agents';
import { cardsWaitingOnYou } from './needsOk';

const card = (id: string, extra: Record<string, unknown> = {}): AgentMessage =>
  ({
    id,
    agentId: 'a',
    kind: 'approval',
    text: '',
    ts: 1,
    approval: { requestId: id, title: 'Allow?', status: 'pending', ...extra },
  }) as unknown as AgentMessage;

describe('cardsWaitingOnYou', () => {
  it('leaves out a "Save as a skill?" offer, as the app count does', () => {
    const offer = card('s', { skill: { name: 'x' } });
    expect(cardsWaitingOnYou([offer], 1)).toEqual([]);
  });

  it('is empty when the app counts nothing waiting, whatever the history shows', () => {
    expect(cardsWaitingOnYou([card('old')], 0)).toEqual([]);
  });

  it('keeps real pending cards when the app counts them', () => {
    const real = card('r');
    const done = card('d', { status: 'allowed' });
    expect(cardsWaitingOnYou([real, done], 1)).toEqual([real]);
  });
});
