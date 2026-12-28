import { describe, expect, it } from 'vitest';
import type { TurnWork, WorkStep } from './model';
import {
  foldRuns,
  sentInTurn,
  turnPeerLines,
  turnSideLines,
  withSaid,
  type TurnLine,
} from './turnLines';
import { JUST_DID_MS, justDid, workingRowLine } from './work';
import { indicatorWords } from './workIndicator';

const step = (at: number): WorkStep => ({ at, kind: 'read', label: `Read ${at}` });
const line = (id: string, kind: string, ts: number, more: Partial<TurnLine> = {}): TurnLine => ({
  id,
  kind,
  ts,
  text: `line ${id}`,
  ...more,
});
const voice = { id: 'voice', name: 'Voice' };
const sent = (id: string, ts: number, more: Partial<TurnLine> = {}) =>
  line(id, 'sent_to_agent', ts, { peer: voice, ...more });
const done = (steps: number[], extra: Partial<TurnWork> = {}): TurnWork => ({
  startedAt: 100,
  endedAt: 1000,
  stepCount: steps.length,
  steps: steps.map(step),
  fileCount: 0,
  ...extra,
});
const running = (steps: number[], startedAt = 2000): TurnWork => ({
  startedAt,
  stepCount: steps.length,
  steps: steps.map(step),
  fileCount: 0,
});

describe('sentInTurn', () => {
  it('is only a plain line this agent sent a teammate', () => {
    expect(sentInTurn(sent('a', 1))).toBe(true);
    expect(sentInTurn(line('a', 'from_agent', 1, { peer: voice }))).toBe(false);
    expect(sentInTurn(line('a', 'agent', 1))).toBe(false);
  });

  it('never a card, a result, a room’s line or an import conversation’s', () => {
    expect(sentInTurn(sent('a', 1, { approval: {} }))).toBe(false);
    expect(sentInTurn(sent('a', 1, { result: {} }))).toBe(false);
    expect(sentInTurn(sent('a', 1, { room: 'r1' }))).toBe(false);
    expect(sentInTurn(sent('a', 1, { peer: { id: 'connector:grok', name: 'Grok' } }))).toBe(false);
  });
});

describe('turnPeerLines', () => {
  it('keeps both boundaries and log order even when the clock went backwards', () => {
    const answer = line('a', 'agent', 1001, { work: done([200]) });
    for (const middle of [[], [sent('early', 99)]]) {
      const lines = [sent('first', 100), ...middle, sent('last', 1000), answer];
      expect(
        turnPeerLines(lines, null)
          .byAnchor.get('a')
          ?.map((l) => l.id)
      ).toEqual(['first', 'last']);
    }
  });

  it('does not rescan the full chat for every finished turn', () => {
    let reads = 0;
    const lines = Array.from({ length: 200 }, (_, i) => ({
      ...line(String(i), 'agent', i, { work: done([i], { startedAt: i, endedAt: i }) }),
      get ts() {
        reads++;
        return i;
      },
    }));
    turnPeerLines(lines, null);
    expect(reads).toBeLessThan(5 * lines.length);
  });

  it('moves what a finished turn sent under the line its steps are under', () => {
    const lines = [
      line('u', 'user', 100),
      sent('s1', 200),
      line('f', 'from_agent', 600, { peer: voice }),
      sent('s2', 700),
      line('r', 'agent', 1000, { work: done([150, 650]) }),
    ];
    const r = turnPeerLines(lines, null);
    expect([...r.hidden]).toEqual(['s1', 's2']);
    expect(r.byAnchor.get('r')?.map((l) => l.id)).toEqual(['s1', 's2']);
    expect(r.live).toEqual([]);
  });

  it('leaves a turn with no steps alone, and a line outside any turn', () => {
    const lines = [
      sent('before', 50),
      sent('s1', 200),
      line('r', 'agent', 1000, { work: done([]) }),
    ];
    expect(turnPeerLines(lines, null).hidden.size).toBe(0);
  });

  it('takes the running turn’s lines, and never the one the chat jumps to', () => {
    const lines = [line('u', 'user', 2000), sent('s1', 2100), sent('s2', 2200)];
    const r = turnPeerLines(lines, 2000, 's2');
    expect(r.live.map((l) => l.id)).toEqual(['s1']);
    expect([...r.hidden]).toEqual(['s1']);
  });

  it('gives a line to one turn only', () => {
    const lines = [
      sent('s1', 900),
      line('r', 'agent', 1000, { work: done([150]) }),
      sent('s2', 1000),
      line('u', 'user', 1000),
    ];
    const r = turnPeerLines(lines, 1000);
    expect(r.byAnchor.get('r')?.map((l) => l.id)).toEqual(['s1']);
    expect(r.live.map((l) => l.id)).toEqual(['s2']);
  });
});

describe('turnSideLines', () => {
  it('is remarks on the way and sent lines together, by time', () => {
    const lines = [
      line('u', 'user', 100),
      line('a', 'agent', 110, { text: 'Let me check the footer.' }),
      sent('s1', 300),
      line('b', 'agent', 500, { text: 'Now the tests.' }),
      line('q', 'agent', 600, { text: 'Which domain is right?' }),
      line('r', 'agent', 1000, { text: 'Fixed.', work: done([200, 400, 700]) }),
    ];
    const r = turnSideLines(lines);
    expect(r.byAnchor.get('r')?.map((l) => l.id)).toEqual(['a', 's1', 'b']);
    // A question stays in the chat.
    expect(r.hidden.has('q')).toBe(false);
    expect(r.hidden.has('r')).toBe(false);
  });

  it('holds the running turn’s lines until the turn ends', () => {
    const lines = [
      line('u', 'user', 2000),
      line('a', 'agent', 2010, { text: 'Starting with the footer.' }),
      sent('s1', 2050),
      line('b', 'agent', 2300, { text: 'Tests are running.' }),
    ];
    const r = turnSideLines(lines, running([2100, 2200]));
    expect(r.live.map((l) => l.id)).toEqual(['a', 's1']);
    // Written after its last step: still the newest thing it said, in the chat.
    expect(r.hidden.has('b')).toBe(false);
  });

  it('moves nothing for a turn that has ended or none at all', () => {
    const lines = [line('u', 'user', 2000), sent('s1', 2050)];
    expect(turnSideLines(lines, null).hidden.size).toBe(0);
    expect(turnSideLines(lines, { ...running([2100]), endedAt: 2500 }).hidden.size).toBe(0);
  });
});

