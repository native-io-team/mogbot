/**
 * Dictation: on the phone's own recognizer when it can be, words streaming
 * into the draft after what was typed, Stop keeps them to edit, Send keeps
 * exactly what's on screen and stops at once, × puts the draft back, and
 * never a send of its own. The state machine is walked on its own (idle → starting
 * → listening → stopping → idle, and every way out), then the hook against a
 * fake recognizer with the native module's shape (expo-speech-recognition).
 */

import { act, renderHook } from '@testing-library/react-native';
import {
  AUTO_STOP_SILENCE_MS,
  DICTATION_IDLE,
  HINT_AGAIN_MS,
  HOLD_CANCEL_DISTANCE,
  NOTHING_HEARD_MS,
  RECORDING,
  TIDY_IDLE,
  TIDY_SEND_WAIT_MS,
  UNDO_TIDY_MS,
  dictationDisplay,
  dictationHint,
  dictationReducer,
  dictationSupport,
  draftText,
  fallsBackToServer,
  holdEnds,
  joinDictation,
  listeningNote,
  problemCopy,
  problemFromError,
  sendsOnRelease,
  silenceStops,
  stablePrefix,
  tidiedDraft,
  tidyReducer,
  useDictation,
  useDictationHint,
  type DictationEvent,
  type DictationState,
  type TidyAnswer,
  type TidyState,
} from '../src/lib/dictation';

type Listener = (e: never) => void;

function fakeRecognizer({
  onDevice = true,
  granted = true,
  available = true,
  // The phone's model isn't there: on-device starts, then fails, as on the simulator.
  onDeviceFails = false,
} = {}) {
  const listeners = new Map<string, Set<Listener>>();
  const fire = (name: string, e: unknown = null) =>
    listeners.get(name)?.forEach((l) => (l as (e: unknown) => void)(e));
  const r = {
    started: [] as Record<string, unknown>[],
    supportsOnDeviceRecognition: () => onDevice,
    isRecognitionAvailable: () => available,
    requestPermissionsAsync: jest.fn(() => Promise.resolve({ granted })),
    start: jest.fn((options: Record<string, unknown>) => {
      r.started.push(options);
      fire('start');
      if (onDeviceFails && options.requiresOnDeviceRecognition) {
        fire('error', { error: 'audio-capture', message: 'Failed to initialize recognizer' });
        fire('end');
      }
    }),
    stop: jest.fn(() => fire('end')),
    abort: jest.fn(() => fire('end')),
    addListener: (name: string, l: Listener) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(l);
      return { remove: () => listeners.get(name)!.delete(l) };
    },
    fire,
  };
  return r;
}

type Fake = ReturnType<typeof fakeRecognizer>;

async function setup(r: Fake | null, typed = '', clock = { t: 1000 }) {
  let draft = typed;
  const levels: number[] = [];
  const hook = await renderHook(() =>
    useDictation({
      getDraft: () => draft,
      setDraft: (t) => (draft = t),
      vocabulary: ['Chief of Staff', 'Inbox'],
      onLevel: (l) => levels.push(l),
      recognizer: r as never,
      now: () => clock.t,
    })
  );
  return { hook, draft: () => draft, levels, clock };
}

const run = (events: DictationEvent[], from: DictationState = DICTATION_IDLE) =>
  events.reduce(dictationReducer, from);

