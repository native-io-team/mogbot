/**
 * Issue 111: pictures placed among the words. The desk sends `[Image N]`
 * where the user put image N; the phone draws image N there, inside the
 * bubble, and the row above keeps only the files not placed. Image N is the
 * Nth image attachment (a video's frames never counted, as the Mac's
 * `attachments::image_labels`), so a marker past the images stays words.
 */

import type { AgentMessage, Attachment } from '@shipstudio/companion-protocol';
import { render, screen } from '@testing-library/react-native';
import { MessageRow, PendingRow } from '../src/components/chat';
import { imagesIn, inlineImages, notPlaced, splitAtImages } from '../src/lib/inlineImages';
import { agent, msg } from './helpers';

jest.mock('expo-image', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Image: (p: { source: { uri: string } }) => <View testID={`img:${p.source.uri}`} /> };
});
jest.mock('react-native-gesture-handler', () => require('./gestureStub').gestureHandler());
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
  attachmentSource: (_a: string, path: string) => ({ uri: `mac:${path}` }),
  retryAttachmentSource: jest.fn(),
  download: jest.fn(),
  discardPending: jest.fn(),
  editPending: jest.fn(),
  send: jest.fn(),
  resend: jest.fn(),
  revokePermission: jest.fn(),
  canCall: () => false,
}));

const file = (name: string, mime: string, extra: Partial<Attachment> = {}): Attachment =>
  ({ name, mime, size: 10, path: `attachments/m/${name}`, ...extra }) as Attachment;
const a = file('a.png', 'image/png');
const b = file('b.jpg', 'image/jpeg');
const doc = file('notes.pdf', 'application/pdf');
const frame = file('f.jpg', 'image/jpeg', { role: 'frame' } as never);

describe('which image a marker means', () => {
  it('counts images only, in order, never a video frame', () => {
    expect(imagesIn([doc, frame, a, b])).toEqual([a, b]);
  });

  it('splits the words at each marker, the spaces against a picture dropped', () => {
    expect(splitAtImages('Look [Image 1] then\n[Image 2] ok', 2)).toEqual([
      { kind: 'text', text: 'Look' },
      { kind: 'image', n: 1 },
      { kind: 'text', text: 'then' },
      { kind: 'image', n: 2 },
      { kind: 'text', text: 'ok' },
    ]);
  });

  it('leaves a marker past the images, or repeated, as words', () => {
    expect(splitAtImages('[Image 1] [Image 1] [Image 3]', 1)).toEqual([
      { kind: 'image', n: 1 },
      { kind: 'text', text: '[Image 1] [Image 3]' },
    ]);
  });

  it('keeps above the words only what is not placed', () => {
    expect(notPlaced([doc, a, frame, b], new Set([2]))).toEqual([doc, a, frame]);
    expect(inlineImages('no markers', [a, doc]).segments).toBeNull();
    expect(inlineImages('no markers', [a, doc]).rest).toEqual([a, doc]);
  });
});

const user = (text: string, attachments: Attachment[]): AgentMessage =>
  msg('u1', 1, { kind: 'user', text, attachments });

describe('a sent message with pictures among its words', () => {
  it('draws each picture where its marker sits, inside the bubble, never as words', async () => {
    await render(
      <MessageRow
        message={user('Before [Image 1] middle [Image 2] after', [doc, a, b])}
        agent={agent()}
        queued={false}
        onError={() => {}}
      />
    );
    expect(screen.queryByText(/\[Image/)).toBeNull();
    expect(screen.getByText('Before')).toBeTruthy();
    expect(screen.getByText('middle')).toBeTruthy();
    expect(screen.getByText('after')).toBeTruthy();
    expect(screen.getByTestId('bubble-image:1')).toBeTruthy();
    expect(screen.getByTestId('bubble-image:2')).toBeTruthy();
    // Each picture once (in the bubble), the document still above.
    expect(screen.getAllByTestId('img:mac:attachments/m/a.png')).toHaveLength(1);
    expect(screen.getAllByTestId('img:mac:attachments/m/b.jpg')).toHaveLength(1);
    expect(screen.getByText('notes.pdf')).toBeTruthy();
  });

  it('a picture not placed stays above, as before', async () => {
    await render(
      <MessageRow
        message={user('Only [Image 2] here', [a, b])}
        agent={agent()}
        queued={false}
        onError={() => {}}
      />
    );
    expect(screen.queryByTestId('bubble-image:1')).toBeNull();
    expect(screen.getByTestId('bubble-image:2')).toBeTruthy();
    expect(screen.getAllByTestId('img:mac:attachments/m/a.png')).toHaveLength(1);
  });

  it('without markers it is the bubble it always was', async () => {
    await render(
      <MessageRow
        message={user('Two pictures', [a, b])}
        agent={agent()}
        queued={false}
        onError={() => {}}
      />
    );
    expect(screen.queryByTestId(/bubble-image/)).toBeNull();
    expect(screen.getByText('Two pictures')).toBeTruthy();
  });

  it('while it sends, the phone’s own copies already sit in place', async () => {
    await render(
      <PendingRow
        pending={
          {
            localId: 'p1',
            agentId: 'a',
            ts: 1,
            text: 'See [Image 1]',
            attachments: [{ name: 'a.png', mime: 'image/png', size: 1, uri: 'file:///a.png' }],
          } as never
        }
      />
    );
    expect(screen.getByTestId('bubble-image:1')).toBeTruthy();
    expect(screen.getByTestId('img:file:///a.png')).toBeTruthy();
    expect(screen.queryByText(/\[Image/)).toBeNull();
  });
});
