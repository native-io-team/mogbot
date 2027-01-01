/** Pictures over the relay come a few at a time, the newest asked for first. */

type Images = typeof import('../src/lib/relayImages');
let images: Images;
let started: string[];
let land: Map<string, (uri: string) => void>;

beforeEach(() => {
  jest.resetModules();
  jest.useFakeTimers();
  images = require('../src/lib/relayImages') as Images;
  started = [];
  land = new Map();
});
afterEach(() => jest.useRealTimers());

const ask = (key: string, near = true) =>
  images.relayImage(
    key,
    () => {
      started.push(key);
      return new Promise<string>((done) => land.set(key, done));
    },
    near
  );
const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
const arrive = async (key: string) => {
  land.get(key)!(`file:///${key}`);
  await settle();
};
const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

it('fetches three at once and starts another as each lands', async () => {
  names('a', 10).forEach((k) => ask(k));
  expect(started).toEqual(['a0', 'a1', 'a2']);
  expect(images.relayImagesComing()).toBe(10);
  await arrive('a1');
  expect(started).toEqual(['a0', 'a1', 'a2', 'a3']);
  expect(ask('a1')).toBe('file:///a1');
});

it('takes the newest draw first, top to bottom', async () => {
  names('old', 8).forEach((k) => ask(k));
  await settle();
  names('new', 3).forEach((k) => ask(k));
  for (const k of ['old0', 'old1', 'old2']) await arrive(k);
  expect(started.slice(3)).toEqual(['new0', 'new1', 'new2']);
});

it('drops the oldest from a long line, and fetches one that is asked for again', async () => {
  const all = names('p', images.RELAY_IMAGES_AT_ONCE + images.RELAY_IMAGES_IN_LINE + 5);
  all.forEach((k) => ask(k));
  expect(images.relayImagesComing()).toBe(
    images.RELAY_IMAGES_AT_ONCE + images.RELAY_IMAGES_IN_LINE
  );
  await settle();
  expect(ask('p3')).toBeUndefined();
  await arrive('p0');
  // It asked again, near the screen, so it's next.
  expect(started.at(-1)).toBe('p3');
});

it('counts the wait for an answer from the fetch, not from joining the line', async () => {
  names('w', 4).forEach((k) => ask(k));
  jest.advanceTimersByTime(images.RELAY_IMAGE_GIVE_UP_MS);
  await settle();
  // The first three gave up and made room; the fourth has only just started.
  expect(ask('w0')).toBeNull();
  expect(started).toContain('w3');
  expect(ask('w3')).toBeUndefined();
});

describe.each([24, 84, 200])('%i pictures flicked past, all still mounted', (n) => {
  const all = names('p', n);
  const last = all.slice(-4);
  const early = all.slice(4, 8);
  it.each([
    ['the ones it stopped on', last],
    ['earlier ones scrolled back to', early],
  ])('brings %s first', async (_, onScreen) => {
    const draw = (near: string[]) => all.forEach((k) => ask(k, near.includes(k)));
    // One draw per screenful on the way, then the stop, or the way back.
    for (let i = 0; i < n; i += 4) {
      all.slice(0, i + 4).forEach((k, j) => ask(k, j >= i));
      await settle();
    }
    draw(onScreen);
    await settle();
    const finished: string[] = [];
    while (finished.length < started.length && finished.length < 2 * n) {
      const next = started[finished.length];
      await arrive(next);
      finished.push(next);
      // Every picture still mounted is drawn again at each arrival, and asks again.
      draw(onScreen);
      await settle();
    }
    // The three already under way finish first.
    expect(finished.slice(3, 7).sort()).toEqual([...onScreen].sort());
    expect(started).toHaveLength(n);
    expect(new Set(started).size).toBe(n);
  });
});