describe('the state machine', () => {
  it('goes idle → starting → listening → stopping → idle, keeping what it heard', () => {
    let s = run([{ type: 'request', draft: 'Ask Inbox' }]);
    expect(s.phase).toBe('starting');
    s = run([{ type: 'began' }], s);
    expect(s.phase).toBe('listening');
    s = run([{ type: 'result', transcript: 'to archive', isFinal: false }], s);
    expect(draftText(s)).toBe('Ask Inbox to archive');
    s = run([{ type: 'stop' }], s);
    expect(s.phase).toBe('stopping');
    // The last words still arrive while it stops.
    s = run([{ type: 'result', transcript: 'to archive receipts.', isFinal: true }], s);
    s = run([{ type: 'end' }], s);
    expect(s).toMatchObject({ phase: 'idle', outcome: 'done', problem: null });
    expect(draftText(s)).toBe('Ask Inbox to archive receipts.');
  });

  it('puts the draft back on ×, whatever it had heard', () => {
    const s = run([
      { type: 'request', draft: 'Typed' },
      { type: 'began' },
      { type: 'result', transcript: 'spoken words', isFinal: true },
      { type: 'result', transcript: 'more', isFinal: false },
      { type: 'cancel' },
    ]);
    expect(s).toMatchObject({ phase: 'idle', outcome: 'cancelled' });
    expect(draftText(s)).toBe('Typed');
    // And the recognizer's own end after the abort changes nothing.
    expect(run([{ type: 'end' }, { type: 'result', transcript: 'x', isFinal: true }], s)).toBe(s);
  });

  it('drops what is on its way once the draft is sent, and leaves the draft alone', () => {
    const s = run([
      { type: 'request', draft: '' },
      { type: 'began' },
      { type: 'result', transcript: 'hi', isFinal: false },
      { type: 'drop' },
    ]);
    expect(s).toMatchObject({ phase: 'idle', outcome: 'sent' });
    expect(run([{ type: 'result', transcript: 'late', isFinal: true }], s)).toBe(s);
  });

  it('on Send keeps exactly the words on screen, the partial too, and takes nothing after', () => {
    const s = run([
      { type: 'request', draft: 'Typed' },
      { type: 'began' },
      { type: 'result', transcript: 'and said', isFinal: true },
      { type: 'result', transcript: 'this too', isFinal: false },
      { type: 'send' },
    ]);
    expect(s).toMatchObject({ phase: 'idle', outcome: 'sent', problem: null });
    expect(draftText(s)).toBe('Typed and said this too');
    // The recognizer's last words after the abort change nothing.
    expect(
      run(
        [
          { type: 'result', transcript: 'late', isFinal: true },
          { type: 'error', code: 'aborted' },
          { type: 'end' },
        ],
        s
      )
    ).toBe(s);
    // Send does nothing when nothing is listening.
    expect(run([{ type: 'send' }])).toBe(DICTATION_IDLE);
  });

  it('treats the silence after speech as Stop: the words stay to edit, nothing is sent', () => {
    const s = run([
      { type: 'request', draft: '' },
      { type: 'began' },
      { type: 'result', transcript: 'draft the email', isFinal: false },
      // What the silence timer applies.
      { type: 'stop' },
      { type: 'end' },
    ]);
    expect(s).toMatchObject({ phase: 'idle', outcome: 'done' });
    expect(draftText(s)).toBe('draft the email');
  });

  it('ends on an error with a problem, keeping the words that were on screen', () => {
    const s = run([
      { type: 'request', draft: '' },
      { type: 'began' },
      { type: 'result', transcript: 'half a', isFinal: false },
      { type: 'error', code: 'network' },
    ]);
    expect(s).toMatchObject({ phase: 'idle', outcome: 'error', problem: 'network' });
    expect(draftText(s)).toBe('half a');
  });

  it('ignores an abort’s own error, and silence after speech', () => {
    const listening = run([
      { type: 'request', draft: '' },
      { type: 'began' },
      { type: 'result', transcript: 'yes', isFinal: false },
    ]);
    expect(run([{ type: 'error', code: 'aborted' }], listening)).toBe(listening);
    expect(run([{ type: 'error', code: 'no-speech' }], listening)).toBe(listening);
  });

  it('says it caught nothing when it heard nothing', () => {
    const s = run([
      { type: 'request', draft: 'x' },
      { type: 'began' },
      { type: 'stop' },
      { type: 'end' },
    ]);
    expect(s).toMatchObject({ phase: 'idle', outcome: 'done', problem: 'nothing-heard' });
    expect(draftText(s)).toBe('x');
  });

  it('refuses without permission, and a second tap while it listens does nothing', () => {
    const refused = run([
      { type: 'request', draft: '' },
      { type: 'refused', problem: 'permission' },
    ]);
    expect(refused).toMatchObject({ phase: 'idle', problem: 'permission' });
    const listening = run([{ type: 'request', draft: 'a' }, { type: 'began' }]);
    expect(run([{ type: 'request', draft: 'b' }], listening)).toBe(listening);
    // A new start clears the last problem.
    expect(run([{ type: 'request', draft: '' }], refused).problem).toBeNull();
  });

  it('can be told Stop before the recognizer has started', () => {
    const s = run([{ type: 'request', draft: '' }, { type: 'stop' }]);
    expect(s.phase).toBe('stopping');
    // `began` no longer moves it on: the hook stops the recognizer instead.
    expect(run([{ type: 'began' }], s).phase).toBe('stopping');
  });
});

describe('the words in the field', () => {
  it('joins what you say after what you typed', () => {
    expect(joinDictation('', ' hello ')).toBe('hello');
    expect(joinDictation('Tell Inbox', 'to archive')).toBe('Tell Inbox to archive');
    expect(joinDictation('Line ', 'two')).toBe('Line two');
    expect(joinDictation('kept', '  ')).toBe('kept');
  });

  it('settles the words a partial shares with the last, never its last word', () => {
    expect(stablePrefix('', 'can you')).toBe(0);
    expect(stablePrefix('can you', 'can you draft')).toBe('can you '.length);
    expect(stablePrefix('can you draft', 'can you draft')).toBe('can you '.length);
    // A revision un-settles from where it changed.
    expect(stablePrefix('can you draft the', 'Can you draft the')).toBe(0);
    expect(stablePrefix('send it to', 'send it two me')).toBe('send it '.length);
  });

  it('splits the draft into settled and still-deciding, which together are the draft', () => {
    let s = run([
      { type: 'request', draft: 'Ask' },
      { type: 'began' },
      { type: 'result', transcript: 'Inbox to', isFinal: false },
    ]);
    expect(dictationDisplay(s)).toEqual({ settled: 'Ask ', deciding: 'Inbox to' });
    s = run([{ type: 'result', transcript: 'Inbox to archive', isFinal: false }], s);
    expect(dictationDisplay(s)).toEqual({ settled: 'Ask Inbox to ', deciding: 'archive' });
    s = run([{ type: 'result', transcript: 'Inbox to archive.', isFinal: true }], s);
    expect(dictationDisplay(s)).toEqual({ settled: 'Ask Inbox to archive.', deciding: '' });
    const { settled, deciding } = dictationDisplay(s);
    expect(settled + deciding).toBe(draftText(s));
  });
});

