import { act, render } from '@testing-library/react-native';
import type { WelcomeFrame } from '@shipstudio/companion-protocol';
import { frames } from '../../packages/companion-protocol/src/fixtures.gen';
import ConversationsSheet from '../src/app/conversations';
import { getApp as mockGetApp, setApp } from '../src/lib/store';

const mockRead = jest.fn();
jest.mock('../src/lib/session', () => ({
  refreshConversations: async (id: string) => {
    if (!mockGetApp().welcome?.methods.includes('agents.conversations')) return null;
    mockRead(id);
  },
}));
jest.mock('../src/lib/linkLive', () => ({ useLinkLive: () => true }));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'site' }),
  useRouter: () => ({}),
}));
jest.mock('../src/lib/accentScreen', () => ({ withAgentAccent: (s: unknown) => s }));
jest.mock('../src/lib/accent', () => ({ useAccent: () => ({}) }));
jest.mock('../src/lib/appearance', () => ({
  makeStyles: () => () => ({}),
  useAppearance: () => 'light',
  useColors: () => ({}),
}));
jest.mock('../src/lib/haptics', () => ({}));
jest.mock('../src/components/SheetTitle', () => ({ SheetTitle: () => null }));
jest.mock('../src/components/ui', () => ({ SheetPage: () => null }));

it('reads the list after a cold-open welcome even when the connection UI stays live', async () => {
  setApp({ welcome: null });
  await render(<ConversationsSheet />);
  expect(mockRead).not.toHaveBeenCalled();
  const welcome = frames.find((f) => f.t === 'welcome') as unknown as WelcomeFrame;
  await act(async () => {
    setApp({ welcome });
  });
  expect(mockRead).toHaveBeenCalledWith('site');
});
jest.mock('react-native-keyboard-controller', () => ({ KeyboardAwareScrollView: () => null }));
