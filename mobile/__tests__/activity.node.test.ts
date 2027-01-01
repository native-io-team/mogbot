/**
 * The live row's and the sheet's words (`lib/activity`), which are the
 * desk's: whose step it is, "Working · 3m 1s", "Finished · 26s · 4 steps",
 * and the chat without its working line.
 */

import type { Agent, TurnWork, WorkStep } from '@shipstudio/companion-protocol';
import {
  activityRoute,
  activityStatus,
  earlierLine,
  FOLD_FROM,
  FOLD_TO,
  helperGroups,
  liftWorking,
  liveRowWords,
  restRows,
  turnEnd,
  waitingForYou,
} from '../src/lib/activity';
import type { Item } from '../src/lib/timeline';
import { agent, msg } from './helpers';

const MIN = 60_000;
const work = (over: Partial<TurnWork> = {}): TurnWork => ({
  startedAt: 0,
  stepCount: 8,
  steps: [],
  fileCount: 0,
  ...over,
});
const working = (id: string, name: string, w: TurnWork, activity: string | null): Agent =>
  agent({ id, name, status: { state: 'working', activity, since: w.startedAt, work: w } });

describe('the live row’s words', () => {
  it('says the step, the count and the time', () => {
    const a = working('site', 'Acme Site', work({ lastSignAt: 180_000 }), 'Running npm test');
    const said = liveRowWords(a, 'Running npm test', [a], 181_000);
    expect(said.words).toBe('Running npm test');
    expect(said.meta).toBe('8 steps · 3m 1s');
    expect(said.spoken).toBe('Acme Site: Running npm test, 8 steps · 3m 1s');
  });

  it('says “Working on it” before any step, with no count and no timer yet', () => {
    const a = working('fin', 'Finance', work({ stepCount: 0 }), null);
    const said = liveRowWords(a, 'Thinking', [a], 2_000);
    expect(said).toMatchObject({ words: 'Working on it', meta: '', quiet: false });
  });

  it('names the teammate it is waiting on, and counts that teammate’s steps', () => {
    const voice = working(
      'voice',
      'Voice',
      work({ startedAt: MIN, stepCount: 2, lastSignAt: 2 * MIN }),
      'Drafting the post'
    );
    const chief = working(
      'chief',
      'Chief',
      work({
        stepCount: 4,
        lastSignAt: 2 * MIN,
        current: {
          kind: 'delegate',
          label: 'Waiting on Voice',
          startedAt: MIN,
          streams: false,
          canStop: false,
          agentId: 'voice',
        },
      }),
      'Waiting on Voice'
    );
    const said = liveRowWords(chief, 'Waiting on Voice', [chief, voice], 2 * MIN);
    expect(said.words).toBe('Voice: Drafting the post');
    expect(said.meta).toBe('2 steps · 1m');
    expect(said.helper?.id).toBe('voice');
    // The teammate has finished: the Chief's own words again.
    const idle = agent({ id: 'voice', name: 'Voice' });
    expect(liveRowWords(chief, 'Waiting on Voice', [chief, idle], 2 * MIN).words).toBe(
      'Waiting on Voice'
    );
  });

  it('goes quiet when the Mac says there’s been no progress', () => {
    const a = working('fin', 'Finance', work({ quietSince: 0 }), 'Building');
    expect(liveRowWords(a, 'Building', [a], 5 * MIN)).toMatchObject({
      words: 'No progress for 5 min',
      meta: '',
      quiet: true,
    });
  });
});

describe('the sheet’s status', () => {
  it('ticks while it works', () => {
    expect(activityStatus(work(), true, 181_000)).toBe('Working · 3m 1s');
  });

  it('says how a finished turn went, as “Worked …” does', () => {
    const done = work({ endedAt: 26_000, stepCount: 4 });
    expect(activityStatus(done, false, 0)).toBe('Finished · 26s · 4 steps');
    expect(activityStatus({ ...done, fileCount: 2 }, false, 0)).toBe(
      'Finished · 26s · 4 steps · edited 2 files'
    );
    expect(activityStatus(done, false, 0, 'stopped')).toBe('Stopped · 26s · 4 steps');
    expect(activityStatus(done, false, 0, 'failed')).toBe('Didn’t finish · 26s · 4 steps');
  });

  it('claims no length it wasn’t told, and no steps it didn’t see', () => {
    expect(activityStatus(work({ stepCount: 4 }), false, 0)).toBe('Finished · 4 steps');
    expect(activityStatus(work({ stepCount: 0, endedAt: 9_000 }), false, 0)).toBe('Finished · 9s');
    expect(activityStatus(undefined, false, 0)).toBe('Finished');
  });

  it('reads how it ended off the line its steps are under', () => {
    expect(turnEnd(msg('a', 1))).toBe('finished');
    expect(turnEnd(msg('a', 1, { stopped: true }))).toBe('stopped');
    expect(turnEnd(msg('a', 1, { kind: 'error' }))).toBe('failed');
    expect(turnEnd(undefined)).toBe('finished');
  });
});

