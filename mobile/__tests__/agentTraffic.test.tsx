/**
 * Agent traffic (1.1.3, Designer's spec-agent-traffic.md): an agent's answer
 * to another agent folds as "Replied to <agent>" under that agent's message,
 * opens in place, and is never a row to you; a "[nothing new]" turn isn't
 * shown; a card it raised stays a card, in full.
 */

import type { AgentMessage } from '@shipstudio/companion-protocol';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { MessageRow } from '../src/components/chat';
import { isEmptyTurn, isNothingNew, replyIds } from '../src/lib/agentTraffic';
import { chatItems } from '../src/lib/timeline';
import { agent, msg } from './helpers';

jest.mock('react-native-reanimated', () => {
  const { View, FlatList } = jest.requireActual<typeof import('react-native')>('react-native');
  const preset: Record<string, unknown> = {};
  for (const k of ['duration', 'delay', 'springify', 'damping']) preset[k] = () => preset;
  return {
    __esModule: true,
    default: { View, FlatList },
    FadeIn: preset,
    FadeInDown: preset,
    FadeOut: preset,
    ZoomIn: preset,
    ZoomOut: preset,
    LinearTransition: preset,
    useReducedMotion: () => true,
    useSharedValue: (v: unknown) => ({ value: v, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSequence: () => 0,
    withTiming: () => 0,
    Easing: { out: () => 0, inOut: () => 0, quad: 0 },
  };
});
// The reply swipe (components/Reply.tsx) is a Pan gesture; the row only needs it to render.
jest.mock('react-native-gesture-handler', () => {
  const chain: Record<string, unknown> = {};
  for (const k of ['activeOffsetX', 'failOffsetY', 'onUpdate', 'onEnd', 'onFinalize'])
    chain[k] = () => chain;
  return {
    Gesture: { Pan: () => chain },
    GestureDetector: ({ children }: { children: unknown }) => children,
  };
});
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('expo-haptics', () => ({}));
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
  answerApproval: jest.fn(),
  keepCopy: jest.fn(),
  discardCopy: jest.fn(),
  saveSecret: jest.fn(),
  currentTransport: () => ({ route: 'tailscale' }),
  secretRouteProblem: () => null,
  describeError: String,
  discardPending: jest.fn(),
  editPending: jest.fn(),
  send: jest.fn(),
  resend: jest.fn(),
  revokePermission: jest.fn(),
  canCall: () => false,
}));

const lead = { id: 'lead', name: 'Lead Gen' };
const chief = agent({ id: 'chief', name: 'Chief of Staff' });
const asked = msg('m1', 1_000, { kind: 'user', text: 'Draft intros for the 12 leads.' });
const incoming = msg('m2', 2_000, {
  kind: 'from_agent',
  peer: lead,
  text: 'Globex is in a thread?',
});
const answer = msg('m3', 3_000, {
  kind: 'sent_to_agent',
  peer: lead,
  text: 'Globex and Initech are already in a thread. I\u2019ll skip them.',
});

const items = (messages: AgentMessage[], marked = false) =>
  chatItems(chief, messages, [], undefined, 10_000, marked).filter((i) => i.kind === 'message');

describe('which lines fold, on a Mac that marks its answers', () => {
  const marked = { ...answer, answer: true };

  it('exactly the lines the Mac marked fold, as on the desk', () => {
    const sent = msg('m5', 5_000, { kind: 'sent_to_agent', peer: lead, text: 'Send them at 9.' });
    expect([...replyIds([asked, incoming, marked, sent], true)]).toEqual(['m3']);
    const rows = items([asked, incoming, marked, sent], true);
    expect(rows.find((i) => i.key === 'm3')).toMatchObject({ reply: true });
    expect(rows.find((i) => i.key === 'm5')).not.toHaveProperty('reply');
  });

  it('a batch with you: the line to the agent is message_agent\'s, "Messaged", never folded', () => {
    // Right after the agent's message, but unmarked: the order rule would fold it.
    const toYou = msg('m4', 4_000, { kind: 'agent', text: 'Done. 10 intros wait for your OK.' });
    const rows = items([asked, incoming, answer, toYou], true);
    expect(rows.map((i) => i.key)).toEqual(['m4', 'm3', 'm2', 'm1']);
    expect(rows.some((i) => 'reply' in i)).toBe(false);
    expect([...replyIds([asked, incoming, answer, toYou], false)]).toEqual(['m3']);
  });
});

