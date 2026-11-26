/**
 * Dictation into the agent composer.
 *
 * Click the mic or press ⌘⇧D to toggle; hold ⌥Space in the composer to talk
 * while held. Escape cancels and puts back what was typed before. Spoken text
 * goes after whatever was already in the draft. Enter (or Send) while
 * listening stops and sends once the words are in.
 *
 * While it listens no words show, only your voice as a wave, how long it's
 * been, and "Can't hear you" the moment the mic hears nothing (`meter`,
 * drawn by DictationLive). When it stops, the computer writes the words out
 * (Whisper, then a pass that knows the team's names: src-tauri/src/voice):
 * "Tidying…", then they appear. macOS's live recogniser still runs, unseen:
 * its words are kept in case the writing out can't happen (no model yet),
 * and sound with no words from it for a while says so. A recording that was
 * heard but couldn't be written out is kept on the computer: "Couldn't write
 * that out · Try again" (`failed`, `retry`).
 *
 * The level goes straight to a CSS variable on `meterRef` and to the
 * meter's listeners, so the ~15 updates a second don't re-render the
 * conversation.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { MicrophoneIcon } from '@/components/icons';
import { useCommands } from '../../commands/useCommands';
import { useOptionalToast } from '../../contexts/ToastContext';
import {
  cancelDictation,
  dictationOffError,
  joinDictation,
  learnedWordsLine,
  learnFromDictation,
  onDictationEvent,
  removeDictationWord,
  onDictationModel,
  retryDictation,
  startDictation,
  VOICE_LEVEL,
  stopDictation,
  type DictationBlock,
  type DictationEvent,
} from '../../lib/dictation';
import { asCommandError, formatCommandError } from '../../lib/errors';
import { isMac } from '../../lib/setup';

export type DictationPhase = 'idle' | 'starting' | 'listening' | 'finishing' | 'tidying';

/**
 * One dictation as it's heard, for the listening line: read on its own
 * clock by DictationLive, never through React state.
 */
export interface DictationMeter {
  startedAt: number;
  /** When a voice was last heard (a level at or over VOICE_LEVEL). */
  lastVoiceAt: number | null;
  /** When the live recogniser last gave words (macOS). */
  lastWordsAt: number | null;
  wordsExpected: boolean;
  /** The microphone listening, by name, when the computer said. */
  mic: string | null;
  listeners: Set<(level: number) => void>;
}

export function newDictationMeter(now = Date.now()): DictationMeter {
  return {
    startedAt: now,
    lastVoiceAt: null,
    lastWordsAt: null,
    wordsExpected: isMac(),
    mic: null,
    listeners: new Set(),
  };
}

interface Options {
  getDraft: () => string;
  /** Must be stable (a useState setter). */
  setDraft: (text: string) => void;
  /** Names worth recognising (agents, projects), read when dictation starts. */
  getVocabulary: () => Promise<string[]>;
  meterRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  /** The conversation so far, for the names pass (read when it starts). */
  getContext?: () => string;
  /**
   * Enter or Send while the words are still coming: the words leave the
   * field at once (`held`, which the chat shows as a dimmed message with
   * "Tidying…"), the last and better words go to them, and they're sent
   * from the field when they're in. Without it they wait in the field.
   */
  holdOnSend?: boolean;
}

/** Longest a message sent mid-dictation waits for the written-out words. */
export const HELD_MAX_MS = 20_000;

/** A message sent before it could go, as the chat shows it (dimmed, in order). */
export interface HeldMessage {
  id: number;
  text: string;
  /** Its words are still being written out ("Tidying…"); else it's only waiting its turn. */
  tidying: boolean;
}

/**
 * A message sent mid-dictation (`holdOnSend`), or typed while one was: it
 * takes its own recording with it, so the mic is free for the next one at
 * once (#77), and they go in the order they were sent.
 */
