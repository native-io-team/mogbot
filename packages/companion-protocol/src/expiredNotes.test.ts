import { describe, expect, it } from 'vitest';
import { expiredHead, expiredItems, expiredText, foldExpiredNotes } from './expiredNotes';

const one = (what: string, id = what, conversation?: string) => ({
  id,
  kind: 'note',
  text: `Expired unanswered: ${what}. Ask again if you still want it.`,
  conversation,
});

describe('expired requests', () => {
  it('reads both forms the Mac writes, and nothing else', () => {
    expect(
      expiredItems('Expired unanswered: Push to main. Ask again if you still want it.')
    ).toEqual(['Push to main']);
    expect(
      expiredItems(
        '2 requests expired unanswered. Ask again if you still want any.\n- Push\n- Send'
      )
    ).toEqual(['Push', 'Send']);
    expect(expiredItems('Started fresh · memory kept')).toBeNull();
    expect(expiredHead(1)).toBe('1 request expired unanswered');
    expect(expiredHead(64)).toBe('64 requests expired unanswered');
  });

  it('folds a run of old one-per-card lines into one note, per conversation', () => {
    const reply = { id: 'r', kind: 'agent', text: 'Done.' };
    const lines = [reply, one('A'), one('B'), one('C'), one('D', 'd', 'second'), reply];
    const out = foldExpiredNotes(lines);
    expect(out.map((m) => m.id)).toEqual(['r', 'A', 'd', 'r']);
    expect(out[1].text).toBe(expiredText(['A', 'B', 'C']));
    expect(expiredItems(out[1].text)).toEqual(['A', 'B', 'C']);
    expect(out[2].text).toBe(one('D').text);
  });

  it('merges a new single note into the fold before it, and leaves a lone line alone', () => {
    const many = { id: 'm', kind: 'note', text: expiredText(['A', 'B']) };
    expect(expiredItems(foldExpiredNotes([many, one('C')])[0].text)).toEqual(['A', 'B', 'C']);
    const alone = [one('A')];
    expect(foldExpiredNotes(alone)).toBe(alone);
  });
});
