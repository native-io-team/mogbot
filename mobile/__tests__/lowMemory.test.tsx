/** What the phone keeps when iOS says memory is low: a time, a chat, counts. No words. */

import { render } from '@testing-library/react-native';

const mockFiles = new Map<string, unknown>();
jest.mock('../src/lib/persist', () => ({
  readJson: (name: string) => Promise.resolve(mockFiles.get(name) ?? null),
  writeJson: (name: string, value: unknown) => {
    mockFiles.set(name, value);
    return Promise.resolve();
  },
}));

import {
  LOW_MEMORY_LOG,
  LOW_MEMORY_MAX,
  LOW_MEMORY_SENT,
  noteLowMemory,
  PictureCount,
  recentLowMemory,
} from '../src/lib/lowMemory';

const settle = () => new Promise((r) => setTimeout(r, 0));
beforeEach(() => mockFiles.clear());

it('says the time, the chat and the pictures, in a line the Mac keeps whole', async () => {
  const drawn = await render(
    <>
      <PictureCount />
      <PictureCount />
    </>
  );
  const note = noteLowMemory('0123456789abcdef0123456789abcdef', 1000);
  expect(note).toEqual({ at: 1000, what: 'low memory: chat 01234567, 2 pictures drawn, 0 coming' });
  expect(note.what.length).toBeLessThanOrEqual(80);
  await drawn.unmount();
  expect(noteLowMemory(null, 1001).what).toBe('low memory: chat none, 0 pictures drawn, 0 coming');
  await settle();
  expect(mockFiles.get(LOW_MEMORY_LOG)).toHaveLength(2);
});

it('keeps a few, and hands on only those of the last day from before this run', async () => {
  const day = 86_400_000;
  noteLowMemory('old', 5);
  for (let i = 0; i < LOW_MEMORY_MAX + 2; i++) noteLowMemory('a', 2 * day + i);
  noteLowMemory('now', 3 * day);
  await settle();
  expect(mockFiles.get(LOW_MEMORY_LOG)).toHaveLength(LOW_MEMORY_MAX);
  const sent = await recentLowMemory(2.5 * day);
  expect(sent).toHaveLength(LOW_MEMORY_SENT);
  expect(sent.every((n) => n.at < 2.5 * day)).toBe(true);
  expect(await recentLowMemory(9 * day)).toEqual([]);
});