describe('the chat without its working line', () => {
  const row = (m: string): Item => ({
    kind: 'message',
    key: m,
    message: msg(m, 1),
    grouped: false,
  });

  it('lifts the line out while a turn runs', () => {
    const items: Item[] = [
      { kind: 'working', key: 'working', label: 'Running npm test' },
      row('a'),
    ];
    expect(liftWorking(items)).toEqual({ items: [row('a')], label: 'Running npm test' });
  });

  it('leaves “Needs your OK” and the wordless dots in the chat', () => {
    const needs: Item[] = [
      { kind: 'working', key: 'working', label: 'Needs your OK on 2 requests', needsOk: true },
    ];
    expect(liftWorking(needs)).toEqual({ items: needs, label: null });
    const dots: Item[] = [{ kind: 'working', key: 'working', label: '' }];
    expect(liftWorking(dots)).toEqual({ items: dots, label: null });
  });
});

describe('a long turn', () => {
  const step = (i: number) => ({ step: i, index: i });

  it('rests on its newest rows until asked for the rest', () => {
    const rows = Array.from({ length: FOLD_FROM + 5 }, (_, i) => step(i));
    const rest = restRows(rows, false);
    expect(rest.shown).toHaveLength(FOLD_TO);
    expect(rest.shown[0]).toEqual(step(FOLD_FROM + 5 - FOLD_TO));
    expect(rest.before).toBe(FOLD_FROM + 5 - FOLD_TO);
    expect(restRows(rows, true)).toEqual({ shown: rows, folded: 0, before: 0 });
    // Up to the threshold nothing folds.
    const few = rows.slice(0, FOLD_FROM);
    expect(restRows(few, false)).toEqual({ shown: few, folded: 0, before: 0 });
  });

  it('counts steps behind the fold: each of a run, never a remark', () => {
    const rows = [
      { run: [step(0), step(1), step(2), step(3)] },
      { line: 'said' },
      ...Array.from({ length: FOLD_FROM }, (_, i) => step(4 + i)),
    ];
    const rest = restRows(rows, false);
    expect(rest.folded).toBe(rows.length - FOLD_TO);
    // The run's four, then the single steps folded with it; the remark is not a step.
    expect(rest.before).toBe(4 + (rest.folded - 2));
  });

  it('says everything above in one line, in the desk’s words', () => {
    expect(earlierLine(0, 0, 0)).toBeNull();
    // Not kept by the Mac: said, never offered.
    expect(earlierLine(1, 0, 0)).toEqual({
      count: '1 earlier step',
      show: null,
      spoken: '1 earlier step',
    });
    expect(earlierLine(328, 42, 30)).toEqual({
      count: '370 earlier steps',
      show: 'Show the last 42',
      spoken: 'Show the last 42 earlier steps',
    });
    expect(earlierLine(0, 13, 13)).toEqual({
      count: '13 earlier steps',
      show: 'Show',
      spoken: 'Show 13 earlier steps',
    });
  });
});

describe('the sheet’s title', () => {
  const at = (state: Agent['status']['state'], pendingApprovals = 0) =>
    agent({ id: 'a', pendingApprovals, status: { state, activity: null, since: null } });

  it('is waiting for you with a card or a question open, whatever its last turn did', () => {
    expect(waitingForYou(at('waiting'))).toBe(true);
    // A card open under a turn that has finished, or one still running.
    expect(waitingForYou(at('idle', 1))).toBe(true);
    expect(waitingForYou(at('working', 2))).toBe(true);
    expect(waitingForYou(at('idle'))).toBe(false);
    expect(waitingForYou(at('working'))).toBe(false);
    expect(waitingForYou(undefined)).toBe(false);
  });
});

describe('teammates', () => {
  const asked = (at: number, agentId: string): WorkStep => ({
    at,
    kind: 'delegate',
    label: `Asked ${agentId}`,
    agentId,
  });

  it('groups each working teammate once, under the newest step that asked it', () => {
    const voice = working('voice', 'Voice', work(), 'x');
    const ops = working('ops', 'Ops', work(), 'y');
    const idle = agent({ id: 'fin', name: 'Finance' });
    const steps = [asked(1, 'voice'), asked(2, 'fin'), asked(3, 'voice'), asked(4, 'ops')];
    const groups = helperGroups(steps, [voice, ops, idle]);
    expect([...groups.entries()].map(([i, a]) => [i, a.id])).toEqual([
      [3, 'ops'],
      [2, 'voice'],
    ]);
    // The one the call in flight waits on is grouped under that row instead.
    expect([...helperGroups(steps, [voice, ops, idle], 'ops').keys()]).toEqual([2]);
  });
});

it('routes to the sheet for a turn, in the chat its lines are in', () => {
  expect(activityRoute('qa', 1700, 'qa:c2')).toEqual({
    pathname: '/activity',
    params: { agentId: 'qa', startedAt: '1700', chat: 'qa:c2' },
  });
});
