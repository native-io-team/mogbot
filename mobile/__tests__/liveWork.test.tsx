/**
 * What an agent is doing, live, on the phone: the list row's words and
 * time, which call the working row is saying, the live row above the
 * composer (one button that opens the sheet, never by itself), and the
 * sheet's step list: what it said on the way at its moment, a teammate's
 * steps under its name, a failed step, and last the step it's on with its
 * output, "Stop this step" and "Check on it".
 */

import type {
  Agent,
  AgentMessage,
  LiveCall,
  TurnWork,
  WelcomeFrame,
} from '@shipstudio/companion-protocol';
import { JUST_DID_MS } from '@shipstudio/companion-protocol';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { LiveStep, TurnSteps } from '../src/components/work';
import { subtitle, workingLine } from '../src/lib/agents';
import { setApp } from '../src/lib/store';
import { liveCallShown } from '../src/lib/work';
import { agent } from './helpers';

const mockCall = jest.fn<Promise<string>, [string, unknown]>();
const mockPush = jest.fn();
const mockClock = { now: 0 };
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('../src/lib/useClock', () => ({ useClock: () => mockClock.now }));
jest.mock('react-native-reanimated', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const preset: Record<string, unknown> = {};
  preset.duration = () => preset;
  return { __esModule: true, default: { View }, FadeIn: preset };
});
jest.mock('../src/components/TypingDots', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { TypingDots: () => <View testID="typing-dots" /> };
});
jest.mock('../src/components/attachments', () => ({ Attachments: () => null }));
jest.mock('../src/components/Shimmer', () => ({
  Shimmer: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('../src/components/AgentKey', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    AgentKey: ({ state, name }: { state: string; name: string }) => (
      <View testID={`key-${name}`} accessibilityState={{ busy: state === 'working' }} />
    ),
  };
});
jest.mock('expo-haptics', () => ({}));
jest.mock('../src/lib/haptics', () => ({
  haptic: { light: jest.fn(), select: jest.fn(), success: jest.fn(), error: jest.fn() },
}));
jest.mock('../src/lib/session', () => ({
  describeError: String,
  call: (method: string, params: unknown) => mockCall(method, params),
  stop: jest.fn(() => Promise.resolve(true)),
}));

const MIN = 60_000;

const cypress = (over: Partial<LiveCall> = {}): LiveCall => ({
  kind: 'command',
  label: 'Running the Cypress tests',
  startedAt: 0,
  slow: 'tests',
  streams: true,
  canStop: true,
  output: ['✓ shows three plans (812ms)', '1) links each plan to checkout'],
  ...over,
});

const work = (over: Partial<TurnWork> = {}): TurnWork => ({
  startedAt: 0,
  stepCount: 3,
  steps: [],
  fileCount: 0,
  doing: 'Running the Cypress tests',
  current: cypress(),
  lastSignAt: 5.5 * MIN - 4_000,
  ...over,
});

function serve(methods: string[]) {
  setApp({ welcome: { methods, features: [] } as unknown as WelcomeFrame });
}

describe('the list row', () => {
  it('says the live step and how long, not “Working…”', () => {
    const a = agent({
      status: { state: 'working', activity: 'Running the Cypress tests', since: 0, work: work() },
    });
    expect(subtitle(a, 5.5 * MIN)).toBe('Running the Cypress tests · 5m');
  });

  it('falls back to the turn’s time when the overview carries no steps', () => {
    const a = agent({ status: { state: 'working', activity: null, since: 0 } });
    expect(subtitle(a, 42_000)).toBe('Thinking · 42s');
    expect(workingLine(a)).toBe('Thinking');
  });

  it('says it has gone quiet, without a time', () => {
    const a = agent({
      status: { state: 'working', activity: 'x', since: 0, work: work({ quietSince: 0 }) },
    });
    expect(subtitle(a, 5 * MIN)).toBe('No progress for 5 min');
  });

  it('keeps the queued wording', () => {
    const a = agent({
      status: {
        state: 'working',
        activity: 'Waiting for a free slot (4 agents already working)',
        since: null,
      },
    });
    expect(subtitle(a, 1)).toBe('Waiting for a free slot · 4 others working');
  });
});

describe('which call the working row is saying', () => {
  it('is the running call when the line is its words, or says nothing', () => {
    expect(liveCallShown(work(), 'Running the Cypress tests')?.label).toBe(
      'Running the Cypress tests'
    );
    expect(liveCallShown(work(), null)).toBeDefined();
    // Another line ("Reconnecting to Codex") is shown as it is, with no timer.
    expect(liveCallShown(work(), 'Reconnecting to Codex')).toBeUndefined();
    expect(liveCallShown(work({ current: undefined }), null)).toBeUndefined();
  });
});

const working = (w: TurnWork, over: Partial<Agent> = {}): Agent =>
  agent({
    id: 'qa',
    name: 'QA',
    status: { state: 'working', activity: w.doing ?? null, since: w.startedAt, work: w },
    ...over,
  });

function team(agents: Agent[]) {
  setApp({ overview: { agents } as never });
}

describe('the live row', () => {
  beforeEach(() => {
    mockPush.mockReset();
    team([]);
  });

  it('is one button: what it’s doing, how many steps, how long (from 8s)', async () => {
    mockClock.now = 5.5 * MIN;
    await render(<LiveStep agent={working(work())} label="Running the Cypress tests" />);
    expect(screen.getByText('Running the Cypress tests')).toBeTruthy();
    expect(screen.getByText('\u00a0· 3 steps · 5m 30s')).toBeTruthy();
    // Nothing but the row: the hint, the output and the actions are in the sheet.
    expect(screen.queryByText('Test runs usually take a few minutes')).toBeNull();
    expect(screen.queryByText('Show output')).toBeNull();
    expect(screen.queryByTestId('work-step-current')).toBeNull();
    expect(
      screen.getByRole('button', { name: /QA: Running the Cypress tests, 3 steps · 5m 30s/ })
    ).toBeTruthy();
  });

  it('says the step that just came back for a few seconds, not a bare “Thinking”', async () => {
    const shot = 'Took a screenshot in your Chrome · localhost';
    const w = work({
      current: undefined,
      doing: undefined,
      steps: [{ at: 10_000, endedAt: 12_000, kind: 'web', label: shot }],
    });
    const thinking = working(w, {
      status: { state: 'working', activity: 'Thinking', since: 0, work: w },
    });
    mockClock.now = 14_000;
    const view = await render(<LiveStep agent={thinking} label="Thinking" />);
    expect(screen.getByText(shot)).toBeTruthy();
    expect(screen.queryByText('Thinking')).toBeNull();
    // Over a while with nothing started: the Mac's own word again.
    mockClock.now = 12_000 + JUST_DID_MS;
    await view.rerender(<LiveStep agent={{ ...thinking }} label="Thinking" />);
    expect(screen.queryByText(shot)).toBeNull();
    // A step that failed is never said as what it's doing.
    const failed = { ...w, steps: [{ ...w.steps[0], outcome: 'failed' as const }] };
    mockClock.now = 14_000;
    await view.rerender(
      <LiveStep
        agent={working(failed, {
          status: { state: 'working', activity: 'Thinking', since: 0, work: failed },
        })}
        label="Thinking"
      />
    );
    expect(screen.queryByText(shot)).toBeNull();
  });

  it('opens the sheet on this turn when tapped, and never by itself', async () => {
    mockClock.now = MIN;
    await render(<LiveStep agent={working(work())} label="Running the Cypress tests" />);
    expect(mockPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('live-step'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/activity',
      params: { agentId: 'qa', startedAt: '0' },
    });
  });

  it('names the teammate whose step it is', async () => {
    mockClock.now = MIN;
    const voice = working(
      work({ startedAt: 30_000, stepCount: 2, doing: 'Drafting the post', current: undefined }),
      { id: 'voice', name: 'Voice' }
    );
    voice.status.activity = 'Drafting the post';
    const chief = working(
      work({
        doing: 'Waiting on Voice',
        current: cypress({ label: 'Waiting on Voice', agentId: 'voice' }),
      }),
      { id: 'chief', name: 'Chief' }
    );
    team([chief, voice]);
    await render(<LiveStep agent={chief} label="Waiting on Voice" />);
    expect(screen.getByText('Voice: Drafting the post')).toBeTruthy();
    expect(screen.getByText('\u00a0· 2 steps · 30s')).toBeTruthy();
    expect(screen.getByTestId('key-Voice')).toBeTruthy();
  });

  it('goes quiet: the key rests, no count', async () => {
    mockClock.now = 5 * MIN;
    await render(<LiveStep agent={working(work({ quietSince: 0 }))} label="x" />);
    expect(screen.getByText('No progress for 5 min · Running the Cypress tests')).toBeTruthy();
    expect(screen.getByTestId('key-QA').props.accessibilityState).toEqual({ busy: false });
    expect(screen.queryByText(/steps/)).toBeNull();
  });
});

const steps = (w: TurnWork, more: Partial<Parameters<typeof TurnSteps>[0]> = {}) => (
  <TurnSteps agent={working(w)} work={w} live onError={jest.fn()} {...more} />
);

describe('the turn’s steps, live', () => {
  beforeEach(() => {
    mockCall.mockReset();
    team([]);
    serve(['agents.stopStep', 'agents.checkOn']);
  });

  it('ends on the step it’s on, with its timer, the hint and its output', async () => {
    mockClock.now = 5.5 * MIN;
    const w = work({
      steps: [
        { at: 1_000, kind: 'read', label: 'Read pricing.cy.ts' },
        { at: 0, kind: 'command', label: 'Ran the Cypress tests' },
      ],
    });
    await render(steps(w));
    expect(screen.getByText('Read pricing.cy.ts')).toBeTruthy();
    // The call in flight is the current row, not also a finished step.
    expect(screen.queryByText('Ran the Cypress tests')).toBeNull();
    expect(screen.getByTestId('work-step-current')).toBeTruthy();
    expect(screen.getByText('5:30')).toBeTruthy();
    expect(screen.getByText('Last activity 4s ago')).toBeTruthy();
    expect(screen.getByText('Test runs usually take a few minutes')).toBeTruthy();
    await fireEvent.press(screen.getByText('Show output'));
    expect(screen.getByText('1) links each plan to checkout')).toBeTruthy();
  });

  it('keeps output open on a retained step as the live window advances', async () => {
    const read = { at: 1000, kind: 'read' as const, label: 'Read config' };
    const retained = { at: 2000, kind: 'command' as const, label: 'Ran tests', output: ['Passed'] };
    const next = { at: 3000, kind: 'command' as const, label: 'Ran lint', output: ['Clean'] };
    const first = work({ stepCount: 76, current: undefined, steps: [read, retained] });
    const view = await render(steps(first));
    await fireEvent.press(screen.getByText('Show output'));
    // The Mac keeps the newest: one arrives, the oldest falls out, the kept one moves up a place.
    await view.rerender(steps({ ...first, stepCount: 77, steps: [retained, next] }));
    expect(screen.getByText('Passed')).toBeTruthy();
    expect(screen.getByText('Hide output')).toBeTruthy();
    // The step that took its old place doesn't inherit "open".
    expect(screen.queryByText('Clean')).toBeNull();
    // Once the open step itself falls out, nothing is open.
    await view.rerender(steps({ ...first, stepCount: 78, steps: [next, { ...read, at: 4000 }] }));
    expect(screen.queryByText('Passed')).toBeNull();
    expect(screen.queryByText('Hide output')).toBeNull();
  });

  it('says when output only comes at the end', async () => {
    mockClock.now = MIN;
    await render(steps(work({ current: cypress({ streams: false, output: undefined }) })));
    await fireEvent.press(screen.getByText('Show output'));
    expect(screen.getByText('Output appears when it finishes')).toBeTruthy();
  });

  it('says so before any step', async () => {
    mockClock.now = 2_000;
    await render(steps(work({ stepCount: 0, current: undefined, doing: undefined })));
    expect(screen.getByText('No steps yet. They appear here as it works.')).toBeTruthy();
  });

  it('puts what it said on the way at its moment, as its own words', async () => {
    mockClock.now = MIN;
    const w = work({
      current: undefined,
      steps: [
        { at: 10_000, kind: 'read', label: 'Read Footer.tsx' },
        { at: 30_000, kind: 'edit', label: 'Edited Footer.tsx' },
      ],
    });
    const said = [
      { id: 's1', agentId: 'qa', ts: 20_000, kind: 'agent', text: 'Two links are **stale**.' },
      {
        id: 's2',
        agentId: 'qa',
        ts: 40_000,
        kind: 'sent_to_agent',
        text: 'Is the yearly price final?',
        peer: { id: 'voice', name: 'Voice' },
      },
    ] as AgentMessage[];
    await render(steps(w, { said }));
    expect(screen.getByText('Two links are stale.')).toBeTruthy();
    expect(screen.getByText('To Voice')).toBeTruthy();
    const order = screen
      .getAllByText(/Read Footer|Two links|Edited Footer|Is the yearly/)
      .map((n) => String(n.props.children));
    expect(order).toEqual([
      'Read Footer.tsx',
      'Two links are stale.',
      'Edited Footer.tsx',
      'Is the yearly price final?',
    ]);
  });

  it('marks a failed step in words for VoiceOver, not by colour alone', async () => {
    mockClock.now = MIN;
    const w = work({
      current: undefined,
      steps: [{ at: 5_000, kind: 'command', label: 'Tried to run the linter', outcome: 'failed' }],
    });
    await render(steps(w));
    expect(screen.getByLabelText(/^Failed\. Tried to run the linter/)).toBeTruthy();
  });

  it('groups a teammate’s steps under its name', async () => {
    mockClock.now = MIN;
    const voice = working(
      work({
        startedAt: 30_000,
        stepCount: 1,
        doing: undefined,
        current: undefined,
        steps: [{ at: 35_000, kind: 'read', label: 'Read the brief' }],
      }),
      { id: 'voice', name: 'Voice' }
    );
    team([voice]);
    const w = work({
      current: undefined,
      steps: [
        { at: 20_000, kind: 'delegate', label: 'Asked Voice to draft the post', agentId: 'voice' },
      ],
    });
    await render(steps(w));
    expect(screen.getByTestId('work-helper-voice')).toBeTruthy();
    expect(screen.getByLabelText('Voice, Working · 30s')).toBeTruthy();
    expect(screen.getByText('Read the brief')).toBeTruthy();
  });

  it('rests a very long turn on its newest rows under one line', async () => {
    mockClock.now = MIN;
    const many = Array.from({ length: 55 }, (_, i) => ({
      at: 1_000 + i,
      kind: 'read' as const,
      label: `Read file ${i}`,
    }));
    await render(steps(work({ current: undefined, stepCount: 97, steps: many })));
    // 42 the Mac no longer keeps and 43 of the 55 kept folded away: one line for both.
    expect(screen.getAllByText(/earlier step/)).toHaveLength(1);
    expect(screen.getByText(/^85 earlier steps/)).toBeTruthy();
    expect(screen.getByText('Show the last 43')).toBeTruthy();
    expect(screen.queryByText('Read file 42')).toBeNull();
    expect(screen.getByText('Read file 43')).toBeTruthy();
    expect(screen.getByText('Read file 54')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Show the last 43 earlier steps' }));
    expect(screen.getByText('Read file 0')).toBeTruthy();
    // What the Mac no longer keeps is still said, with nothing to offer.
    expect(screen.getByText('42 earlier steps')).toBeTruthy();
    expect(screen.queryByTestId('work-earlier')).toBeNull();
  });

  const shot = (at: number, more: object = {}) => ({
    at,
    kind: 'web' as const,
    label: 'Took a screenshot in your Chrome · localhost',
    ...more,
  });

  it('folds neighbours that read the same into one row, opened to each with its time', async () => {
    mockClock.now = 5 * MIN;
    const w = work({
      current: undefined,
      stepCount: 6,
      steps: [
        { at: 1_000, kind: 'read', label: 'Read Hero.tsx' },
        shot(61_000),
        shot(62_000),
        shot(63_000),
        shot(64_000),
        { at: 70_000, kind: 'edit', label: 'Edited Hero.tsx' },
      ],
    });
    await render(steps(w));
    expect(screen.getAllByText(/Took a screenshot/)).toHaveLength(1);
    expect(screen.getByText('×4')).toBeTruthy();
    // The first one's time, and nothing of the others until opened.
    expect(screen.getByText('1:01')).toBeTruthy();
    expect(screen.queryByText('1:04')).toBeNull();
    await fireEvent.press(
      screen.getByRole('button', { name: /Took a screenshot in your Chrome · localhost, 4 times/ })
    );
    expect(screen.getAllByText(/Took a screenshot/)).toHaveLength(4);
    expect(screen.queryByText('×4')).toBeNull();
    for (const time of ['1:01', '1:02', '1:03', '1:04'])
      expect(screen.getByText(time)).toBeTruthy();
  });

  it('never folds a failed step, one that asked a teammate, or across something said', async () => {
    mockClock.now = 5 * MIN;
    const w = work({
      current: undefined,
      stepCount: 6,
      steps: [
        shot(1_000),
        shot(2_000, { outcome: 'failed' }),
        shot(3_000),
        shot(10_000),
        { at: 20_000, kind: 'delegate', label: 'Asked Voice', agentId: 'voice' },
        { at: 21_000, kind: 'delegate', label: 'Asked Voice', agentId: 'voice' },
      ],
    });
    const said = [
      { id: 's1', agentId: 'qa', ts: 5_000, kind: 'agent', text: 'One more look.' },
    ] as AgentMessage[];
    await render(steps(w, { said }));
    expect(screen.queryByTestId('work-run')).toBeNull();
    expect(screen.getAllByText(/Took a screenshot/)).toHaveLength(4);
    expect(screen.getAllByText('Asked Voice')).toHaveLength(2);
  });

  it('keeps an opened run and an open output as the live window rolls', async () => {
    const out = { output: ['saved shot.png'] };
    const read = { at: 500, kind: 'read' as const, label: 'Read config' };
    const first = work({
      current: undefined,
      stepCount: 40,
      steps: [read, shot(1_000), shot(2_000, out), shot(3_000)],
    });
    const view = await render(steps(first));
    await fireEvent.press(screen.getByTestId('work-run'));
    await fireEvent.press(screen.getByText('Show output'));
    expect(screen.getByText('saved shot.png')).toBeTruthy();
    // The oldest falls out and another screenshot arrives: the run stays
    // open, the new one joins it as a row, the output stays with its step.
    await view.rerender(
      steps({
        ...first,
        stepCount: 41,
        steps: [shot(1_000), shot(2_000, out), shot(3_000), shot(4_000)],
      })
    );
    expect(screen.queryByTestId('work-run')).toBeNull();
    expect(screen.getAllByText(/Took a screenshot/)).toHaveLength(4);
    expect(screen.getByText('saved shot.png')).toBeTruthy();
    // The run's first step falls out too: still open, still the same output.
    await view.rerender(
      steps({
        ...first,
        stepCount: 42,
        steps: [shot(2_000, out), shot(3_000), shot(4_000), shot(5_000)],
      })
    );
    expect(screen.queryByTestId('work-run')).toBeNull();
    expect(screen.getByText('saved shot.png')).toBeTruthy();
    expect(screen.getByText('Hide output')).toBeTruthy();
  });

  it('never folds a step shut while its output is open', async () => {
    const tests = (at: number) => ({
      at,
      kind: 'command' as const,
      label: 'Ran the tests',
      output: [`run at ${at}`],
    });
    const first = work({ current: undefined, stepCount: 1, steps: [tests(1_000)] });
    const view = await render(steps(first));
    await fireEvent.press(screen.getByText('Show output'));
    await view.rerender(
      steps({ ...first, stepCount: 3, steps: [tests(1_000), tests(2_000), tests(3_000)] })
    );
    // The open one stays a row of its own; the two after it fold together.
    expect(screen.getByText('run at 1000')).toBeTruthy();
    expect(screen.getByText('×2')).toBeTruthy();
  });

  it('holds a remark to two lines, with Show all only when it is cut off', async () => {
    mockClock.now = MIN;
    const w = work({ current: undefined, steps: [{ at: 10_000, kind: 'read', label: 'Read a' }] });
    const long = 'The footer has two stale links and a third that points at staging. '.repeat(4);
    const said = [
      { id: 's1', agentId: 'qa', ts: 20_000, kind: 'agent', text: long },
    ] as AgentMessage[];
    await render(steps(w, { said }));
    const words = () => screen.getAllByText(long.trim())[0];
    expect(words().props.numberOfLines).toBe(2);
    // Nothing measured yet, or the whole fits in two lines: no toggle.
    expect(screen.queryByText('Show all')).toBeNull();
    const full = () => screen.getByTestId('work-said-full', { includeHiddenElements: true });
    const layout = (height: number) => ({ nativeEvent: { layout: { height } } });
    await fireEvent(screen.getByTestId('work-said-words'), 'layout', layout(40));
    await fireEvent(full(), 'layout', layout(40));
    expect(screen.queryByText('Show all')).toBeNull();
    // The whole is taller than the two lines shown.
    await fireEvent(full(), 'layout', layout(120));
    await fireEvent.press(screen.getByRole('button', { name: 'Show all' }));
    expect(words().props.numberOfLines).toBeUndefined();
    await fireEvent.press(screen.getByRole('button', { name: 'Show less' }));
    expect(words().props.numberOfLines).toBe(2);
  });

  it('offers to stop the step after ten minutes, and says what the Mac did', async () => {
    mockCall.mockResolvedValue('Stopped that step. It carries on from there.');
    mockClock.now = 11 * MIN;
    await render(steps(work()));
    await fireEvent.press(screen.getByText('Stop this step'));
    expect(await screen.findByText('Stopped that step. It carries on from there.')).toBeTruthy();
    expect(mockCall).toHaveBeenCalledWith('agents.stopStep', { agentId: 'qa' });
  });

  it('never offers what an older Mac can’t do', async () => {
    serve([]);
    mockClock.now = 11 * MIN;
    await render(steps(work({ quietSince: 0 })));
    expect(screen.queryByText('Stop this step')).toBeNull();
    expect(screen.queryByText('Check on it')).toBeNull();
  });

  it('goes quiet gently, and checks on it without stopping it', async () => {
    mockCall.mockResolvedValue('Still going: running the Cypress tests is busy right now.');
    mockClock.now = 5 * MIN;
    await render(steps(work({ quietSince: 0 })));
    expect(screen.getByText('No progress for 5 min')).toBeTruthy();
    expect(screen.queryByText('Test runs usually take a few minutes')).toBeNull();
    await fireEvent.press(screen.getByText('Check on it'));
    expect(
      await screen.findByText('Still going: running the Cypress tests is busy right now.')
    ).toBeTruthy();
    expect(mockCall).toHaveBeenCalledWith('agents.checkOn', { agentId: 'qa' });
  });
});
