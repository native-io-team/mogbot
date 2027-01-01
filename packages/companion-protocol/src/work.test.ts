import { describe, expect, it } from 'vitest';
import type { LiveCall, TurnWork, WorkStep } from './model';
import {
  formatDuration,
  formatElapsed,
  formatRowElapsed,
  lifeLine,
  offersStopStep,
  outputNote,
  quietLine,
  ranOnLine,
  slowHint,
  stepLine,
  workingRowLine,
} from './work';

const call = (over: Partial<LiveCall> = {}): LiveCall => ({
  kind: 'command',
  label: 'Running the Cypress tests',
  startedAt: 0,
  slow: 'tests',
  streams: false,
  canStop: true,
  ...over,
});

const work = (over: Partial<TurnWork> = {}): TurnWork => ({
  startedAt: 0,
  stepCount: 1,
  steps: [],
  fileCount: 0,
  ...over,
});

describe('live step words', () => {
  it('times the step', () => {
    expect(formatElapsed(7_400)).toBe('0:07');
    expect(formatElapsed(332_000)).toBe('5:32');
    expect(formatElapsed(3_723_000)).toBe('1:02:03');
    expect(formatDuration(372_000)).toBe('6m 12s');
    expect(formatDuration(42_000)).toBe('42s');
    expect(formatDuration(3_900_000)).toBe('1h 5m');
    expect(formatRowElapsed(332_000)).toBe('5m');
  });

  it('hints only after a minute, only for a known slow tool', () => {
    expect(slowHint(call(), 59_000)).toBeNull();
    expect(slowHint(call(), 60_000)).toBe('Test runs usually take a few minutes');
    expect(slowHint(call({ slow: undefined }), 600_000)).toBeNull();
    expect(slowHint(call({ slow: 'whatever' as never }), 60_000)).toBe(
      'This usually takes a few minutes'
    );
  });

  it('offers to stop a step only after ten minutes, when it can', () => {
    expect(offersStopStep(call(), 599_000)).toBe(false);
    expect(offersStopStep(call(), 600_000)).toBe(true);
    expect(offersStopStep(call({ canStop: false }), 900_000)).toBe(false);
  });

  it('says why there is no output', () => {
    expect(outputNote(call())).toBe('Output appears when it finishes');
    expect(outputNote(call({ streams: true }))).toBe('Nothing printed yet');
    expect(outputNote(call({ streams: true, output: ['x'] }))).toBeNull();
  });

  it('goes quiet only when the Mac says so', () => {
    expect(quietLine(work(), 999_999)).toBeNull();
    expect(quietLine(work({ quietSince: 0 }), 300_000)).toBe('No progress for 5 min');
  });

  it('says when it last showed life, and whether its command is busy or idle', () => {
    expect(lifeLine(work(), 1)).toBeNull();
    expect(lifeLine(work({ lastSignAt: 1_000 }), 5_000)).toBe('Last activity 4s ago');
    expect(lifeLine(work({ lastSignAt: 4_500, current: call({ busy: true }) }), 5_000)).toBe(
      'Last activity just now · busy'
    );
    expect(lifeLine(work({ lastSignAt: 0, current: call({ busy: false }) }), 120_000)).toBe(
      'Last activity 2m ago · idle'
    );
  });

  it('finishes a step with its time and its counts', () => {
    const step: WorkStep = {
      at: 0,
      kind: 'command',
      label: 'Ran the Cypress tests',
      endedAt: 372_000,
      summary: '42 passed, 3 failed',
    };
    expect(stepLine(step)).toBe('Ran the Cypress tests · 6m 12s · 42 passed, 3 failed');
    expect(stepLine({ ...step, endedAt: 2_000, summary: undefined })).toBe('Ran the Cypress tests');
    // An older timeline: just its label.
    expect(stepLine({ at: 0, kind: 'command', label: 'Ran npm test' })).toBe('Ran npm test');
  });

  it('gives a working row its live step and elapsed time', () => {
    expect(
      workingRowLine('Running the Cypress tests', work({ current: call() }), 0, 332_000)
    ).toEqual({ text: 'Running the Cypress tests', elapsed: '5m' });
    expect(workingRowLine(null, undefined, 0, 12_000)).toEqual({
      text: 'Thinking',
      elapsed: '12s',
    });
    expect(workingRowLine('Thinking', work({ quietSince: 0 }), 0, 300_000)).toEqual({
      text: 'No progress for 5 min',
      elapsed: null,
    });
  });
});

describe('a Claude in Chrome step that sits', () => {
  const chrome = call({
    kind: 'tool',
    label: 'Opening x.com in your Chrome',
    slow: undefined,
    chrome: true,
  });

  it('says Chrome may be waiting for Allow after 20 s, on the desk and the phone', () => {
    expect(slowHint(chrome, 19_000)).toBeNull();
    expect(slowHint(chrome, 20_000)).toBe(
      'Chrome may be waiting for you to click Allow on your Mac'
    );
    expect(slowHint(chrome, 20_000, 'this Mac')).toBe(
      'Chrome may be waiting for you to click Allow on this Mac'
    );
  });

  it('says the Mac is locked when it is, since then no Allow can show', () => {
    const locked = { ...chrome, locked: true };
    expect(slowHint(locked, 20_000)).toBe(
      'Your Mac is locked: unlock it so Chrome can ask for its Allow and the agent can carry on'
    );
    expect(workingRowLine('x', work({ current: locked }), 0, 30_000).text).toBe(
      'Unlock your Mac to go on'
    );
  });

  it('never for other browsers or tools', () => {
    expect(slowHint(call({ kind: 'tool', slow: undefined }), 600_000)).toBeNull();
  });

  it("names it in a list row so you see who's blocked", () => {
    const w = work({ current: chrome });
    expect(workingRowLine('x', w, 0, 5_000).text).toBe('Opening x.com in your Chrome');
    expect(workingRowLine('x', w, 0, 30_000).text).toBe('Allow in Chrome?');
  });
});

it('says what a turn ran on from only what was recorded for that turn', () => {
  expect(ranOnLine({ engine: 'Codex', model: 'custom-v2' })).toBe('Codex · custom-v2');
  expect(
    ranOnLine({ engine: 'Claude Code', account: 'work@acme.com', model: 'claude-opus-5-5' })
  ).toBe('Claude Code · work@acme.com · Opus');
  expect(ranOnLine({ engine: 'Claude Code', model: 'claude-opus-5-5' }, true)).toBe(
    'Claude Code · claude-opus-5-5'
  );
  expect(ranOnLine({ model: ' local ' })).toBe('local');
  expect(ranOnLine({})).toBeNull();
  expect(ranOnLine(undefined)).toBeNull();
});
