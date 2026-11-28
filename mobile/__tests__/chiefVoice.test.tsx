/**
 * The Chief is the one voice (1.1.3, mocks 120-chief-one-voice-phone): in
 * the Chief's chat, the traffic between agents since your last message is
 * one "N agents reported" row that opens to a line per agent; finished work
 * is a short FINISHED card; and one question is the Chief's choice card, its
 * pick first and selected, an Example line under each option, Other last,
 * Not now and Choose. Other chats are as they were.
 */
import type { AgentMessage, ChoicesBlock, ResultCard } from '@shipstudio/companion-protocol';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { Blocks } from '../src/components/blocks/Blocks';
import { exampleLine, pickFirst } from '../src/components/blocks/BlockAsk';
import { ReportsRow } from '../src/components/reports';
import { ResultCardView } from '../src/components/result';
import { BlockRepliesContext, type BlockReplies } from '../src/lib/blocks';
import {
  foldReports,
  isReportsFold,
  reportLines,
  reportsLabel,
  reportSummary,
  type ReportsFold,
} from '../src/lib/reports';
import { call } from '../src/lib/session';
import { useApp } from '../src/lib/store';
import { chatItems } from '../src/lib/timeline';
import { space } from '../src/lib/theme';
import { agent, msg } from './helpers';

jest.mock('react-native-reanimated', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const preset: Record<string, unknown> = {};
  preset.duration = () => preset;
  preset.delay = () => preset;
  return {
    __esModule: true,
    default: { View },
    FadeIn: preset,
    FadeOut: preset,
    LinearTransition: preset,
  };
});
jest.mock('expo-haptics', () => ({}));
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  useRouter: () => ({ push: mockPush }),
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('../src/lib/haptics', () => ({
  haptic: {
    light: jest.fn(),
    select: jest.fn(),
    success: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
  },
}));
jest.mock('../src/lib/session', () => ({
  attachmentSource: () => ({ uri: 'https://mac.example/a.png' }),
  answerApproval: jest.fn(),
  describeError: String,
  send: jest.fn(),
  call: jest.fn(() => Promise.resolve(true)),
}));
jest.mock('../src/lib/store', () => ({
  ...jest.requireActual<typeof import('../src/lib/store')>('../src/lib/store'),
  useServed: (method: string) => method === 'agents.decisionLater',
}));
jest.mock('../src/components/agent', () => ({ Spinner: () => null }));
jest.mock('../src/components/menu', () => ({ choose: jest.fn() }));
jest.mock('../src/components/attachments', () => ({ Attachments: () => null }));

const chief = agent({ id: 'chief', name: 'Chief of Staff', isMain: true });
const other = agent({ id: 'site', name: 'Acme Site' });
const T = 1_700_000_000_000;
const from = (id: string, dt: number, peer: [string, string], text: string, summary?: string) =>
  msg(id, T + dt, {
    agentId: 'chief',
    kind: 'from_agent',
    text,
    peer: { id: peer[0], name: peer[1] },
    ...(summary ? { summary } : {}),
  });
const you = (id: string, dt: number, text = 'Go') =>
  msg(id, T + dt, { agentId: 'chief', kind: 'user', text });
const said = (id: string, dt: number, text = 'Done') =>
  msg(id, T + dt, { agentId: 'chief', kind: 'agent', text });

beforeEach(() => {
  mockPush.mockClear();
  jest.mocked(call).mockClear();
  useApp.setState({
    overview: { agents: [chief, other, agent({ id: 'lead', name: 'Lead Gen' })] } as never,
  });
});

describe('what an agent reported, in a few words', () => {
  it('is the Mac’s summary when it gave one', () => {
    expect(reportSummary({ text: 'A long report.', summary: 'Drafted 10 intros, 2 skipped' })).toBe(
      'Drafted 10 intros, 2 skipped'
    );
  });

  it('from an older Mac, the first sentence, markdown dropped, cut near 40 characters', () => {
    expect(reportSummary({ text: 'Found **30** agencies. Sorted by size.' })).toBe(
      'Found 30 agencies'
    );
    const long = reportSummary({
      text: 'Specs are ready for review in the shared folder with both themes and every state drawn.',
    });
    expect(long.length).toBeLessThanOrEqual(41);
    expect(long.endsWith('…')).toBe(true);
  });

  it('counts the agents that reported, or says it only messaged them', () => {
    const lines = reportLines([
      from('a', 1, ['lead', 'Lead Gen'], 'x', 'Drafted 10'),
      from('b', 2, ['mail', 'Mail'], 'y', '3 replies in'),
      from('c', 3, ['lead', 'Lead Gen'], 'z', 'Drafted 12'),
    ]);
    expect(lines.map((l) => [l.peer.name, l.summary])).toEqual([
      ['Lead Gen', 'Drafted 12'],
      ['Mail', '3 replies in'],
    ]);
    expect(reportsLabel(lines)).toBe('2 agents reported');
    expect(reportsLabel(lines.slice(0, 1))).toBe('Lead Gen reported');
    const asked = reportLines([
      msg('s', 1, {
        kind: 'sent_to_agent',
        text: 'Draft them.',
        peer: { id: 'lead', name: 'Lead Gen' },
      }),
    ]);
    expect(reportsLabel(asked)).toBe('Messaged Lead Gen');
    expect(asked[0].summary).toBe('Asked: Draft them');
  });
});