describe('what the phone can do', () => {
  it('is off without the native module (Expo Go), pointing at the keyboard', () => {
    expect(dictationSupport(null)).toBe('no-module');
    expect(dictationHint('no-module')).toMatch(/keyboard/);
  });

  it('prefers the phone, and otherwise says where the words go', () => {
    expect(dictationSupport(fakeRecognizer() as never)).toBe('on-device');
    expect(dictationSupport(fakeRecognizer({ onDevice: false }) as never)).toBe('server');
    expect(dictationSupport(fakeRecognizer({ available: false }) as never)).toBe('unavailable');
    expect(listeningNote('on-device')).toBeNull();
    expect(listeningNote('server', 'ios')).toMatch(/Apple/);
    expect(listeningNote('server', 'ios')).toMatch(/Apple, off this phone/);
    // Android's service is whichever the phone has: nobody is named.
    expect(listeningNote('server', 'android')).toBe('Recognised off this phone');
  });

  it('treats Android before 13 as off the phone, whatever the module says', () => {
    const r = fakeRecognizer();
    expect(dictationSupport(r as never, { OS: 'android', Version: 32 })).toBe('server');
    expect(dictationSupport(r as never, { OS: 'android', Version: 33 })).toBe('on-device');
    expect(dictationSupport(r as never, { OS: 'ios', Version: '17.0' })).toBe('on-device');
  });

  it('gives every problem plain words, and a fix where there is one', () => {
    expect(problemFromError('not-allowed', false)).toBe('permission');
    expect(problemFromError('network', true)).toBe('network');
    expect(problemFromError('busy', false)).toBe('busy');
    expect(problemFromError('interrupted', true)).toBe('interrupted');
    expect(problemFromError('audio-capture', true)).toBe('microphone');
    expect(problemFromError('aborted', false)).toBeNull();
    expect(problemFromError('no-speech', true)).toBeNull();
    expect(problemFromError('no-speech', false)).toBe('nothing-heard');
    expect(problemFromError('something new', false)).toBe('failed');
    expect(problemCopy('permission').fix).toBe('settings');
    expect(problemCopy('network').text).toMatch(/Wi-Fi/);
    expect(problemCopy('busy').fix).toBe('retry');
  });
});

describe('silence', () => {
  it('stops a few seconds after your voice, and gives up sooner on nothing', () => {
    const at = { startedAt: 0, lastVoiceAt: 1000 };
    expect(silenceStops({ ...at, now: 1000 + AUTO_STOP_SILENCE_MS - 1, heard: true })).toBe(false);
    expect(silenceStops({ ...at, now: 1000 + AUTO_STOP_SILENCE_MS, heard: true })).toBe(true);
    expect(
      silenceStops({ startedAt: 0, lastVoiceAt: 0, now: NOTHING_HEARD_MS - 1, heard: false })
    ).toBe(false);
    expect(
      silenceStops({ startedAt: 0, lastVoiceAt: 0, now: NOTHING_HEARD_MS, heard: false })
    ).toBe(true);
  });
});