interface Held {
  id: number;
  /** Its dictation, while the Mac still has it; null once over (or typed). */
  session: number | null;
  /** The message as it stands. */
  words: string;
  /** The field before its dictation: the written-out words go after it. */
  original: string;
  base: string;
  live: string;
  gotWords: boolean;
  unwritten: boolean;
  /** finishing: the Mac's mic still has it; tidying: being written out; ready: can go. */
  stage: 'finishing' | 'tidying' | 'ready';
  send: () => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export function useDictation({
  getDraft: getField,
  setDraft: setField,
  getVocabulary,
  meterRef,
  enabled,
  getContext,
  holdOnSend = false,
}: Options) {
  const { showToast } = useOptionalToast();
  const [phase, setPhaseState] = useState<DictationPhase>('idle');
  const [blocked, setBlocked] = useState<DictationBlock | null>(null);
  const phaseRef = useRef<DictationPhase>('idle');
  const sessionRef = useRef<number | null>(null);
  /** The draft as typed before dictation began; cancel puts it back. */
  const originalRef = useRef('');
  /** Every finished segment's live words; partials are appended to it. */
  const baseRef = useRef('');
  /** A stop or cancel asked for before the session id came back. */
  const pendingRef = useRef<'stop' | 'cancel' | null>(null);
  const holdingRef = useRef(false);
  /** Send once this dictation has ended (Enter or Send while listening). */
  const sendAfterRef = useRef<(() => void) | null>(null);
  /** The draft as the last dictation left it, until it's sent (to learn your fixes). */
  const dictatedRef = useRef<string | null>(null);
  const [preparing, setPreparing] = useState<number | null>(null);
  /** The live recogniser's words, never shown: the fallback if writing out can't happen. */
  const liveRef = useRef('');
  const gotWordsRef = useRef(false);
  const unwrittenRef = useRef(false);
  const [meter, setMeter] = useState<DictationMeter>(newDictationMeter);
  const meterRef2 = useRef<DictationMeter>(meter);
  /** Heard but not written out: the recording waits on the computer for Try again. */
  const [failed, setFailed] = useState<number | null>(null);

  /** Sent but not gone yet, in order: they live here, not in the field, until they go. */
  const jobsRef = useRef<Held[]>([]);
  const nextJobRef = useRef(1);
  const [held, setHeld] = useState<HeldMessage[]>([]);
  /** Sent from the mic while the Mac still finished the last one: a start, when it's free. */
  const startWhenFreeRef = useRef(false);
  /** Sent while its dictation was starting: its session comes back to `begin`. */
  const handoffRef = useRef<Held | null>(null);
  /** A held message is going now: the chat's send lets it through, whatever dictation does. */
  const releasingRef = useRef(false);
  const getDraft = getField;
  const setDraft = setField;

  const setPhase = useCallback((next: DictationPhase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const showHeld = useCallback(() => {
    setHeld(
      jobsRef.current.map((j) => ({ id: j.id, text: j.words, tidying: j.stage !== 'ready' }))
    );
  }, []);

  /** Whatever is first and ready goes, in order; the field keeps what's being typed. */
  const flush = useCallback(() => {
    const jobs = jobsRef.current;
    while (jobs.length > 0 && jobs[0].stage === 'ready') {
      const job = jobs.shift()!;
      if (job.timer) clearTimeout(job.timer);
      if (!job.words.trim()) continue;
      const typed = getField();
      setField(job.words);
      releasingRef.current = true;
      try {
        job.send();
      } finally {
        releasingRef.current = false;
      }
      setField(typed);
    }
    showHeld();
  }, [getField, setField, showHeld]);

  /** Nothing of it to send after all: it waits in the field for you, never lost. */
  const backToField = useCallback(
    (job: Held) => {
      if (job.timer) clearTimeout(job.timer);
      jobsRef.current = jobsRef.current.filter((j) => j !== job);
      const typed = getField();
      setField(typed.trim() ? joinDictation(job.words, typed) : job.words);
      flush();
    },
    [getField, setField, flush]
  );

  const beginRef = useRef<() => Promise<void>>(async () => {});
  /** The Mac's mic is free again: a start asked for meanwhile begins. */
  const freeMic = useCallback(() => {
    if (handoffRef.current || jobsRef.current.some((j) => j.stage === 'finishing')) return;
    if (!startWhenFreeRef.current) return;
    startWhenFreeRef.current = false;
    void beginRef.current();
  }, []);

  /**
   * A held message that can't wait any longer (the better words took too
   * long, or the chat is closing): it goes with the words it has (the
   * written-out ones if they came, else the live ones), and its dictation is
   * let go, so nothing it says later lands anywhere.
   */
  const letGo = useCallback(
    (job: Held) => {
      if (job.stage === 'ready' || !jobsRef.current.includes(job)) return;
      const session = job.session;
      job.session = null;
      if (session !== null) void cancelDictation(session);
      if (handoffRef.current === job) handoffRef.current = null;
      const live = job.live.trim();
      if (!job.gotWords && !live) backToField(job);
      else {
        if (!job.gotWords) job.words = joinDictation(job.original, live);
        job.stage = 'ready';
        flush();
      }
      freeMic();
    },
    [backToField, flush, freeMic]
  );
  const letGoRef = useRef(letGo);
  useEffect(() => {
    letGoRef.current = letGo;
  }, [letGo]);

  /** What the Mac says about a held message's own dictation. */
  const onJobEvent = useCallback(
    (job: Held, event: DictationEvent) => {
      switch (event.kind) {
        case 'partial':
          job.live = joinDictation(job.base, event.text);
          break;
        case 'final':
          job.base = joinDictation(job.base, event.text);
          job.live = job.base;
          break;
        case 'improving':
          // Off the Mac's mic: the next dictation may start.
          job.stage = 'tidying';
          showHeld();
          freeMic();
          break;
        case 'improved':
          job.gotWords = true;
          job.words = joinDictation(job.original, event.text);
          showHeld();
          break;
        case 'unwritten':
          job.unwritten = true;
          break;
        case 'error':
          if (dictationOffError(event.message)) setBlocked('dictationOff');
          else showToast(event.message, 'error');
          break;
        case 'ended': {
          const session = job.session;
          job.session = null;
          if (event.cancelled) backToField(job);
          else {
            const live = job.live.trim();
            if (!job.gotWords && live) job.words = joinDictation(job.original, live);
            if (!job.gotWords && !live && job.unwritten) {
              // Heard but not written out: back in the field, with Try again.
              setFailed(session);
              backToField(job);
            } else {
              job.stage = 'ready';
              flush();
            }
          }
          freeMic();
          break;
        }
      }
    },
    [backToField, flush, freeMic, showHeld, showToast]
  );

  const setLevel = useCallback(
    (level: number) => {
      meterRef.current?.style.setProperty('--dictation-level', String(level));
      const m = meterRef2.current;
      if (level >= VOICE_LEVEL) m.lastVoiceAt = Date.now();
      for (const listen of m.listeners) listen(level);
    },
    [meterRef]
  );

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let alive = true;
    void onDictationEvent((event) => {
      const job = jobsRef.current.find((j) => j.session !== null && j.session === event.session);
      if (job) {
        onJobEvent(job, event);
        return;
      }
      if (event.session !== sessionRef.current) return;
      switch (event.kind) {
        // Live words are kept, not shown: you see them once they're written out.
        case 'partial':
          liveRef.current = joinDictation(baseRef.current, event.text);
          if (event.text.trim()) meterRef2.current.lastWordsAt = Date.now();
          break;
        case 'final':
          // A long dictation arrives as several segments; each final one
          // becomes part of what the next is appended to.
          baseRef.current = joinDictation(baseRef.current, event.text);
          liveRef.current = baseRef.current;
          if (event.text.trim()) meterRef2.current.lastWordsAt = Date.now();
          break;
        case 'improving':
          setLevel(0);
          setPhase('tidying');
          break;
        case 'improved':
          gotWordsRef.current = true;
          setDraft(joinDictation(originalRef.current, event.text));
          break;
        case 'unwritten':
          unwrittenRef.current = true;
          break;
        case 'level':
          setLevel(event.level);
          break;
        case 'error':
          if (dictationOffError(event.message)) setBlocked('dictationOff');
          else showToast(event.message, 'error');
          break;
        case 'ended':
          if (event.cancelled && phaseRef.current !== 'finishing') {
            // Cancelled: nothing goes.
            setField(originalRef.current);
            sendAfterRef.current = null;
          } else {
            if (!gotWordsRef.current) {
              // Not written out: the live words if there were any; else, if it
              // heard you, the recording waits for Try again.
              const live = liveRef.current.trim();
              if (live) setDraft(joinDictation(originalRef.current, live));
              else if (unwrittenRef.current) setFailed(event.session);
            }
            dictatedRef.current = getDraft();
          }
          sessionRef.current = null;
          holdingRef.current = false;
          setLevel(0);
          setPhase('idle');
          break;
      }
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
      if (sessionRef.current !== null) void cancelDictation(sessionRef.current);
    };
  }, [getDraft, setDraft, setField, setLevel, setPhase, showToast, onJobEvent]);

  // The chat closing (another agent opened) with messages held: they go now, in order, never lost.
  useEffect(
    () => () => {
      for (const job of [...jobsRef.current]) letGoRef.current(job);
    },
    []
  );

  // Enter or Send while listening, without holding (`holdOnSend` off): it
  // goes once the words are in. After the phase is idle (an effect), so the
  // chat's send sees dictation over.
  useEffect(() => {
    if (phase !== 'idle' || !sendAfterRef.current) return;
    const send = sendAfterRef.current;
    sendAfterRef.current = null;
    send();
  }, [phase]);

  // Windows and Linux wait for the speech model the first time: say how far.
  useEffect(() => {
    if (blocked !== 'preparing') return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onDictationModel((status) => {
      if (!alive) return;
      if (status.ready) {
        setBlocked(null);
        setPreparing(null);
      } else if (status.failed && !status.downloading) {
        setPreparing(null);
        setBlocked('modelFailed');
      } else {
        setPreparing(status.total ? status.received / status.total : 0);
      }
    }).then((fn) => (alive ? (unlisten = fn) : fn()));
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [blocked]);

  /**
   * The message is going: if you fixed a dictated word in it first, the
   * computer notes the fix, and the second time a word becomes yours, said
   * in a toast with Undo.
   */
  const noteSent = useCallback(
    (sent: string) => {
      const dictated = dictatedRef.current;
      dictatedRef.current = null;
      if (!dictated || !sent.trim() || dictated.trim() === sent.trim()) return;
      void learnFromDictation(dictated, sent)
        .then((learned) => {
          if (!learned.length) return;
          showToast(learnedWordsLine(learned), 'info', {
            label: 'Undo',
            onClick: () => {
              for (const word of learned) void removeDictationWord(word).catch(() => {});
            },
          });
        })
        .catch(() => {});
    },
    [showToast]
  );

  /** A start still waiting for the mic, stopped before it began: nothing was heard. */
  const dropDeferred = useCallback(() => {
    if (!startWhenFreeRef.current) return false;
    startWhenFreeRef.current = false;
    holdingRef.current = false;
    setPhase('idle');
    return true;
  }, [setPhase]);

  const stop = useCallback(() => {
    holdingRef.current = false;
    if (dropDeferred()) return;
    if (phaseRef.current === 'starting') pendingRef.current = 'stop';
    if (phaseRef.current !== 'listening' || sessionRef.current === null) return;
    setPhase('finishing');
    setLevel(0);
    const session = sessionRef.current;
    // If the stop never reaches the Mac, no "ended" follows: keep what was
    // heard and give the field back rather than sit on "Finishing…".
    stopDictation(session).catch((error) => {
      if (sessionRef.current !== session) return;
      sessionRef.current = null;
      // What the live recogniser heard is better than nothing.
      if (liveRef.current.trim()) setDraft(joinDictation(originalRef.current, liveRef.current));
      setPhase('idle');
      showToast(formatCommandError(asCommandError(error)), 'error');
    });
  }, [setDraft, setLevel, setPhase, showToast, dropDeferred]);

  const cancel = useCallback(() => {
    if (dropDeferred()) return;
    holdingRef.current = false;
    sendAfterRef.current = null;
    if (phaseRef.current === 'starting') pendingRef.current = 'cancel';
    const session = sessionRef.current;
    if (session === null) return;
    sessionRef.current = null;
    setDraft(originalRef.current);
    setLevel(0);
    setPhase('idle');
    void cancelDictation(session);
  }, [setDraft, setLevel, setPhase, dropDeferred]);

  /** Ask the Mac to listen (the mic is free). */
  const begin = useCallback(async () => {
    try {
      const vocabulary = await getVocabulary().catch(() => []);
      const result = await startDictation(vocabulary, getContext?.());
      const job = handoffRef.current;
      if (job) {
        // Sent while it was starting: the session is the held message's, stopped at once.
        handoffRef.current = null;
        if (result.status === 'blocked') {
          setBlocked(result.reason);
          backToField(job);
        } else {
          job.session = result.session;
          const session = result.session;
          stopDictation(session).catch(() => {
            if (job.session === session) letGoRef.current(job);
          });
        }
        freeMic();
        return;
      }
      if (result.status === 'blocked') {
        setBlocked(result.reason);
        setPhase('idle');
        return;
      }
      sessionRef.current = result.session;
      meterRef2.current.mic = result.mic ?? null;
      meterRef2.current.startedAt = Date.now();
      setPhase('listening');
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending === 'stop') stop();
      else if (pending === 'cancel') cancel();
    } catch (error) {
      const job = handoffRef.current;
      if (job) {
        handoffRef.current = null;
        backToField(job);
        freeMic();
      } else setPhase('idle');
      showToast(formatCommandError(asCommandError(error)), 'error');
    }
  }, [getVocabulary, getContext, setPhase, stop, cancel, showToast, backToField, freeMic]);
  useEffect(() => {
    beginRef.current = begin;
  }, [begin]);

  const start = useCallback(async () => {
    if (!enabled || phaseRef.current !== 'idle') return;
    originalRef.current = getDraft();
    baseRef.current = '';
    liveRef.current = '';
    gotWordsRef.current = false;
    unwrittenRef.current = false;
    setFailed(null);
    const fresh = newDictationMeter();
    fresh.listeners = meterRef2.current.listeners;
    meterRef2.current = fresh;
    setMeter(fresh);
    pendingRef.current = null;
    sendAfterRef.current = null;
    setBlocked(null);
    setPhase('starting');
    // The last message's recording is still finishing on the Mac (a moment):
    // this one begins as soon as it's done, never in place of it.
    if (handoffRef.current || jobsRef.current.some((j) => j.stage === 'finishing')) {
      startWhenFreeRef.current = true;
      return;
    }
    await begin();
  }, [enabled, getDraft, setPhase, begin]);

  /** Stop listening and send once the words are in. */
  const stopAndSend = useCallback(
    (send: () => void) => {
      dropDeferred();
      const phase = phaseRef.current;
      if (phase === 'idle') return send();
      if (!holdOnSend) {
        sendAfterRef.current = send;
        if (phase === 'listening' || phase === 'starting') stop();
        return;
      }
      // Held: the message leaves the field now and takes its dictation with
      // it; the mic is free for the next one at once (#77).
      const session = sessionRef.current;
      const job: Held = {
        id: nextJobRef.current++,
        session,
        words: getField(),
        original: originalRef.current,
        base: baseRef.current,
        live: liveRef.current,
        gotWords: gotWordsRef.current,
        unwritten: unwrittenRef.current,
        stage: phase === 'tidying' ? 'tidying' : 'finishing',
        send,
        timer: null,
      };
      // It never waits longer than HELD_MAX_MS for the better words.
      job.timer = setTimeout(() => letGoRef.current(job), HELD_MAX_MS);
      jobsRef.current.push(job);
      sessionRef.current = null;
      sendAfterRef.current = null;
      pendingRef.current = null;
      holdingRef.current = false;
      setField('');
      setLevel(0);
      setPhase('idle');
      if (phase === 'starting') handoffRef.current = job;
      else if (phase === 'listening' && session !== null) {
        stopDictation(session).catch((error) => {
          if (job.session !== session) return;
          letGoRef.current(job);
          showToast(formatCommandError(asCommandError(error)), 'error');
        });
      }
      showHeld();
    },
    [dropDeferred, stop, holdOnSend, getField, setField, setLevel, setPhase, showHeld, showToast]
  );

  /**
   * A message sent while held ones haven't gone (typed, say): it waits its
   * turn behind them, so the agent reads them in the order you sent them.
   * True if it was queued; the caller sends it as usual otherwise.
   */
  const queueBehindHeld = useCallback(
    (send: () => void) => {
      if (!holdOnSend || releasingRef.current || jobsRef.current.length === 0) return false;
      const words = getField();
      if (!words.trim()) return false;
      jobsRef.current.push({
        id: nextJobRef.current++,
        session: null,
        words,
        original: '',
        base: '',
        live: '',
        gotWords: true,
        unwritten: false,
        stage: 'ready',
        send,
        timer: null,
      });
      setField('');
      showHeld();
      return true;
    },
    [holdOnSend, getField, setField, showHeld]
  );

  /** Try again on a recording that couldn't be written out. */
  const retry = useCallback(() => {
    const session = failed;
    if (session === null || phaseRef.current !== 'idle') return;
    setFailed(null);
    originalRef.current = getDraft();
    liveRef.current = '';
    gotWordsRef.current = false;
    unwrittenRef.current = false;
    sessionRef.current = session;
    setPhase('tidying');
    retryDictation(session).catch((error) => {
      if (sessionRef.current !== session) return;
      sessionRef.current = null;
      setPhase('idle');
      showToast(formatCommandError(asCommandError(error)), 'error');
    });
  }, [failed, getDraft, setPhase, showToast]);

  const toggle = useCallback(() => {
    if (phaseRef.current === 'idle') void start();
    else stop();
  }, [start, stop]);

  /**
   * Composer keys: hold ⌥Space to talk, Escape to cancel, Enter to stop and
   * send (with `send`; without, Enter only stops). True if handled.
   */
  const onComposerKeyDown = useCallback(
    (e: KeyboardEvent, send?: () => void) => {
      if (e.code === 'Space' && e.altKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        if (!e.repeat && phaseRef.current === 'idle') {
          holdingRef.current = true;
          void start();
        }
        return true;
      }
      if (e.key === 'Escape' && phaseRef.current !== 'idle') {
        e.preventDefault();
        cancel();
        return true;
      }
      // Enter while listening stops and sends once the last words are in
      // (and written out again). Shift+Enter only stops.
      if (e.key === 'Enter' && phaseRef.current !== 'idle') {
        e.preventDefault();
        if (send && !e.shiftKey) stopAndSend(send);
        else stop();
        return true;
      }
      return false;
    },
    [start, stop, cancel, stopAndSend]
  );

  // Releasing either key of the hold ends it; ⌘⇧D toggles from anywhere in
  // the chat. Window-level so a release outside the composer still counts.
  useEffect(() => {
    const onKeyUp = (e: globalThis.KeyboardEvent) => {
      if (holdingRef.current && (e.code === 'Space' || e.key === 'Alt')) stop();
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.code === 'KeyD' && !e.repeat) {
        e.preventDefault();
        toggle();
      }
    };
    const onBlur = () => {
      if (holdingRef.current) stop();
    };
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
    };
  }, [stop, toggle]);

