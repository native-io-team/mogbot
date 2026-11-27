/**
 * The Chief's question for another agent (desktop `agents/chief_decisions.rs`):
 * who it's for, the Chief's pick first with why, your own words, and Not
 * now, which parks it on the Mac and sends nothing.
 */
import type { AgentMessage, Block } from '@shipstudio/companion-protocol';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Blocks } from '../src/components/blocks/Blocks';
import { NOT_NOW_LINE } from '../src/components/blocks/BlockAsk';
import { BlockRepliesContext, type BlockReplies } from '../src/lib/blocks';
import { call } from '../src/lib/session';

jest.mock('react-native-reanimated', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const preset: Record<string, unknown> = {};
  preset.duration = () => preset;
  preset.delay = () => preset;
  return { __esModule: true, default: { View }, FadeIn: preset, FadeOut: preset, LinearTransition: preset };
});
jest.mock('expo-haptics', () => ({}));
jest.mock('expo-router', () => ({ useIsFocused: () => true, useRouter: () => ({ push: jest.fn() }) }));
jest.mock('../src/lib/haptics', () => ({
  haptic: { light: jest.fn(), select: jest.fn(), success: jest.fn(), warning: jest.fn(), error: jest.fn() },
}));
jest.mock('../src/lib/session', () => ({
  attachmentSource: () => ({ uri: 'https://mac.example/a.png' }),
  describeError: String,
  send: jest.fn(),
  call: jest.fn(() => Promise.resolve(true)),
}));
// The Mac serves Not now.
jest.mock('../src/lib/store', () => ({
  ...jest.requireActual<typeof import('../src/lib/store')>('../src/lib/store'),
  useServed: (method: string) => method === 'agents.decisionLater',
}));
jest.mock('../src/components/agent', () => ({ Spinner: () => null }));
jest.mock('../src/components/menu', () => ({ choose: jest.fn() }));

const DECISION = {
  kind: 'choices',
  summary: 's',
  question: 'Where should the staging site live?',
  owner: 'nb',
  ownerName: 'Native Builder',
  decision: 'd1',
  options: [
    {
      label: 'Vercel',
      reply: 'Vercel',
      description: 'Example: each push gives you a preview link on your phone.',
      why: 'Native App already runs there.',
      recommended: true,
    },
    { label: 'Netlify', reply: 'Netlify', description: 'Example: works, but needs a second login.' },
  ],
} as Block;

const message = (b: Block): AgentMessage => ({
  id: 'card1',
  agentId: 'chief',
  ts: 1,
  kind: 'agent',
  text: 'Where should the staging site live?',
  blocks: { v: 1, items: [b] },
});

async function draw(b: Block = DECISION) {
  const reply = jest.fn();
  const value: BlockReplies = { answerOf: () => null, reply };
  await render(
    <BlockRepliesContext.Provider value={value}>
      <Blocks message={message(b)} set={message(b).blocks!} />
    </BlockRepliesContext.Provider>
  );
  return reply;
}

beforeEach(() => jest.mocked(call).mockClear());

describe('the Chief’s question for another agent', () => {
  it('says who it is for, with the pick first, marked, and why', async () => {
    await draw();
    expect(screen.getByText('Chief · for Native Builder')).toBeTruthy();
    expect(screen.getByText('Chief’s pick')).toBeTruthy();
    expect(screen.getByText('Why: Native App already runs there.')).toBeTruthy();
    expect(screen.getByText(NOT_NOW_LINE)).toBeTruthy();
  });

  it('a tap sends the words on this card', async () => {
    const reply = await draw();
    await fireEvent.press(screen.getByText('Netlify'));
    expect(reply).toHaveBeenCalledWith('chief', 'Netlify', false, 'card1');
  });

  it('your own words go on this card too', async () => {
    const reply = await draw();
    await fireEvent.changeText(screen.getByTestId('block-choice-own'), 'Lead with Globex');
    await fireEvent.press(screen.getByText('Send'));
    expect(reply).toHaveBeenCalledWith('chief', 'Lead with Globex', false, 'card1');
  });

  it('Not now parks it on the Mac and sends nothing', async () => {
    const reply = await draw();
    await fireEvent.press(screen.getByTestId('block-not-now'));
    await waitFor(() => expect(screen.getByText('Parked')).toBeTruthy());
    expect(call).toHaveBeenCalledWith('agents.decisionLater', { agentId: 'chief', card: 'card1' });
    expect(reply).not.toHaveBeenCalled();
  });

  it('an open or parked card has nothing filled in, so it never looks answered', async () => {
    await draw();
    expect(screen.queryAllByTestId('block-choice-dot')).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('block-not-now'));
    await waitFor(() => expect(screen.getByText('Parked')).toBeTruthy());
    expect(screen.queryAllByTestId('block-choice-dot')).toHaveLength(0);
    expect(screen.getByText('Chief’s pick')).toBeTruthy();
  });

  it('a plain choice has no Not now and no owner line', async () => {
    await draw({ ...DECISION, owner: undefined, ownerName: undefined, decision: undefined } as Block);
    expect(screen.queryByText(/Chief · for/)).toBeNull();
    expect(screen.queryByTestId('block-not-now')).toBeNull();
  });
});