describe('the hook', () => {
  it('listens on the device, streams words into the draft, Stop keeps them, and never sends', async () => {
    const r = fakeRecognizer();
    const { hook, draft } = await setup(r, 'Ask Inbox');
    await act(async () => {
      await hook.result.current.start();
    });
    expect(r.started[0]).toMatchObject({
      requiresOnDeviceRecognition: true,
      interimResults: true,
      contextualStrings: ['Chief of Staff', 'Inbox'],
      volumeChangeEventOptions: { enabled: true },
    });
    expect(hook.result.current.phase).toBe('listening');
    await act(() => r.fire('result', { isFinal: false, results: [{ transcript: 'to' }] }));
    expect(draft()).toBe('Ask Inbox to');
    await act(() =>
      r.fire('result', { isFinal: true, results: [{ transcript: 'to archive receipts' }] })
    );
    await act(() => r.fire('result', { isFinal: false, results: [{ transcript: 'today' }] }));
    expect(draft()).toBe('Ask Inbox to archive receipts today');
    await act(() => hook.result.current.stop());
    expect(r.stop).toHaveBeenCalled();
    expect(hook.result.current.phase).toBe('idle');
    expect(hook.result.current.outcome).toBe('done');
    expect(draft()).toBe('Ask Inbox to archive receipts today');
  });

  it('never asks the phone what it can do while drawing, only when the mic is pressed', async () => {
    const r = fakeRecognizer();
    const available = jest.spyOn(
      r as unknown as { isRecognitionAvailable(): boolean },
      'isRecognitionAvailable'
    );
    const onDevice = jest.spyOn(
      r as unknown as { supportsOnDeviceRecognition(): boolean },
      'supportsOnDeviceRecognition'
    );
    const { hook } = await setup(r);
    // Each answer waits on the system's speech service, and the box draws on every keystroke.
    expect(available).not.toHaveBeenCalled();
    expect(onDevice).not.toHaveBeenCalled();
    await act(async () => {
      await hook.result.current.start();
    });
    expect(available).toHaveBeenCalled();
  });

  it('Talk asks as it opens and before it listens, and again while it can’t, never per draw', async () => {
    jest.useFakeTimers();
    try {
      let can: 'on-device' | 'unavailable' = 'on-device';
      const support = jest.fn(() => can);
      const hook = await renderHook(
        ({ about }: { about: boolean }) => useDictationHint(support, about),
        { initialProps: { about: true } }
      );
      expect(hook.result.current).toBeNull();
      await hook.rerender({ about: true });
      await hook.rerender({ about: true });
      expect(support).toHaveBeenCalledTimes(1);
      await hook.rerender({ about: false });
      can = 'unavailable';
      await hook.rerender({ about: true });
      await act(async () => {
        jest.advanceTimersByTime(0);
      });
      expect(hook.result.current).toMatch(/isn’t available/);
      expect(support).toHaveBeenCalledTimes(2);
      // Back by itself once the phone can, and then no more asking.
      can = 'on-device';
      await act(async () => {
        jest.advanceTimersByTime(HINT_AGAIN_MS);
      });
      expect(hook.result.current).toBeNull();
      expect(support).toHaveBeenCalledTimes(3);
      await act(async () => {
        jest.advanceTimersByTime(HINT_AGAIN_MS * 5);
      });
      expect(support).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('falls back to the platform’s recognizer when the phone can’t, and says so', async () => {
    const r = fakeRecognizer({ onDevice: false });
    const { hook } = await setup(r);
    expect(hook.result.current.support()).toBe('server');
    await act(async () => {
      expect(await hook.result.current.start()).toBe(true);
    });
    expect(r.started[0]).toMatchObject({ requiresOnDeviceRecognition: false });
  });

  it('tries the platform’s recognizer once when the phone’s can’t start, on the same clock', async () => {
    const r = fakeRecognizer({ onDeviceFails: true });
    const { hook, draft } = await setup(r);
    await act(async () => {
      await hook.result.current.start();
    });
    expect(r.started.map((o) => o.requiresOnDeviceRecognition)).toEqual([true, false]);
    expect(hook.result.current.phase).toBe('listening');
    expect(hook.result.current.via).toBe('server');
    expect(hook.result.current.problem).toBeNull();
    await act(() => r.fire('result', { isFinal: false, results: [{ transcript: 'hello' }] }));
    expect(draft()).toBe('hello');
  });

  it('shows the error when the platform’s recognizer fails too, rather than loop', async () => {
    const r = fakeRecognizer({ onDeviceFails: true });
    const { hook } = await setup(r);
    await act(async () => {
      await hook.result.current.start();
    });
    await act(() => r.fire('error', { error: 'audio-capture', message: '' }));
    await act(() => r.fire('end'));
    expect(r.start).toHaveBeenCalledTimes(2);
    expect(hook.result.current.problem).toBe('microphone');
    expect(fallsBackToServer('audio-capture', 'on-device', true)).toBe(false);
    expect(fallsBackToServer('network', 'on-device', false)).toBe(false);
  });

  it('× puts back what was typed', async () => {
    const r = fakeRecognizer();
    const { hook, draft } = await setup(r, 'Typed');
    await act(async () => {
      await hook.result.current.start();
    });
    await act(() => r.fire('result', { isFinal: false, results: [{ transcript: 'oops' }] }));
    expect(draft()).toBe('Typed oops');
    await act(() => hook.result.current.cancel());
    expect(r.abort).toHaveBeenCalled();
    expect(draft()).toBe('Typed');
    expect(hook.result.current.outcome).toBe('cancelled');
  });

  it('Send keeps what is on screen, aborts the recognizer, and takes no late words', async () => {
    const r = fakeRecognizer();
    const { hook, draft } = await setup(r, 'Ask Inbox');
    await act(async () => {
      await hook.result.current.start();
    });
    await act(() => r.fire('result', { isFinal: false, results: [{ transcript: 'to archive' }] }));
    await act(() => hook.result.current.send());
    expect(r.abort).toHaveBeenCalled();
    expect(r.stop).not.toHaveBeenCalled();
    expect(hook.result.current).toMatchObject({ phase: 'idle', outcome: 'sent', problem: null });
    // The draft the composer sends is the one that was on screen.
    expect(draft()).toBe('Ask Inbox to archive');
    await act(() => r.fire('result', { isFinal: true, results: [{ transcript: 'late' }] }));
    expect(draft()).toBe('Ask Inbox to archive');
  });

  it('drops words still on their way once the draft is sent', async () => {
    const r = fakeRecognizer();
    const { hook, draft } = await setup(r);
    await act(async () => {
      await hook.result.current.start();
    });
    await act(() => r.fire('result', { isFinal: false, results: [{ transcript: 'hello' }] }));
    // The composer took the draft and emptied it.
    await act(() => hook.result.current.drop());
    await act(() => r.fire('result', { isFinal: true, results: [{ transcript: 'late' }] }));
    expect(draft()).toBe('hello');
    expect(r.abort).toHaveBeenCalled();
  });

  it('passes the voice level on, and rests it at 0 when it stops', async () => {
    const r = fakeRecognizer();
    const { hook, levels } = await setup(r);
    await act(async () => {
      await hook.result.current.start();
    });
    await act(() => r.fire('volumechange', { value: 8 }));
    await act(() => r.fire('volumechange', { value: -2 }));
    expect(levels[0]).toBeGreaterThan(0.5);
    expect(levels[1]).toBe(0);
    await act(() => hook.result.current.stop());
    expect(levels.at(-1)).toBe(0);
  });

  it('stops by itself after the silence that follows speech', async () => {
    jest.useFakeTimers();
    try {
      const r = fakeRecognizer();
      const clock = { t: 1000 };
      const { hook } = await setup(r, '', clock);
      await act(async () => {
        await hook.result.current.start();
      });
      await act(() => r.fire('result', { isFinal: false, results: [{ transcript: 'one' }] }));
      clock.t += AUTO_STOP_SILENCE_MS - 500;
      await act(() => jest.advanceTimersByTime(300));
      expect(hook.result.current.phase).toBe('listening');
      clock.t += 600;
      await act(() => jest.advanceTimersByTime(300));
      expect(r.stop).toHaveBeenCalled();
      expect(hook.result.current.phase).toBe('idle');
      expect(hook.result.current.outcome).toBe('done');
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows a problem instead of a dead mic, and starts again after', async () => {
    const r = fakeRecognizer();
    const { hook } = await setup(r);
    await act(async () => {
      await hook.result.current.start();
    });
    await act(() => r.fire('error', { error: 'busy', message: '' }));
    await act(() => r.fire('end'));
    expect(hook.result.current.phase).toBe('idle');
    expect(hook.result.current.problem).toBe('busy');
    await act(async () => {
      expect(await hook.result.current.start()).toBe(true);
    });
    expect(hook.result.current.phase).toBe('listening');
    expect(hook.result.current.problem).toBeNull();
  });

  it('says what it needs when permission is refused', async () => {
    const r = fakeRecognizer({ granted: false });
    const { hook } = await setup(r);
    await act(async () => {
      await hook.result.current.start();
    });
    expect(r.start).not.toHaveBeenCalled();
    expect(hook.result.current.problem).toBe('permission');
    expect(problemCopy('permission').fix).toBe('settings');
  });

  it('does nothing without a recognizer', async () => {
    const { hook } = await setup(null);
    await act(async () => {
      expect(await hook.result.current.start()).toBe(false);
    });
    expect(hook.result.current.phase).toBe('idle');
  });
});

describe('holding the mic (a voice message)', () => {
  it('sends what it heard once you let go and its last words are in', () => {
    let s = run([
      { type: 'request', draft: '', held: true },
      { type: 'began' },
      { type: 'result', transcript: 'book the', isFinal: false },
    ]);
    expect(s.held).toBe(true);
    expect(sendsOnRelease(s)).toBe(false);
    s = run([{ type: 'release' }], s);
    expect(s).toMatchObject({ phase: 'stopping', released: true });
    expect(sendsOnRelease(s)).toBe(false);
    s = run([{ type: 'result', transcript: 'book the flight', isFinal: true }, { type: 'end' }], s);
    expect(draftText(s)).toBe('book the flight');
    expect(sendsOnRelease(s)).toBe(true);
  });

  it('never sends a tap’s dictation, nothing heard, an error, or a hold slid away', () => {
    const tap = run([
      { type: 'request', draft: '' },
      { type: 'began' },
      { type: 'result', transcript: 'hi', isFinal: true },
      { type: 'release' },
      { type: 'stop' },
      { type: 'end' },
    ]);
    expect(sendsOnRelease(tap)).toBe(false);
    const silent = run([
      { type: 'request', draft: 'typed', held: true },
      { type: 'began' },
      { type: 'release' },
      { type: 'end' },
    ]);
    expect(silent.problem).toBe('nothing-heard');
    expect(sendsOnRelease(silent)).toBe(false);
    const failed = run([
      { type: 'request', draft: '', held: true },
      { type: 'began' },
      { type: 'result', transcript: 'half a', isFinal: false },
      { type: 'error', code: 'network' },
      { type: 'release' },
    ]);
    expect(draftText(failed)).toBe('half a');
    expect(sendsOnRelease(failed)).toBe(false);
    const slid = run([
      { type: 'request', draft: 'typed', held: true },
      { type: 'began' },
      { type: 'result', transcript: 'oops', isFinal: true },
      { type: 'cancel' },
    ]);
    expect(draftText(slid)).toBe('typed');
    expect(sendsOnRelease(slid)).toBe(false);
  });

  it('sends on letting go when the recognizer had already ended by itself', () => {
    let s = run([
      { type: 'request', draft: '', held: true },
      { type: 'began' },
      { type: 'result', transcript: 'a long thought', isFinal: true },
      { type: 'end' },
    ]);
    // Still held: nothing goes yet.
    expect(sendsOnRelease(s)).toBe(false);
    s = run([{ type: 'release' }], s);
    expect(sendsOnRelease(s)).toBe(true);
    // A second release changes nothing.
    expect(run([{ type: 'release' }], s)).toBe(s);
  });

  it('tells a let-go on the mic from a slide away', () => {
    expect(holdEnds({ x: 100, y: 100 }, { x: 110, y: 95 })).toBe('send');
    expect(holdEnds({ x: 100, y: 100 }, { x: 100 - HOLD_CANCEL_DISTANCE - 1, y: 100 })).toBe(
      'cancel'
    );
    expect(holdEnds({ x: 100, y: 100 }, { x: 100, y: 100 - HOLD_CANCEL_DISTANCE - 1 })).toBe(
      'cancel'
    );
  });

  it('isn’t stopped by a pause while held, but still gives up on nothing', () => {
    const at = { startedAt: 0, lastVoiceAt: 0 };
    expect(silenceStops({ ...at, now: 60_000, heard: true, holding: true })).toBe(false);
    expect(silenceStops({ ...at, now: NOTHING_HEARD_MS, heard: false, holding: true })).toBe(true);
  });

  it('the hook: hold listens, release stops the recognizer, then the draft is ready to send', async () => {
    const r = fakeRecognizer();
    // The fake's stop ends at once; hold the end back so the last words can land first.
    r.stop.mockImplementation(() => undefined);
    const { hook, draft } = await setup(r, '');
    await act(async () => {
      await hook.result.current.start({ held: true });
    });
    expect(hook.result.current.state.held).toBe(true);
    await act(() => r.fire('result', { isFinal: false, results: [{ transcript: 'call mum' }] }));
    await act(() => hook.result.current.release());
    expect(r.stop).toHaveBeenCalled();
    expect(sendsOnRelease(hook.result.current.state)).toBe(false);
    await act(() =>
      r.fire('result', { isFinal: true, results: [{ transcript: 'call mum back' }] })
    );
    await act(() => r.fire('end'));
    expect(draft()).toBe('call mum back');
    expect(sendsOnRelease(hook.result.current.state)).toBe(true);
  });

  it('keeps the audio only when asked, small enough to send, and hands it over once', async () => {
    const r = fakeRecognizer();
    const { hook } = await setup(r, '');
    // A tap, or a hold without "Attach the recording": nothing written to a file.
    await act(async () => {
      await hook.result.current.start({ held: true });
    });
    expect(r.started[0].recordingOptions).toBeUndefined();
    await act(() => r.fire('audioend', { uri: 'file:///not-asked.wav', timestamp: 1 }));
    await act(() => hook.result.current.cancel());
    expect(hook.result.current.takeRecording()).toBeNull();

    await act(async () => {
      await hook.result.current.start({ held: true, record: true });
    });
    expect(r.started[1].recordingOptions).toEqual(RECORDING);
    await act(() => r.fire('result', { isFinal: true, results: [{ transcript: 'hello' }] }));
    await act(() => r.fire('audioend', { uri: 'file:///voice.wav', timestamp: 2 }));
    await act(() => hook.result.current.release());
    expect(sendsOnRelease(hook.result.current.state)).toBe(true);
    expect(hook.result.current.takeRecording()).toBe('file:///voice.wav');
    expect(hook.result.current.takeRecording()).toBeNull();
  });
});

describe('the computer’s better words (the reducer)', () => {
  const begun = (sendAfter = false): TidyState =>
    tidyReducer(TIDY_IDLE, {
      type: 'begin',
      id: 1,
      original: 'Typed',
      shown: 'Typed ask pria about acme',
      sendAfter,
    }).state;
  const better: TidyAnswer = {
    text: 'ask Priya about Acme',
    raw: 'ask pria about acme',
  };

  it('replaces only the dictated part, after what was typed, with Undo', () => {
    const step = tidyReducer(begun(), {
      type: 'answer',
      id: 1,
      answer: better,
      draft: 'Typed ask pria about acme',
    });
    expect(step.draft).toBe('Typed ask Priya about Acme');
    expect(step.send).toBe(false);
    expect(step.state.phase).toBe('idle');
    expect(step.state.undo).toEqual({
      before: 'Typed ask pria about acme',
      after: 'Typed ask Priya about Acme',
    });
    const undone = tidyReducer(step.state, { type: 'undo', draft: 'Typed ask Priya about Acme' });
    expect(undone.draft).toBe('Typed ask pria about acme');
    expect(undone.state.undo).toBeNull();
  });

  it('never writes over what was typed meanwhile, and Undo never over a changed draft', () => {
    const step = tidyReducer(begun(), {
      type: 'answer',
      id: 1,
      answer: better,
      draft: 'Typed ask pria about acme, thanks',
    });
    expect(step.draft).toBeUndefined();
    expect(step.state).toMatchObject({ phase: 'idle', undo: null });
    const after = tidyReducer(begun(), {
      type: 'answer',
      id: 1,
      answer: better,
      draft: 'Typed ask pria about acme',
    });
    expect(
      tidyReducer(after.state, { type: 'undo', draft: 'Something else' }).draft
    ).toBeUndefined();
  });

  it('keeps the draft on a failure, an empty answer, or the same words', () => {
    for (const answer of [null, { text: null }, { text: '  ' }, { text: 'ask pria about acme' }]) {
      const step = tidyReducer(begun(), {
        type: 'answer',
        id: 1,
        answer,
        draft: 'Typed ask pria about acme',
      });
      expect(step.draft).toBeUndefined();
      expect(step.state.phase).toBe('idle');
    }
  });

  it('Send waits for the better words, then sends them', () => {
    let s = begun();
    s = tidyReducer(s, { type: 'sendAfter' }).state;
    expect(s.sendAfter).toBe(true);
    const step = tidyReducer(s, {
      type: 'answer',
      id: 1,
      answer: better,
      draft: 'Typed ask pria about acme',
    });
    expect(step).toMatchObject({ draft: 'Typed ask Priya about Acme', send: true });
  });

  it('a wait that runs out sends what is on screen, and the late answer is ignored', () => {
    const out = tidyReducer(begun(true), { type: 'timeout', id: 1 });
    expect(out.send).toBe(true);
    expect(out.draft).toBeUndefined();
    const late = tidyReducer(out.state, {
      type: 'answer',
      id: 1,
      answer: better,
      draft: 'Typed ask pria about acme',
    });
    expect(late.draft).toBeUndefined();
    expect(late.send).toBeUndefined();
  });

  it('× drops the wait and anything still on its way; an old session’s answer is ignored', () => {
    const cancelled = tidyReducer(begun(true), { type: 'cancel' }).state;
    expect(cancelled.phase).toBe('idle');
    const late = tidyReducer(cancelled, {
      type: 'answer',
      id: 1,
      answer: better,
      draft: 'Typed ask pria about acme',
    });
    expect(late).toEqual({ state: cancelled });
    const other = tidyReducer(begun(), {
      type: 'answer',
      id: 7,
      answer: better,
      draft: 'Typed ask pria about acme',
    });
    expect(other.draft).toBeUndefined();
  });

  it('with nothing typed and no live words, Undo puts back the computer’s own words', () => {
    expect(
      tidiedDraft({ original: '', shown: '' }, '', { text: 'Hi Priya', raw: 'hi pria' })
    ).toEqual({ draft: 'Hi Priya', undo: { before: 'hi pria', after: 'Hi Priya' } });
  });
});

describe('the computer’s better words (the hook)', () => {
  async function withImprove(
    r: Fake,
    improve: ((uri: string) => Promise<TidyAnswer | null>) | null,
    typed = ''
  ) {
    let draft = typed;
    const discarded: string[] = [];
    const hook = await renderHook(() =>
      useDictation({
        getDraft: () => draft,
        setDraft: (t) => (draft = t),
        vocabulary: [],
        improve,
        discard: (uri) => discarded.push(uri),
        recognizer: r as never,
      })
    );
    return {
      hook,
      draft: () => draft,
      type: (t: string) => (draft = t),
      discarded,
    };
  }
  function deferred() {
    let resolve!: (a: TidyAnswer | null) => void;
    const promise = new Promise<TidyAnswer | null>((r) => (resolve = r));
    return { promise, resolve };
  }
  const say = async (r: Fake, words: string) => {
    await act(() => r.fire('result', { isFinal: false, results: [{ transcript: words }] }));
    await act(() => r.fire('audioend', { uri: 'file:///cache/dictation.wav', timestamp: 1 }));
  };

  it('keeps every session’s audio, and replaces the dictated words once the computer answers', async () => {
    const r = fakeRecognizer();
    const answer = deferred();
    const improve = jest.fn(() => answer.promise);
    const { hook, draft, discarded } = await withImprove(r, improve, 'Typed');
    await act(async () => {
      await hook.result.current.start();
    });
    expect(r.started[0].recordingOptions).toEqual(RECORDING);
    await say(r, 'ask pria about acme');
    await act(() => hook.result.current.stop());
    expect(improve).toHaveBeenCalledWith('file:///cache/dictation.wav');
    expect(hook.result.current.tidying).toBe(true);
    expect(draft()).toBe('Typed ask pria about acme');
    await act(async () => answer.resolve({ text: 'ask Priya about Acme', raw: 'x' }));
    expect(draft()).toBe('Typed ask Priya about Acme');
    expect(hook.result.current.tidying).toBe(false);
    expect(hook.result.current.undo?.before).toBe('Typed ask pria about acme');
    // The audio is deleted here once the computer has it.
    expect(discarded).toEqual(['file:///cache/dictation.wav']);
    await act(() => hook.result.current.undoTidy());
    expect(draft()).toBe('Typed ask pria about acme');
  });

  it('doesn’t write over what was typed while it tidied', async () => {
    const r = fakeRecognizer();
    const answer = deferred();
    const { hook, draft, type } = await withImprove(r, () => answer.promise);
    await act(async () => {
      await hook.result.current.start();
    });
    await say(r, 'ask pria');
    await act(() => hook.result.current.stop());
    type('ask pria tomorrow');
    await act(async () => answer.resolve({ text: 'ask Priya' }));
    expect(draft()).toBe('ask pria tomorrow');
    expect(hook.result.current.undo).toBeNull();
  });

  it('Send while listening stops (not aborts), waits for the better words, then sends', async () => {
    const r = fakeRecognizer();
    const answer = deferred();
    const { hook, draft } = await withImprove(r, () => answer.promise);
    await act(async () => {
      await hook.result.current.start();
    });
    await say(r, 'ask pria');
    const sent: string[] = [];
    await act(() => hook.result.current.sendWhenReady(() => sent.push(draft())));
    expect(r.stop).toHaveBeenCalled();
    expect(r.abort).not.toHaveBeenCalled();
    expect(hook.result.current.tidying).toBe(true);
    expect(sent).toEqual([]);
    await act(async () => answer.resolve({ text: 'ask Priya' }));
    expect(sent).toEqual(['ask Priya']);
  });

  it('sends what is on screen when the better words take too long', async () => {
    jest.useFakeTimers();
    try {
      const r = fakeRecognizer();
      const answer = deferred();
      const { hook, draft } = await withImprove(r, () => answer.promise);
      await act(async () => {
        await hook.result.current.start();
      });
      await say(r, 'ask pria');
      const sent: string[] = [];
      await act(() => hook.result.current.sendWhenReady(() => sent.push(draft())));
      await act(() => jest.advanceTimersByTime(TIDY_SEND_WAIT_MS - 1));
      expect(sent).toEqual([]);
      await act(() => jest.advanceTimersByTime(1));
      expect(sent).toEqual(['ask pria']);
      // Too late: nothing changes, nothing is sent again.
      await act(async () => answer.resolve({ text: 'ask Priya' }));
      expect(draft()).toBe('ask pria');
      expect(sent).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('× while it tidies puts the draft back and drops the better words and the send', async () => {
    const r = fakeRecognizer();
    const answer = deferred();
    const { hook, draft } = await withImprove(r, () => answer.promise, 'Typed');
    await act(async () => {
      await hook.result.current.start();
    });
    await say(r, 'oops');
    const sent: string[] = [];
    await act(() => hook.result.current.sendWhenReady(() => sent.push(draft())));
    expect(hook.result.current.tidying).toBe(true);
    await act(() => hook.result.current.cancel());
    expect(draft()).toBe('Typed');
    expect(hook.result.current.tidying).toBe(false);
    await act(async () => answer.resolve({ text: 'better' }));
    expect(draft()).toBe('Typed');
    expect(sent).toEqual([]);
  });

  // Issue 77, as the desk (Chat UI b8d49786a): the mic is free while a sent
  // message tidies, and that message isn't given up or sent early: it keeps
  // waiting for its own better words, which go to it, not to the field.
  it('the mic again while a sent message tidies: it records at once, and that message still gets its own better words', async () => {
    const r = fakeRecognizer();
    const answers = [deferred(), deferred()];
    let n = 0;
    const { hook, draft, type } = await withImprove(r, () => answers[n++].promise);
    await act(async () => {
      await hook.result.current.start();
    });
    await say(r, 'ask pria');
    const sent: (string | undefined)[] = [];
    await act(() => hook.result.current.sendWhenReady((words) => sent.push(words)));
    expect(hook.result.current.tidying).toBe(true);
    // The composer moved the message into the chat and emptied the field.
    type('');
    await act(async () => {
      await hook.result.current.start();
    });
    // Listening again at once, and the first message hasn't gone yet.
    expect(r.started).toHaveLength(2);
    expect(hook.result.current.phase).not.toBe('idle');
    expect(sent).toEqual([]);
    // Its better words arrive: they're handed to it, the field keeps the new dictation's.
    await say(r, 'and acme');
    await act(async () => answers[0].resolve({ text: 'Ask Priya' }));
    expect(sent).toEqual(['Ask Priya']);
    expect(draft()).toBe('and acme');
  });

  it('a moved-aside message whose words never come goes with what it had, once', async () => {
    jest.useFakeTimers();
    try {
      const r = fakeRecognizer();
      const answer = deferred();
      const { hook, type } = await withImprove(r, () => answer.promise);
      await act(async () => {
        await hook.result.current.start();
      });
      await say(r, 'ask pria');
      const sent: (string | undefined)[] = [];
      await act(() => hook.result.current.sendWhenReady((words) => sent.push(words)));
      type('');
      await act(async () => {
        await hook.result.current.start();
      });
      await act(() => jest.advanceTimersByTime(TIDY_SEND_WAIT_MS));
      expect(sent).toEqual([undefined]);
      await act(async () => answer.resolve({ text: 'Ask Priya' }));
      expect(sent).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a held voice message waits for the better words before it’s ready to send', async () => {
    const r = fakeRecognizer();
    const answer = deferred();
    const { hook, draft } = await withImprove(r, () => answer.promise);
    await act(async () => {
      await hook.result.current.start({ held: true });
    });
    await say(r, 'call mum');
    await act(() => hook.result.current.release());
    expect(sendsOnRelease(hook.result.current.state)).toBe(true);
    expect(hook.result.current.tidying).toBe(true);
    await act(async () => answer.resolve({ text: 'Call Mum.' }));
    expect(hook.result.current.tidying).toBe(false);
    expect(draft()).toBe('Call Mum.');
  });

  it('a failure keeps the live words, as before', async () => {
    const r = fakeRecognizer();
    const { hook, draft, discarded } = await withImprove(r, () =>
      Promise.reject(new Error('offline'))
    );
    await act(async () => {
      await hook.result.current.start();
    });
    await say(r, 'ask pria');
    await act(async () => hook.result.current.stop());
    await act(async () => {});
    expect(hook.result.current.tidying).toBe(false);
    expect(draft()).toBe('ask pria');
    expect(discarded).toEqual(['file:///cache/dictation.wav']);
  });

  it('without the computer’s words: no audio kept, Send aborts and sends at once, as before', async () => {
    const r = fakeRecognizer();
    const { hook, draft } = await withImprove(r, null);
    await act(async () => {
      await hook.result.current.start();
    });
    expect(r.started[0].recordingOptions).toBeUndefined();
    await act(() => r.fire('result', { isFinal: false, results: [{ transcript: 'hello' }] }));
    const sent: string[] = [];
    await act(() => hook.result.current.sendWhenReady(() => sent.push(draft())));
    expect(r.abort).toHaveBeenCalled();
    expect(r.stop).not.toHaveBeenCalled();
    expect(sent).toEqual(['hello']);
    expect(hook.result.current.tidying).toBe(false);
    expect(hook.result.current.outcome).toBe('sent');
  });

  it('Undo goes after a few seconds', async () => {
    jest.useFakeTimers();
    try {
      const r = fakeRecognizer();
      const { hook } = await withImprove(r, () => Promise.resolve({ text: 'Hi Priya' }));
      await act(async () => {
        await hook.result.current.start();
      });
      await say(r, 'hi pria');
      await act(async () => hook.result.current.stop());
      await act(async () => {});
      expect(hook.result.current.undo).not.toBeNull();
      await act(() => jest.advanceTimersByTime(UNDO_TIDY_MS));
      expect(hook.result.current.undo).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
