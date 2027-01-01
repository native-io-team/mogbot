import { describe, expect, it } from 'vitest';
import { turnChatter, type ChatterLine } from './chatter';
import type { TurnWork, WorkStep } from './model';

const step = (at: number): WorkStep => ({ at, kind: 'read', label: `Read ${at}` });
const say = (id: string, ts: number, text = `line ${id}`, more: Partial<ChatterLine> = {}) => ({
  id,
  kind: 'agent',
  ts,
  text,
  ...more,
});
const you = (id: string, ts: number) => ({ id, kind: 'user', ts, text: 'go' });
const done = (steps: number[], extra: Partial<TurnWork> = {}): TurnWork => ({
  startedAt: 100,
  endedAt: 1000,
  stepCount: steps.length,
  steps: steps.map(step),
  fileCount: 0,
  ...extra,
});

describe('turnChatter', () => {
  it('keeps the words after the last step, and moves what was said on the way', () => {
    const lines: ChatterLine[] = [
      you('u', 100),
      say('a', 110, 'Let me check the footer.'),
      say('b', 300, 'Now I’ll run the tests.'),
      say('c', 800, 'Fixed the footer.'),
      say('d', 810, 'Tests pass.', { work: done([200, 400, 700]) }),
    ];
    const r = turnChatter(lines);
    expect([...r.hidden]).toEqual(['a', 'b']);
    expect(r.byAnchor.get('d')?.map((l) => l.id)).toEqual(['a', 'b']);
  });

  it('leaves a turn with no steps, or an older Mac’s page, as it was', () => {
    const noSteps = [you('u', 100), say('a', 110), say('b', 120, 'x', { work: done([]) })];
    expect(turnChatter(noSteps).hidden.size).toBe(0);
    const omitted = done([], { stepCount: 3, stepsOmitted: true });
    const old = [you('u', 100), say('a', 110), say('b', 900, 'x', { work: omitted })];
    expect(turnChatter(old).hidden.size).toBe(0);
    // A newer Mac says when its last step was, though the steps are left out.
    const known = [
      you('u', 100),
      say('a', 110),
      say('b', 900, 'x', { work: { ...omitted, lastStepAt: 500 } }),
    ];
    expect([...turnChatter(known).hidden]).toEqual(['a']);
  });

  it('never moves a question, a wait on you, a card or the line the timeline is under', () => {
    const lines: ChatterLine[] = [
      you('u', 100),
      say('q', 110, 'Which footer do you mean?'),
      say('w', 120, 'This needs your OK on the card.'),
      say('r', 130, 'Here it is', { result: {} }),
      say('s', 140, 'Cut off', { stopped: true }),
      say('p', 150, 'plain'),
      { id: 'n', kind: 'note', ts: 160, text: 'a note' },
      say('end', 600, 'Done', { work: done([500]) }),
    ];
    expect([...turnChatter(lines).hidden]).toEqual(['p']);
  });

  it('never ends silent: with nothing written after the last step, the newest line stays', () => {
    const lines: ChatterLine[] = [
      you('u', 100),
      say('a', 110),
      say('b', 300),
      { id: 'card', kind: 'changes', ts: 900, text: '', work: done([200, 400]) },
    ];
    const r = turnChatter(lines);
    expect([...r.hidden]).toEqual(['a']);
  });

  it('moves the running turn’s lines once another step follows them, and keeps a jump target', () => {
    const running: TurnWork = {
      startedAt: 2000,
      stepCount: 2,
      steps: [step(2100), step(2300)],
      fileCount: 0,
    };
    const lines: ChatterLine[] = [
      you('u0', 100),
      say('old', 110, 'Earlier answer', { work: done([]) }),
      you('u', 2000),
      say('a', 2050),
      say('b', 2200),
      say('c', 2400, 'Maybe the answer, maybe not yet'),
    ];
    const r = turnChatter(lines, running);
    expect(r.live.map((l) => l.id)).toEqual(['a', 'b']);
    expect(r.hidden.has('c')).toBe(false);
    // The call running now counts as a step.
    const busy = {
      ...running,
      current: {
        kind: 'command' as const,
        label: 'Running',
        startedAt: 2500,
        streams: true,
        canStop: false,
      },
    };
    expect(turnChatter(lines, busy).live.map((l) => l.id)).toEqual(['a', 'b', 'c']);
    expect(turnChatter(lines, busy, 'b').hidden.has('b')).toBe(false);
  });

  it('keeps a draft, a list or a long line in the chat, whatever follows it', () => {
    const draft =
      'Hi Jeremie,\n\nThanks for the notes. Here is the shorter version we talked about.\n\nBest,\nJ';
    const lines: ChatterLine[] = [
      you('u', 100),
      say('a', 110, 'Let me shorten it.'),
      say('b', 300, draft),
      say('c', 310, '- one\n- two'),
      say('d', 320, 'x'.repeat(260)),
      say('e', 800, 'The shorter version is above.', { work: done([200, 400, 700]) }),
    ];
    const r = turnChatter(lines);
    expect([...r.hidden]).toEqual(['a']);
    // Running too: content written before a later step stays put.
    const live = turnChatter(lines.slice(0, 5), {
      startedAt: 100,
      stepCount: 1,
      steps: [step(700)],
      fileCount: 0,
    });
    expect(live.live.map((l) => l.id)).toEqual(['a']);
  });
});
