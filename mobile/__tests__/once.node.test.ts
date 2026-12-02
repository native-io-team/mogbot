/**
 * Issue 116: a Deny that never settles blocked its card. The guard only freed
 * when the call settled, so a request with no answer held every later tap.
 * A bounded guard frees after its bound; the call itself runs on. Callers
 * that never opted in keep the old exclusive hold.
 */

import { inFlight } from '../src/lib/once';

const never = () => new Promise<never>(() => {});

describe('inFlight', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('frees a bounded guard when the call never settles, so the next tap runs', async () => {
    const guard = inFlight(1000);
    void guard(never);
    expect(await guard(async () => 'blocked')).toBeUndefined();
    jest.advanceTimersByTime(1000);
    await expect(guard(async () => 'next')).resolves.toBe('next');
  });

  it('keeps an unbounded guard held while the call is open', async () => {
    const guard = inFlight();
    void guard(never);
    jest.advanceTimersByTime(60 * 60 * 1000);
    await expect(guard(async () => 'next')).resolves.toBeUndefined();
  });

  it('frees a bounded guard once the call settles early, as before', async () => {
    const guard = inFlight(1000);
    await expect(guard(async () => 'first')).resolves.toBe('first');
    await expect(guard(async () => 'second')).resolves.toBe('second');
  });

  it('a call that settles late does not free a newer call holding the guard', async () => {
    const guard = inFlight(1000);
    let finishFirst: () => void = () => {};
    void guard(() => new Promise<void>((done) => (finishFirst = done)));
    jest.advanceTimersByTime(1000);
    void guard(never);
    finishFirst();
    await Promise.resolve();
    await Promise.resolve();
    expect(await guard(async () => 'third')).toBeUndefined();
  });

  it('passes a rejection from a call that settles inside the bound', async () => {
    const guard = inFlight(1000);
    await expect(
      guard(async () => {
        throw new Error('refused');
      })
    ).rejects.toThrow('refused');
    await expect(guard(async () => 'after')).resolves.toBe('after');
  });
});
