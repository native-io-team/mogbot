/**
 * An unchecked radio's ring and an empty step's ring draw in radioBorder, the
 * 3:1 token, never borderStrong (1.5:1). Checked against the rendered style,
 * so a screen that goes back to borderStrong fails here, not only the palette.
 */
import type { AgentMessage, Block } from '@shipstudio/companion-protocol';
import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { Blocks } from '../src/components/blocks/Blocks';
import { BlockRepliesContext, type BlockReplies } from '../src/lib/blocks';
import { palettes } from '../src/lib/theme';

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
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  useRouter: () => ({ push: jest.fn() }),
}));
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
  describeError: String,
  send: jest.fn(),
  call: jest.fn(() => Promise.resolve(true)),
}));
jest.mock('../src/components/agent', () => ({ Spinner: () => null }));
jest.mock('../src/components/menu', () => ({ choose: jest.fn() }));

const RADIO_RINGS = [palettes.light.radioBorder, palettes.dark.radioBorder];

// The Chief's question for another agent: its options are the radios.
const CHOICE = {
  kind: 'choices',
  summary: 's',
  question: 'Where should the staging site live?',
  owner: 'nb',
  ownerName: 'Native Builder',
  decision: 'd1',
  options: [
    { label: 'Vercel', reply: 'Vercel', recommended: true },
    { label: 'Netlify', reply: 'Netlify' },
  ],
} as Block;

const STEPS = {
  kind: 'steps',
  items: [
    { title: 'Build', status: 'done' },
    { title: 'Ship', status: 'todo' },
  ],
} as Partial<Block> & { kind: 'steps' };

async function draw(b: Block) {
  const message: AgentMessage = {
    id: 'm1',
    agentId: 'a',
    ts: 1,
    kind: 'agent',
    text: 'x',
    blocks: { v: 1, items: [b] },
  };
  const value: BlockReplies = { answerOf: () => null, reply: jest.fn() };
  await render(
    <BlockRepliesContext.Provider value={value}>
      <Blocks message={message} set={message.blocks!} />
    </BlockRepliesContext.Provider>
  );
}

const colorOf = (el: { props: { style?: unknown } }) =>
  (StyleSheet.flatten(el.props.style as never) as { borderColor?: string }).borderColor;

it('draws an unchecked radio ring in radioBorder, the 3:1 token (both themes)', async () => {
  await draw(CHOICE);
  const rings = screen.getAllByTestId('radio-ring');
  expect(rings.length).toBeGreaterThan(0);
  for (const ring of rings) expect(RADIO_RINGS).toContain(colorOf(ring));
});

it('draws an empty step ring in radioBorder too', async () => {
  await draw(STEPS as Block);
  expect(RADIO_RINGS).toContain(colorOf(screen.getByTestId('step-ring')));
});