describe('the Chief’s chat folds agent traffic into one row', () => {
  const rows = [
    you('u1', 0),
    from('f1', 10_000, ['lead', 'Lead Gen'], 'Drafted 10 intros.'),
    said('a1', 20_000),
    from('f2', 30_000, ['mail', 'Mail'], '3 replies in.'),
    you('u2', 40_000),
    from('f3', 50_000, ['lead', 'Lead Gen'], 'Sent.'),
  ];

  it('holds every line since your message, at the first one’s place; your next message starts another', () => {
    const out = foldReports(
      rows,
      (r) => r.ts,
      () => false
    );
    const kinds = out.map((r) => (isReportsFold(r) ? `reports:${r.reports.length}` : r.id));
    expect(kinds).toEqual(['u1', 'reports:2', 'a1', 'u2', 'reports:1']);
  });

  it('a new time line starts another row', () => {
    const out = foldReports(
      rows.slice(0, 4),
      (r) => r.ts,
      (ts) => ts === T + 30_000
    );
    expect(out.filter(isReportsFold).map((f) => f.reports.length)).toEqual([1, 1]);
  });

  it('only in the Chief’s chat: another agent keeps its own rows', () => {
    const kindsOf = (a: typeof chief) =>
      chatItems(a, rows, [], undefined, T + 60_000).map((i) => i.kind);
    expect(kindsOf(chief).filter((k) => k === 'reports')).toHaveLength(2);
    expect(kindsOf(chief)).not.toContain('message:from_agent');
    const plain = chatItems(other, rows, [], undefined, T + 60_000);
    expect(plain.some((i) => i.kind === 'reports')).toBe(false);
    expect(plain.filter((i) => i.kind === 'message')).toHaveLength(6);
  });
});

describe('the "N agents reported" row', () => {
  const fold: ReportsFold = {
    ts: T,
    reports: [
      from('f1', 1, ['lead', 'Lead Gen'], 'x', 'Drafted 10 intros, 2 skipped'),
      from('f2', 2, ['mail', 'Mail'], 'y', '3 replies in'),
    ],
  };

  it('is closed: the count, no lines', async () => {
    await render(<ReportsRow fold={fold} />);
    expect(screen.getByText('2 agents reported')).toBeTruthy();
    expect(screen.queryByTestId('reports-list')).toBeNull();
  });

  it('sits the keys a full step in; the chevron, with its own side bearing, matches it', async () => {
    await render(<ReportsRow fold={fold} />);
    const pill = StyleSheet.flatten(screen.getByTestId('reports-toggle').props.style);
    // Measured on the Simulator: 8 pt either side, seen (shots/chief-flat).
    expect(pill.paddingLeft).toBe(space.sm);
    expect(pill.paddingRight).toBe(space.tight);
  });

  it('opens to a line per agent, and a line opens that agent', async () => {
    await render(<ReportsRow fold={fold} />);
    await fireEvent.press(screen.getByTestId('reports-toggle'));
    expect(screen.getByText('Drafted 10 intros, 2 skipped')).toBeTruthy();
    expect(screen.getByText('3 replies in')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Lead Gen: Drafted 10 intros, 2 skipped'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/chat/[id]', params: { id: 'lead' } });
    // An agent that's gone can't be opened.
    await fireEvent.press(screen.getByLabelText('Mail: 3 replies in'));
    expect(mockPush).toHaveBeenCalledTimes(1);
  });
});

const CHOICE = {
  kind: 'choices',
  summary: 's',
  question: 'When should the 10 intros go out?',
  decision: 'q1',
  options: [
    { label: 'Hold until Monday', reply: 'Hold until Monday', example: 'Sent Monday at 9:00 am.' },
    {
      label: '9:00 am their time',
      reply: 'Send at 9:00 am their time',
      recommended: true,
      example: 'Globex gets it Tuesday at 9:00 am.',
    },
    { label: 'Tomorrow at 3 pm', reply: 'Tomorrow at 3 pm', description: 'Your afternoon.' },
  ],
} as ChoicesBlock;

async function drawChoice(agentId = 'chief', answer: string | null = null) {
  const reply = jest.fn();
  const value: BlockReplies = { answerOf: () => answer, reply };
  const m: AgentMessage = {
    id: 'q1',
    agentId,
    ts: 1,
    kind: 'agent',
    text: 'When?',
    blocks: { v: 1, items: [CHOICE] },
  };
  await render(
    <BlockRepliesContext.Provider value={value}>
      <Blocks message={m} set={m.blocks!} />
    </BlockRepliesContext.Provider>
  );
  return reply;
}

