import { describe, expect, it } from 'vitest';
import {
  earlierSteps,
  formatWorked,
  liveSteps,
  liveSummary,
  rememberLiveOpen,
  stepOffset,
  wasOpenLive,
  workSummary,
} from './agentWork';
import type { TurnWork } from './agents';

const work = (over: Partial<TurnWork> = {}): TurnWork => ({
  startedAt: 1_000_000,
  endedAt: 1_000_000 + 6 * 60_000,
  stepCount: 23,
  steps: [],
  fileCount: 2,
  files: ['Hero.tsx', 'Nav.tsx'],
  ...over,
});

describe('workSummary', () => {
  it('says how long, how many steps and how many files', () => {
    expect(workSummary(work())).toBe('Worked 6 min · 23 steps · edited 2 files');
  });

  it('leaves out what it has nothing behind', () => {
    expect(workSummary(work({ fileCount: 0, files: [], stepCount: 1 }))).toBe(
      'Worked 6 min · 1 step'
    );
  });

  it('never guesses a length it did not record', () => {
    expect(workSummary(work({ endedAt: undefined, fileCount: 1 }))).toBe(
      '23 steps · edited 1 file'
    );
    expect(workSummary(work({ endedAt: 0 }))).toBe('23 steps · edited 2 files');
  });

  it('reads short and long turns naturally', () => {
    expect(formatWorked(400)).toBe('1s');
    expect(formatWorked(42_000)).toBe('42s');
    expect(formatWorked(90_000)).toBe('2 min');
    expect(formatWorked(60 * 60_000)).toBe('1 h');
    expect(formatWorked(80 * 60_000)).toBe('1 h 20 min');
  });

  it('live, counts only', () => {
    expect(liveSummary(work({ endedAt: undefined, stepCount: 5, fileCount: 0 }))).toBe('5 steps');
  });

  // #101: twelve frame reads show as one "Looked at 12 frames" line, so they count as one step.
  const frames = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      at: 1_000_000 + i,
      kind: 'read' as const,
      label: `Read frame-${String(i + 1).padStart(2, '0')}.jpg`,
    }));
  const after = [
    { at: 1_100_000, kind: 'edit' as const, label: 'Edited cut.sh' },
    { at: 1_200_000, kind: 'command' as const, label: 'Ran bash cut.sh' },
  ];

  it('counts a video’s frames read in a row as the one step it shows', () => {
    const looked = work({ stepCount: 14, fileCount: 1, steps: [...frames(12), ...after] });
    expect(workSummary(looked)).toBe('Worked 6 min · 3 steps · edited 1 file');
    expect(liveSummary({ ...looked, endedAt: undefined })).toBe('3 steps · edited 1 file');
  });

  it('keeps counting steps no longer kept, and a lone frame read', () => {
    // 20 seen, 14 kept: the six dropped still count; one frame alone stays a step.
    const kept = [...frames(12), ...after];
    expect(workSummary(work({ stepCount: 20, fileCount: 0, steps: kept }))).toBe(
      'Worked 6 min · 9 steps'
    );
    expect(workSummary(work({ stepCount: 3, fileCount: 0, steps: [...frames(1), ...after] }))).toBe(
      'Worked 6 min · 3 steps'
    );
  });

  it('counts the same on a page that left the steps out', () => {
    const folded = work({ stepCount: 14, fileCount: 1, stepsOmitted: true, framesFolded: 11 });
    expect(workSummary(folded)).toBe('Worked 6 min · 3 steps · edited 1 file');
    // An older Mac says nothing: the count is what it sent.
    expect(workSummary(work({ stepCount: 14, fileCount: 1, stepsOmitted: true }))).toBe(
      'Worked 6 min · 14 steps · edited 1 file'
    );
  });
});

describe('steps', () => {
  it('are timed from the turn’s start', () => {
    const at = (ms: number) => ({ at: 1_000_000 + ms, kind: 'read' as const, label: 'Read a.ts' });
    expect(stepOffset(at(12_400), 1_000_000)).toBe('0:12');
    expect(stepOffset(at(14 * 60_000 + 5_000), 1_000_000)).toBe('14:05');
    expect(stepOffset(at(3_723_000), 1_000_000)).toBe('1:02:03');
    expect(stepOffset(at(-5), 1_000_000)).toBe('0:00');
  });

  it('counts the ones no longer kept', () => {
    const one = { at: 1, kind: 'read' as const, label: 'x' };
    expect(earlierSteps(work({ stepCount: 3, steps: [one] }))).toBe(2);
    expect(earlierSteps(work({ stepCount: 1, steps: [one] }))).toBe(0);
  });

  it('remember being opened live, for that turn only', () => {
    rememberLiveOpen('a', 5, true);
    expect(wasOpenLive('a', 5)).toBe(true);
    expect(wasOpenLive('a', 6)).toBe(false);
    rememberLiveOpen('a', 5, false);
    expect(wasOpenLive('a', 5)).toBe(false);
  });
});

describe('the live list', () => {
  const steps = [
    { at: 1, kind: 'read' as const, label: 'Read a.ts' },
    { at: 2, kind: 'command' as const, label: 'Ran npm test' },
  ];
  it('leaves out the newest step only while the working line is saying it', () => {
    const w = work({ steps, stepCount: 2, doing: 'Running npm test' });
    expect(liveSteps(w, 'Running npm test')).toHaveLength(1);
    expect(liveSteps(w, null)).toHaveLength(2);
    expect(liveSteps(w, 'Waiting for your OK')).toHaveLength(2);
    expect(liveSteps({ ...w, doing: undefined }, 'Running npm test')).toHaveLength(2);
  });
});
