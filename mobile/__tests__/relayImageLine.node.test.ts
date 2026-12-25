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

const ask = (key: string) =>
  images.relayImage(key, () => {
    started.push(key);
    return new Promise<string>((done) => land.set(key, done));
  });
const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
const arrive = async (key: string) => {
  land.get(key)!(`file:///${key}`);
  await settle();
};
const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

it('fetches three at once and starts another as each lands', async () => {
  names('a', 10).forEach(ask);
  expect(started).toEqual(['a0', 'a1', 'a2']);
  expect(images.relayImagesComing()).toBe(10);
  await arrive('a1');
  expect(started).toEqual(['a0', 'a1', 'a2', 'a3']);
  expect(ask('a1')).toBe('file:///a1');
});

it('takes the newest draw first, top to bottom', async () => {
  names('old', 8).forEach(ask);
  await settle();
  names('new', 3).forEach(ask);
  for (const k of ['old0', 'old1', 'old2']) await arrive(k);
  expect(started.slice(3)).toEqual(['new0', 'new1', 'new2']);
});

it('drops the oldest from a long line, and fetches one that is asked for again', async () => {
  const all = names('p', images.RELAY_IMAGES_AT_ONCE + images.RELAY_IMAGES_IN_LINE + 5);
  all.forEach(ask);
  expect(images.relayImagesComing()).toBe(
    images.RELAY_IMAGES_AT_ONCE + images.RELAY_IMAGES_IN_LINE
  );
  await settle();
  expect(ask('p3')).toBeUndefined();
  // After the ones in line, never before them; and still drawn, it does come.
  const order: string[] = [];
  while (!started.includes('p3') && order.length < 60) {
    const next = started[order.length];
    await arrive(next);
    order.push(next);
    ask('p3');
  }
  expect(order.length).toBeGreaterThanOrEqual(images.RELAY_IMAGES_IN_LINE);
});

it('counts the wait for an answer from the fetch, not from joining the line', async () => {
  names('w', 4).forEach(ask);
  jest.advanceTimersByTime(images.RELAY_IMAGE_GIVE_UP_MS);
  await settle();
  // The first three gave up and made room; the fourth has only just started.
  expect(ask('w0')).toBeNull();
  expect(started).toContain('w3');
  expect(ask('w3')).toBeUndefined();
});

it('brings what is on screen before the many scrolled past and still mounted', async () => {
  const past = names('past', 80);
  const shown = names('shown', 4);
  past.forEach(ask);
  await settle();
  shown.forEach(ask);
  await settle();
  const finished: string[] = [];
  while (finished.length < started.length && finished.length < 200) {
    const next = started[finished.length];
    await arrive(next);
    finished.push(next);
    // Every picture still mounted is drawn again at each arrival, and asks again.
    [...past, ...shown].forEach(ask);
    await settle();
  }
  // The three already under way finish first.
  expect(finished.slice(3, 7)).toEqual(shown);
  expect(new Set(started).size).toBe(84);
  expect(started).toHaveLength(84);
});