describe('withSaid', () => {
  it('places a line before the step at its moment and keeps the step’s index', () => {
    const rows = withSaid([step(10), step(20)], [{ ts: 5 }, { ts: 20 }, { ts: 30 }]);
    expect(rows.map((r) => ('line' in r ? `said@${r.line.ts}` : `step${r.index}`))).toEqual([
      'said@5',
      'step0',
      'said@20',
      'step1',
      'said@30',
    ]);
  });
});

describe('foldRuns', () => {
  const shot = (at: number, more: Partial<WorkStep> = {}): WorkStep => ({
    at,
    kind: 'screenshot',
    label: 'Took a screenshot in your Chrome · localhost',
    ...more,
  });
  const click = (at: number): WorkStep => ({
    at,
    kind: 'web',
    label: 'Clicked in your Chrome · localhost',
  });
  const shape = (rows: ReturnType<typeof foldRuns<WorkStep, TurnLine>>) =>
    rows.map((r) => ('run' in r ? `x${r.run.length}` : 'line' in r ? 'said' : r.step.kind));

  it('folds neighbours that read the same into one run, every step kept in order', () => {
    const steps = [shot(1), shot(2), shot(3), click(4), shot(5), click(6), click(7)];
    const rows = foldRuns(withSaid(steps, [] as TurnLine[]));
    expect(shape(rows)).toEqual(['x3', 'web', 'screenshot', 'x2']);
    const run = rows[0];
    expect('run' in run && run.run.map((r) => [r.step.at, r.index])).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
    ]);
  });

  it('never folds one that failed, was declined or asked a teammate, nor across something said', () => {
    expect(
      shape(foldRuns(withSaid([shot(1), shot(2, { outcome: 'failed' }), shot(3)], [])))
    ).toEqual(['screenshot', 'screenshot', 'screenshot']);
    expect(
      shape(foldRuns(withSaid([shot(1, { agentId: 'qa' }), shot(2, { agentId: 'qa' })], [])))
    ).toEqual(['screenshot', 'screenshot']);
    expect(shape(foldRuns(withSaid([shot(1), shot(3)], [line('a', 'agent', 2)])))).toEqual([
      'screenshot',
      'said',
      'screenshot',
    ]);
    // A row the caller keeps apart (a teammate's steps hang under it).
    expect(shape(foldRuns(withSaid([shot(1), shot(2), shot(3)], []), (i) => i === 1))).toEqual([
      'screenshot',
      'screenshot',
      'screenshot',
    ]);
  });

  it('same words with a different kind stay apart', () => {
    const a: WorkStep = { at: 1, kind: 'read', label: 'Read script.js' };
    const b: WorkStep = { at: 2, kind: 'edit', label: 'Read script.js' };
    expect(shape(foldRuns(withSaid([a, b], [])))).toEqual(['read', 'edit']);
  });
});

describe('the line just after a step', () => {
  const T = 1_000_000;
  const between = (endedAgo: number, more: Partial<TurnWork> = {}): TurnWork => ({
    startedAt: T - 60_000,
    stepCount: 2,
    fileCount: 0,
    steps: [
      { at: T - 30_000, kind: 'web', label: 'Opened a page in your Chrome · localhost' },
      {
        at: T - endedAgo - 400,
        endedAt: T - endedAgo,
        kind: 'screenshot',
        label: 'Took a screenshot in your Chrome · localhost',
      },
    ],
    ...more,
  });

  it('is that step, not a bare "Thinking", for a few seconds', () => {
    const work = between(2_000);
    expect(justDid('Thinking', work, T)).toBe('Took a screenshot in your Chrome · localhost');
    expect(indicatorWords('Thinking', work, T).phrase).toBe(
      'Took a screenshot in your Chrome · localhost'
    );
    expect(workingRowLine('Thinking', work, null, T).text).toBe(
      'Took a screenshot in your Chrome · localhost'
    );
  });

  it('is "Thinking" before the first step, and once the newest has been over a while', () => {
    const none = between(0, { steps: [], stepCount: 0 });
    expect(workingRowLine('Thinking', none, null, T).text).toBe('Thinking');
    const old = between(JUST_DID_MS);
    expect(justDid('Thinking', old, T)).toBeNull();
    expect(workingRowLine('Thinking', old, null, T).text).toBe('Thinking');
  });

  it('never stands in for a call that is running, words the Mac gave, or a step that failed', () => {
    const call = {
      kind: 'web' as const,
      label: 'Clicking',
      startedAt: T,
      streams: false,
      canStop: false,
    };
    expect(justDid('Thinking', between(1_000, { current: call }), T)).toBeNull();
    expect(justDid('Writing the reply', between(1_000), T)).toBeNull();
    const failed = between(1_000);
    failed.steps[1].outcome = 'failed';
    expect(justDid('Thinking', failed, T)).toBeNull();
  });
});
