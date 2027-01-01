import { describe, expect, it } from 'vitest';
import { isEmptyAgentLine, wordsSayNothing } from './emptyLine';

describe('empty agent lines', () => {
  it('hides a blank or marker-only bubble, never one with words', () => {
    // 2026-12-11 10:29, the Chief's chat: "[nothing new]" twice, after
    // "yooo good morning where we at on all fronts".
    expect(isEmptyAgentLine({ kind: 'agent', text: '[nothing new]' })).toBe(true);
    expect(isEmptyAgentLine({ kind: 'agent', text: ' `[Nothing new]`. ' })).toBe(true);
    expect(isEmptyAgentLine({ kind: 'agent', text: '   ' })).toBe(true);
    expect(isEmptyAgentLine({ kind: 'agent', text: 'Nothing new on Memberstack since 9.' })).toBe(
      false
    );
    expect(isEmptyAgentLine({ kind: 'note', text: '' })).toBe(false);
    expect(isEmptyAgentLine({ kind: 'user', text: '' })).toBe(false);
  });

  it('keeps a line that carries something to draw', () => {
    // The admin's copy of another agent's card: blank words, a card to answer.
    expect(isEmptyAgentLine({ kind: 'agent', text: '', decide: [{}] })).toBe(false);
    expect(isEmptyAgentLine({ kind: 'agent', text: '', attachments: [{}] })).toBe(false);
    expect(isEmptyAgentLine({ kind: 'agent', text: '', result: {} })).toBe(false);
    expect(isEmptyAgentLine({ kind: 'agent', text: '', blocks: {} })).toBe(false);
    expect(isEmptyAgentLine({ kind: 'agent', text: '', work: {} })).toBe(false);
    expect(isEmptyAgentLine({ kind: 'agent', text: '', attachments: [], decide: [] })).toBe(true);
  });

  it('reads the words alone', () => {
    expect(wordsSayNothing('')).toBe(true);
    expect(wordsSayNothing('nothing new')).toBe(true);
    expect(wordsSayNothing('2 things only you can decide:')).toBe(false);
  });
});