describe('which lines fold, on an older Mac (no marker)', () => {
  it('an answer to the agent that just wrote folds; a brief you asked for stays a row', () => {
    const brief = msg('m5', 5_000, { kind: 'sent_to_agent', peer: lead, text: 'Send them at 9.' });
    const you = msg('m4', 4_000, { kind: 'user', text: 'Tell Lead Gen to send at 9' });
    expect([...replyIds([asked, incoming, answer, you, brief])]).toEqual(['m3']);
    const rows = items([asked, incoming, answer, you, brief]);
    expect(rows.find((i) => i.key === 'm3')).toMatchObject({ reply: true });
    expect(rows.find((i) => i.key === 'm5')).not.toHaveProperty('reply');
  });

  it('one answer per message: a second line to the same agent is a brief of its own', () => {
    const again = msg('m4', 4_000, { kind: 'sent_to_agent', peer: lead, text: 'And one more' });
    expect([...replyIds([incoming, answer, again])]).toEqual(['m3']);
  });

  it('a batch: the agent part folds in time order, your part stays a bubble', () => {
    const toYou = msg('m4', 4_000, {
      kind: 'agent',
      text: 'I told Lead Gen. 10 intros wait for your OK.',
    });
    const rows = items([asked, incoming, answer, toYou]);
    // Newest first (the list is inverted).
    expect(rows.map((i) => i.key)).toEqual(['m4', 'm3', 'm2', 'm1']);
    expect(rows[0]).not.toHaveProperty('reply');
    expect(rows[1]).toMatchObject({ reply: true });
  });

  it('a card for you after the reply is a card, in full', () => {
    const card = msg('m4', 4_000, {
      kind: 'approval',
      text: '',
      approval: {
        requestId: 'r',
        title: 'Send 10 intros?',
        detail: '',
        status: 'pending',
      } as never,
    });
    const rows = items([incoming, answer, card]);
    expect(rows.map((i) => i.key)).toEqual(['m4', 'm3', 'm2']);
    expect(rows[0]).not.toHaveProperty('reply');
  });
});

describe('"[nothing new]"', () => {
  it('is read as the Mac reads it', () => {
    for (const t of [
      '[nothing new]',
      ' [Nothing new]. ',
      'Nothing new',
      '`[nothing new]`',
      'Quiet hours, so nothing. [nothing new]',
    ])
      expect(isNothingNew(t)).toBe(true);
    for (const t of [
      'Two new leads, nothing new from Globex',
      'nothing new on the site, but the form broke',
    ])
      expect(isNothingNew(t)).toBe(false);
  });

  it('an agent line that says only that is not in the chat; one with a card or files is', () => {
    const quiet = msg('m4', 4_000, { kind: 'agent', text: '[nothing new]' });
    // Only `agent` lines, as the desk: a routine's own line is the Mac's to word.
    const routine = msg('m5', 5_000, { kind: 'check_in', text: '[nothing new]' });
    const carded = msg('m6', 6_000, {
      kind: 'agent',
      text: '[nothing new]',
      attachments: [{ path: '/x.png', name: 'x.png', mime: 'image/png', size: 1 }],
    } as never);
    expect(isEmptyTurn(quiet)).toBe(true);
    expect(isEmptyTurn(carded)).toBe(false);
    expect(isEmptyTurn(routine)).toBe(false);
    expect(items([asked, quiet, routine, carded]).map((i) => i.key)).toEqual(['m6', 'm5', 'm1']);
  });
});

describe('the fold on screen', () => {
  it('folded: "Replied to Lead Gen" and no words; a tap opens them in place, a tap shuts them', async () => {
    await render(
      <MessageRow message={answer} agent={chief} queued={false} reply onError={() => {}} />
    );
    expect(screen.getByText('Replied to Lead Gen')).toBeTruthy();
    expect(screen.queryByText(answer.text)).toBeNull();
    expect(screen.queryByTestId('peer-row')).toBeNull();
    await fireEvent.press(screen.getByTestId('replied-pill'));
    expect(screen.getByText(answer.text)).toBeTruthy();
    expect(screen.getByTestId('replied-pill').props.accessibilityState).toMatchObject({
      expanded: true,
    });
    await fireEvent.press(screen.getByTestId('replied-pill'));
    expect(screen.queryByText(answer.text)).toBeNull();
  });

  it('a long answer opens to two lines, then Show more', async () => {
    const long = { ...answer, text: 'Skip Globex. '.repeat(20).trim() };
    await render(
      <MessageRow message={long} agent={chief} queued={false} reply onError={() => {}} />
    );
    await fireEvent.press(screen.getByTestId('replied-pill'));
    expect(screen.getByText(long.text).props.numberOfLines).toBe(2);
    await fireEvent.press(screen.getByText('Show more'));
    expect(screen.getByText(long.text).props.numberOfLines).toBeUndefined();
    expect(screen.getByText('Show less')).toBeTruthy();
  });

  it('a message to an agent (not an answer) keeps its "Messaged" row with the words', async () => {
    await render(<MessageRow message={answer} agent={chief} queued={false} onError={() => {}} />);
    expect(screen.getByTestId('peer-row')).toBeTruthy();
    expect(screen.getByText('Messaged Lead Gen')).toBeTruthy();
    expect(screen.queryByTestId('replied-row')).toBeNull();
  });

  it('What it did for the answer sits under the pill, folded or open', async () => {
    const worked = {
      ...answer,
      work: { startedAt: 0, endedAt: 60_000, stepCount: 2, fileCount: 0, steps: [] },
    } as AgentMessage;
    await render(
      <MessageRow message={worked} agent={chief} queued={false} reply onError={() => {}} />
    );
    expect(screen.getByRole('button', { name: /2 steps/ })).toBeTruthy();
    expect(screen.queryByText(answer.text)).toBeNull();
  });
});