  useCommands(
    () =>
      enabled
        ? [
            {
              id: 'agents.dictate',
              title: phase === 'idle' ? 'Dictate a message' : 'Stop dictating',
              icon: <MicrophoneIcon size={14} />,
              category: 'action',
              shortcut: '⌘⇧D',
              keywords: ['voice', 'speak', 'microphone', 'speech', 'talk'],
              run: toggle,
            },
          ]
        : [],
    [enabled, phase, toggle]
  );

  return {
    phase,
    blocked,
    /** Windows and Linux, first use: how much of the speech model is here (0..1). */
    preparing,
    dismissBlocked: () => setBlocked(null),
    toggle,
    cancel,
    stopAndSend,
    /** Messages sent before they could go (`holdOnSend`), in order: show them as on their way. */
    held,
    queueBehindHeld,
    /** A held message is going now: let it through even while the next dictation runs. */
    releasing: () => releasingRef.current,
    onComposerKeyDown,
    /** This dictation as it's heard: the wave, the time, "Can't hear you". */
    meter,
    /** Heard but couldn't be written out: Try again (null when not). */
    retry: failed !== null ? retry : null,
    dismissFailed: () => setFailed(null),
    /** Call with a message as it's sent: learns the fixes you made to dictated words. */
    noteSent,
  };
}