describe('the Chief’s choice card', () => {
  it('puts the pick first, and an example (else the description) under each option', () => {
    const options = CHOICE.options;
    expect(pickFirst(options).map((o) => o.label)).toEqual([
      '9:00 am their time',
      'Hold until Monday',
      'Tomorrow at 3 pm',
    ]);
    expect(exampleLine(options[0])).toBe('Example: Sent Monday at 9:00 am.');
    expect(exampleLine(options[2])).toBe('Your afternoon.');
  });

  it('shows the eyebrow, the pick first and selected with its chip, and Other last', async () => {
    await drawChoice();
    expect(screen.getByText('Chief needs a choice')).toBeTruthy();
    expect(screen.getByText('Pick one. Chief’s pick is first.')).toBeTruthy();
    const rows = screen.getAllByTestId('chief-option');
    expect(rows).toHaveLength(3);
    expect(screen.getByText('Chief’s pick')).toBeTruthy();
    expect(screen.getAllByTestId('chief-option-dot')).toHaveLength(1);
    expect(screen.getByText('Example: Globex gets it Tuesday at 9:00 am.')).toBeTruthy();
    expect(screen.getByTestId('chief-other')).toBeTruthy();
  });

  it('a tap only selects; Choose sends what is selected', async () => {
    const reply = await drawChoice();
    await fireEvent.press(screen.getAllByTestId('chief-option')[2]);
    expect(reply).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('chief-choose'));
    expect(reply).toHaveBeenCalledWith('chief', 'Tomorrow at 3 pm', false, 'q1');
  });

  it('Choose with nothing touched sends the Chief’s pick', async () => {
    const reply = await drawChoice();
    await fireEvent.press(screen.getByTestId('chief-choose'));
    expect(reply).toHaveBeenCalledWith('chief', 'Send at 9:00 am their time', false, 'q1');
  });

  it('Other sends your own words', async () => {
    const reply = await drawChoice();
    await fireEvent.changeText(screen.getByTestId('chief-other-input'), 'Thursday at noon');
    await fireEvent(screen.getByTestId('chief-other-input'), 'focus');
    await fireEvent.press(screen.getByTestId('chief-choose'));
    expect(reply).toHaveBeenCalledWith('chief', 'Thursday at noon', false, 'q1');
  });

  it('Not now parks it on the Mac and sends nothing', async () => {
    const reply = await drawChoice();
    await fireEvent.press(screen.getByTestId('block-not-now'));
    expect(call).toHaveBeenCalledWith('agents.decisionLater', { agentId: 'chief', card: 'q1' });
    expect(reply).not.toHaveBeenCalled();
    expect(await screen.findByText('Parked')).toBeTruthy();
  });

  it('answered, it shows the option picked and nothing to press', async () => {
    await drawChoice('chief', 'Send at 9:00 am their time');
    expect(screen.getByTestId('chief-choice-answer')).toBeTruthy();
    expect(screen.getByText('9:00 am their time')).toBeTruthy();
    expect(screen.queryByTestId('chief-choose')).toBeNull();
  });

  it('in another agent’s chat a choice is the card it always was', async () => {
    await drawChoice('site');
    expect(screen.queryByTestId('chief-choice')).toBeNull();
    expect(screen.queryByText('Chief needs a choice')).toBeNull();
  });
});

describe('finished work in the Chief’s chat', () => {
  const card: ResultCard = {
    id: 'r1',
    version: 1,
    title: 'Lead Gen intros are ready',
    summary: '10 drafted, 2 skipped.',
    items: [],
  } as never;
  const m = msg('m1', 1, { agentId: 'chief', result: card });
  const show = (a: typeof chief, newest = true) =>
    render(
      <ResultCardView message={m} card={card} agent={a} newest={newest} onError={jest.fn()} />
    );

  it('is a short card: FINISHED, the title, one line and Open', async () => {
    await show(chief);
    expect(screen.getByTestId('result-finished')).toBeTruthy();
    expect(screen.getByText('Finished')).toBeTruthy();
    expect(screen.getByText('10 drafted, 2 skipped.')).toBeTruthy();
  });

  it('short or whole, it is one flat card: no shadow', async () => {
    await show(chief);
    expect(StyleSheet.flatten(screen.getByTestId('result-finished').props.style).boxShadow).toBe(
      'none'
    );
    await fireEvent.press(screen.getByTestId('result-finished-open'));
    expect(StyleSheet.flatten(screen.getByTestId('result-m1').props.style).boxShadow).toBe('none');
  });

  it('Open draws the whole card in its place', async () => {
    await show(chief);
    await fireEvent.press(screen.getByTestId('result-finished-open'));
    expect(screen.queryByTestId('result-finished')).toBeNull();
    expect(screen.getByText('Lead Gen intros are ready')).toBeTruthy();
  });

  it('partway work, and every other agent’s card, stay the full card', async () => {
    await show(other);
    expect(screen.queryByTestId('result-finished')).toBeNull();
    await render(
      <ResultCardView
        message={m}
        card={{ ...card, checkpoint: true }}
        agent={chief}
        newest
        onError={jest.fn()}
      />
    );
    expect(screen.queryAllByTestId('result-finished')).toHaveLength(0);
  });
});
