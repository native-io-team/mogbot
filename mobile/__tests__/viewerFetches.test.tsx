/**
 * Opening one picture asks for that picture, then the one either side: not for
 * every picture in the chat (95 of them asked for 190 files at once, 22 Dec).
 */

import { act, render } from '@testing-library/react-native';

const mockCount = 95;
const mockStart = 50;
let mockArrived = new Set<string>();
let mockFailed = new Set<string>();
const mockAsked = new Set<string>();
let mockPages: { source: { uri?: string } | null; placeholder?: unknown }[] = [];
let mockTurn: (i: number) => void = () => {};

jest.mock('react-native-gesture-handler', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { GestureHandlerRootView: View };
});
jest.mock('../src/components/ZoomGallery', () => ({
  ZoomGallery: (p: { pages: typeof mockPages; onIndex: typeof mockTurn }) => {
    mockPages = p.pages;
    mockTurn = p.onIndex;
    return null;
  },
}));
jest.mock('../src/components/agent', () => ({ Spinner: () => null }));
jest.mock('../src/components/attachments', () => ({ IMAGE_UNAVAILABLE: 'Image not available' }));
jest.mock('../src/lib/files', () => ({ share: jest.fn() }));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../src/lib/session', () => ({
  attachmentSource: (_agent: string, path: string, width?: number) => {
    const key = `${path}@${width ?? 'full'}`;
    mockAsked.add(key);
    if (mockFailed.has(key)) return null;
    return mockArrived.has(key) ? { uri: `file:///${key}`, cacheKey: key } : { cacheKey: key };
  },
  retryAttachmentSource: jest.fn(),
  describeError: String,
  download: jest.fn(),
}));
jest.mock('../src/lib/gallery', () => ({
  getGallery: () => mockImages,
  viewerStart: () => mockStart,
}));
const mockImages = Array.from({ length: mockCount }, (_, i) => ({
  key: `k${i}`,
  agentId: 'a',
  messageId: '',
  file: { name: `${i}`, path: `p${i}`, mime: 'image/png', size: 1 },
}));
const mockParams = {
  agentId: 'a',
  path: 'p50',
  name: 'n',
  mime: 'image/png',
  gallery: 'g',
  thumb: '300',
};
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn() }),
  useLocalSearchParams: () => mockParams,
}));

import Viewer from '../src/app/viewer';

beforeEach(() => {
  mockArrived = new Set();
  mockFailed = new Set();
  mockAsked.clear();
});

const asked = () => [...mockAsked].sort();

it('asks only for the picture opened while it is coming', async () => {
  await render(<Viewer />);
  expect(asked()).toEqual(['p50@300', 'p50@full']);
  // The rest are still coming, never failed (a null source reads as broken).
  expect(mockPages).toHaveLength(mockCount);
  expect(mockPages[51].source).not.toBeNull();
});

it('asks for the one either side once it is here', async () => {
  mockArrived.add('p50@full');
  await render(<Viewer />);
  expect(asked()).toEqual(['p49@232', 'p49@full', 'p50@300', 'p50@full', 'p51@232', 'p51@full']);
});

it('goes on to its neighbours when the picture opened failed', async () => {
  mockFailed.add('p50@full');
  await render(<Viewer />);
  expect(mockAsked.has('p51@full')).toBe(true);
  expect(mockAsked.size).toBe(6);
});

it('asks for the next one along as you swipe', async () => {
  mockArrived.add('p50@full').add('p51@full');
  await render(<Viewer />);
  mockAsked.clear();
  await act(() => mockTurn(51));
  expect(mockAsked.has('p52@full')).toBe(true);
  expect([...mockAsked].every((k) => /^p5[012]@/.test(k))).toBe(true);
});
