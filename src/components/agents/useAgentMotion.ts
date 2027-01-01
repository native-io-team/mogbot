/**
 * The small amount of JavaScript Agents mode's motion needs. Everything that
 * can be CSS is CSS (features/agents-motion.css); these hooks only decide
 * *when* something animates, and handle the two things CSS can't: height to
 * and from `auto`, and an element moving because the list order changed.
 *
 * Every hook does nothing under prefers-reduced-motion.
 *
 * @module components/agents/useAgentMotion
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

import { FADE_BACKSTOP_MS, fadeOnOpen } from '../../lib/chatMount';
import { prefersReducedMotion } from '../../lib/motion';
import { MOTION_DURATION } from '../../../packages/companion-protocol/src/motion';

/**
 * A backstop for an exit or a fold whose end event never comes (a hidden
 * window, a stylesheet without it): three times the longest exit, so it never
 * cuts one short.
 */
const END_BACKSTOP_MS = 3 * MOTION_DURATION.exitScreen;

export { prefersReducedMotion };

/**
 * Nobody can be watching: the window is behind others, the app is hidden or
 * the screen is locked. WebKit suspends CSS animations then, and an entrance
 * that starts at opacity 0 holds its element invisible until the page is seen
 * again (20 Dec: a chat driven from the phone was blank on the desk, every
 * line in the DOM). So what arrives unseen is simply there, the same rule as
 * a chat opening (`fadeOnOpen`).
 */
function unseen(): boolean {
  return typeof document === 'undefined' || !fadeOnOpen(document);
}

/**
 * Which items arrived while this chat was open. The ids present when the
 * conversation first loads are the baseline and never animate, so opening or
 * switching to an agent shows its history still; anything after that is new.
 * Older history loaded above (scrolling up, a search jump) joins the baseline:
 * it was always there. The chat is keyed by agent, so switching resets it.
 */
export function useArrivals(ids: readonly string[] | undefined): (id: string) => boolean {
  const [baseline, setBaseline] = useState<{ first?: string; seen: ReadonlySet<string> } | null>(
    null
  );
  if (ids && baseline === null) setBaseline({ first: ids[0], seen: new Set(ids) });
  else if (
    ids &&
    baseline?.first !== undefined &&
    ids[0] !== baseline.first &&
    ids.includes(baseline.first)
  ) {
    const seen = new Set(baseline.seen);
    for (const id of ids) {
      if (id === baseline.first) break;
      seen.add(id);
    }
    setBaseline({ first: ids[0], seen });
  } else if (ids && baseline && unseen() && ids.some((id) => !baseline.seen.has(id))) {
    setBaseline({ first: baseline.first, seen: new Set([...baseline.seen, ...ids]) });
  }
  return useCallback((id: string) => baseline !== null && !baseline.seen.has(id), [baseline]);
}

/**
 * Which rows of a list are new since it was first shown: the keys present
 * when `ready` first holds are the baseline and never animate, so opening a
 * list shows it still; a row that joins after that rises in once
 * (`data-arrived`, agents-motion.css). Unlike `useArrivals`, order means
 * nothing here: a list re-sorted by attention puts new rows anywhere.
 *
 * `ready`: the list has loaded. Pass `keys.length > 0` for a list that
 * fills in after mount (its first fill is a load, not an arrival).
 */
export function useNewKeys(keys: readonly string[], ready = true): (key: string) => boolean {
  const [baseline, setBaseline] = useState<ReadonlySet<string> | null>(null);
  if (ready && baseline === null) setBaseline(new Set(keys));
  else if (ready && baseline && unseen() && keys.some((key) => !baseline.has(key))) {
    setBaseline(new Set([...baseline, ...keys]));
  }
  return useCallback((key: string) => baseline !== null && !baseline.has(key), [baseline]);
}

type Phase = 'static' | 'entering' | 'leaving' | 'hidden';

/**
 * Keep something mounted long enough to animate out. `entering` is only true
 * when it appeared after mount (so a chat opened mid-turn shows the indicator
 * still); `leaving` holds it on screen until its exit animation ends.
 */
export function usePresence(visible: boolean) {
  const [phase, setPhase] = useState<Phase>(visible ? 'static' : 'hidden');
  if (visible && (phase === 'hidden' || phase === 'leaving')) {
    setPhase(unseen() ? 'static' : 'entering');
  }
  if (!visible && (phase === 'static' || phase === 'entering')) {
    setPhase(prefersReducedMotion() ? 'hidden' : 'leaving');
  }

  // A backstop: if the exit animation never reports (a hidden window, a
  // stylesheet without it), the element still goes.
  useEffect(() => {
    if (phase !== 'leaving') return;
    const timer = window.setTimeout(
      () => setPhase((p) => (p === 'leaving' ? 'hidden' : p)),
      END_BACKSTOP_MS
    );
    return () => window.clearTimeout(timer);
  }, [phase]);

  const onExited = useCallback(() => setPhase((p) => (p === 'leaving' ? 'hidden' : p)), []);
  return {
    mounted: phase !== 'hidden',
    entering: phase === 'entering',
    leaving: phase === 'leaving',
    onExited,
  };
}

/**
 * True while `value` is, and for `ms` after it stops: "it was just doing
 * that". A reply's block ending and the next starting a moment later (the
 * Mac withdrawing narration, a quick read between two paragraphs) shouldn't
 * open the working line for a blink between them.
 */
export function useRecently(value: boolean, ms: number): boolean {
  const [recent, setRecent] = useState(value);
  if (value && !recent) setRecent(true);
  useEffect(() => {
    if (value || !recent) return;
    const timer = window.setTimeout(() => setRecent(false), ms);
    return () => window.clearTimeout(timer);
  }, [value, recent, ms]);
  return value || recent;
}

/** How long a glide to a new line is given before it counts as over. */
const GLIDE_MS = 500;

/**
 * After a chat opens it checks this often, for this long, that it is still on
 * its newest line: timers, not frames or observers, which WebKit holds in a
 * window that's behind others (a launch with `open -g`). A result card's
 * pictures take their height only once loaded and measured, well after the
 * first paint, and the observer never told a hidden window.
 */
export const OPEN_PIN_EVERY_MS = 500;
export const OPEN_PIN_FOR_MS = 15_000;
/** After a picture loads: once its shape is measured and drawn (a phone screen grows tall). */
const AFTER_LOAD_MS = [50, 300];

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/** A key that scrolls the chat: a scrolling key, not typed into a field or pressed on a button. */
export function scrollsTheChat(e: Pick<KeyboardEvent, 'key' | 'target'>): boolean {
  if (!SCROLL_KEYS.has(e.key)) return false;
  const t = e.target as HTMLElement | null;
  if (!t || typeof t.closest !== 'function') return true;
  return !t.closest(
    'input, textarea, select, button, [contenteditable=""], [contenteditable="true"]'
  );
}

/**
 * Follow the bottom of a chat while the reader is there.
 *
 * A ResizeObserver on the content keeps the bottom pinned while anything
 * grows or shrinks gradually (the working indicator opening, a thread
 * expanding), which is what turns those height animations into a smooth
 * scroll. A discrete arrival glides there instead with `follow(true)`. While
 * that glide runs, `isGliding()` tells the scroll handler to ignore the
 * intermediate positions, so the chat doesn't decide halfway that the reader
 * scrolled away; any wheel, touch or key from the reader ends it at once.
 */
export function useFollowBottom(
  scrollRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  atBottomRef: RefObject<boolean>
) {
  const glideUntil = useRef(0);
  /** When the reader last touched the scroll: wheel, touch, a key, the scrollbar. */
  // Never, to begin with: 0 would read as "just now" for the first second
  // after the page loads (performance.now() starts at 0), and a chat opened
  // then (the Chief, on launch) stopped following as its lines settled.
  const lastInput = useRef(-Infinity);
  /** Where the last pin put the scroll: the reader leaves the bottom only by moving above it. */
  const pinnedTop = useRef(Infinity);

  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const follow = useCallback(
    (smooth: boolean) => {
      const el = scrollRef.current;
      if (!el) return;
      const top = el.scrollHeight - el.clientHeight;
      pinnedTop.current = top;
      if (smooth && !prefersReducedMotion() && top > el.scrollTop + 1) {
        glideUntil.current = performance.now() + GLIDE_MS;
        el.scrollTo({ top, behavior: 'smooth' });
        // Where the glide ended up, once it's over. WebKit drops a smooth
        // scroll that anything else moves mid-way (a row above settling its
        // height, a card's answers arming), and the scroll handler ignores
        // the glide's positions, so the chat stayed short of a new card,
        // still "following", until the next line. Still following and the
        // reader hasn't taken the scroll: land on the bottom.
        if (settle.current) clearTimeout(settle.current);
        settle.current = setTimeout(() => {
          settle.current = null;
          const now = scrollRef.current;
          if (!now || !atBottomRef.current || glideUntil.current === 0) return;
          glideUntil.current = 0;
          if (now.scrollHeight - now.clientHeight - now.scrollTop >= 1) {
            now.scrollTop = now.scrollHeight;
          }
        }, GLIDE_MS + 50);
      } else if (performance.now() >= glideUntil.current) {
        el.scrollTop = el.scrollHeight;
      } else {
        el.scrollTo({ top, behavior: 'smooth' });
      }
    },
    [scrollRef, atBottomRef]
  );
  useEffect(
    () => () => {
      if (settle.current) clearTimeout(settle.current);
    },
    []
  );

  const isGliding = useCallback(() => performance.now() < glideUntil.current, []);
  /**
   * Whether a scroll could be the reader's. A scroll nobody asked for (the
   * browser clamping after lines above were drawn at their real height, say)
   * is not the reader leaving the bottom, and must not stop the following.
   */
  const readerScrolled = useCallback(() => performance.now() - lastInput.current < 1000, []);
  /**
   * Whether the reader has left the bottom: their own input just now, and the
   * scroll moved above where the chat last pinned it. Content growing under a
   * pinned chat leaves the scroll where it was; that is not leaving.
   */
  const readerLeft = useCallback(() => {
    const el = scrollRef.current;
    return !!el && readerScrolled() && el.scrollTop < pinnedTop.current - 1;
  }, [scrollRef, readerScrolled]);

  useEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    // The reader took the scroll: any glide is over, and what scrolls next is theirs.
    const stop = () => {
      glideUntil.current = 0;
      lastInput.current = performance.now();
    };
    // Only what can scroll counts: the scrollbar (a press on the scroller
    // itself) or a middle-click autoscroll, and scrolling keys outside a
    // field. A click on Allow, or typing a note on a card, made the next
    // second's layout shifts read as the reader leaving the bottom, so the
    // card that came next landed out of view.
    const press = (e: PointerEvent) => {
      if (e.target === el || e.button === 1) stop();
    };
    const key = (e: KeyboardEvent) => {
      if (scrollsTheChat(e)) stop();
    };
    // A glide that has landed is over: growth after it (a reply streaming)
    // snaps in the same frame instead of riding a stale smooth scroll. Not
    // the reader's doing, so it isn't counted as input: it was, and every
    // follow that landed made the next second's layout shifts (lines drawn
    // at their real height) read as the reader leaving the bottom.
    const landed = () => {
      if (el.scrollHeight - el.clientHeight - el.scrollTop >= 1) return;
      glideUntil.current = 0;
      // On the bottom, however it got there (the reader scrolling back down):
      // leaving it is moving above here.
      pinnedTop.current = el.scrollTop;
    };
    const pinned = () => {
      if (atBottomRef.current) follow(false);
    };
    const observer = new ResizeObserver(pinned);
    observer.observe(content);
    // The scroller itself shrinks when a bar appears over the composer (an
    // import's, a take-over's): the newest card would slide under it, its
    // buttons out of sight, at exactly the moment it matters.
    observer.observe(el);
    el.addEventListener('scroll', landed, { passive: true });
    el.addEventListener('wheel', stop, { passive: true });
    el.addEventListener('touchstart', stop, { passive: true });
    el.addEventListener('keydown', key);
    // The scrollbar, and a middle-click autoscroll.
    el.addEventListener('pointerdown', press, { passive: true });
    // Growth the observer can miss: the Chief's chat opened short of its
    // newest result card, launched behind other windows, as the card's phone
    // screenshots loaded and grew tall. A picture finishing (a load event,
    // delivered in a background window too, and again once its shape is
    // drawn), the window coming back, and a pin every half second for the
    // first seconds each put a chat that is still following back on its
    // newest line. Only the reader's own scroll lets go (`readerLeft`).
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number, then: () => void) => {
      const t = setTimeout(() => {
        timers.delete(t);
        then();
      }, ms);
      timers.add(t);
    };
    const loaded = () => {
      pinned();
      AFTER_LOAD_MS.forEach((ms) => later(ms, pinned));
    };
    const opened = performance.now();
    const tick = () => {
      pinned();
      if (performance.now() - opened < OPEN_PIN_FOR_MS) later(OPEN_PIN_EVERY_MS, tick);
    };
    later(OPEN_PIN_EVERY_MS, tick);
    content.addEventListener('load', loaded, true);
    document.addEventListener('visibilitychange', pinned);
    window.addEventListener('focus', pinned);
    return () => {
      timers.forEach(clearTimeout);
      content.removeEventListener('load', loaded, true);
      document.removeEventListener('visibilitychange', pinned);
      window.removeEventListener('focus', pinned);
      observer.disconnect();
      el.removeEventListener('scroll', landed);
      el.removeEventListener('wheel', stop);
      el.removeEventListener('touchstart', stop);
      el.removeEventListener('keydown', key);
      el.removeEventListener('pointerdown', press);
    };
  }, [scrollRef, contentRef, atBottomRef, follow]);

  return { follow, isGliding, readerScrolled, readerLeft };
}

/**
 * Open and close an element's height between 0 and its natural size. CSS
 * can't transition to `auto`, so this measures, then lets a CSS transition on
 * the element (height, padding, margin, opacity) do the movement. Returns
 * whether to render it; `ref` goes on the element.
 */
export function useHeightReveal(ref: RefObject<HTMLElement | null>, open: boolean): boolean {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  if (!open && mounted && prefersReducedMotion()) setMounted(false);
  const lastOpen = useRef(open);

  useLayoutEffect(() => {
    const el = ref.current;
    const was = lastOpen.current;
    lastOpen.current = open;
    if (!el || was === open || prefersReducedMotion()) return;

    const collapsed = { height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px' };
    // Start from wherever it is drawn now: fully open, or caught mid-way
    // through the opposite animation. A fresh mount starts from nothing.
    const from = getComputedStyle(el);
    const start =
      was || el.style.height !== ''
        ? {
            height: `${el.getBoundingClientRect().height}px`,
            paddingTop: from.paddingTop,
            paddingBottom: from.paddingBottom,
            marginTop: from.marginTop,
            opacity: from.opacity,
          }
        : { ...collapsed, opacity: '0' };

    el.style.transition = 'none';
    // Natural size, measured with nothing inline.
    Object.assign(el.style, {
      height: '',
      paddingTop: '',
      paddingBottom: '',
      marginTop: '',
      opacity: '',
    });
    const natural = `${el.getBoundingClientRect().height}px`;
    Object.assign(el.style, start);
    void el.offsetHeight;
    el.style.transition = '';

    if (open) {
      Object.assign(el.style, {
        height: natural,
        paddingTop: '',
        paddingBottom: '',
        marginTop: '',
        opacity: '',
      });
    } else {
      Object.assign(el.style, collapsed, { opacity: '0' });
    }

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (open) el.style.height = '';
      else setMounted(false);
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.target === el && event.propertyName === 'height') finish();
    };
    el.addEventListener('transitionend', onEnd);
    const timer = window.setTimeout(finish, END_BACKSTOP_MS);
    return () => {
      el.removeEventListener('transitionend', onEnd);
      window.clearTimeout(timer);
    };
  }, [ref, open]);

  return mounted || open;
}

/**
 * Animate a list's rows to their new places when its order changes (FLIP):
 * measure where each row was, let React move it, then start it from the old
 * place and let the row's CSS transform transition carry it home.
 */
export function useFlipReorder(
  containerRef: RefObject<HTMLElement | null>,
  selector: string,
  orderKey: string
) {
  const positions = useRef(new Map<string, number>());

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const rows = Array.from(container.querySelectorAll<HTMLElement>(selector));
    const previous = positions.current;
    const next = new Map<string, number>();
    const reduced = prefersReducedMotion();
    const moved: HTMLElement[] = [];
    for (const row of rows) {
      const id = row.dataset.agentId ?? '';
      // offsetTop ignores transforms, so a row caught mid-flight measures
      // where it is going, not where it is drawn.
      next.set(id, row.offsetTop);
      const before = previous.get(id);
      if (reduced || before === undefined || before === row.offsetTop) continue;
      row.style.transition = 'none';
      row.style.transform = `translateY(${before - row.offsetTop}px)`;
      moved.push(row);
    }
    positions.current = next;
    if (moved.length === 0) return;
    void container.offsetHeight;
    for (const row of moved) {
      row.style.transition = '';
      row.style.transform = '';
    }
  }, [containerRef, selector, orderKey]);
}

/**
 * Whether a chat just opened fades its lines in (`data-fade`): only when the
 * window is surely seen (`fadeOnOpen`), and never for longer than
 * `FADE_BACKSTOP_MS`, a plain timer rather than a frame or an animation's
 * end, which a hidden window never delivers. Off, the lines are just there.
 */
export function useOpenFade(): boolean {
  const [fade, setFade] = useState(() => fadeOnOpen(document));
  useEffect(() => {
    if (!fade) return;
    const off = window.setTimeout(() => setFade(false), FADE_BACKSTOP_MS);
    return () => window.clearTimeout(off);
  }, [fade]);
  return fade;
}
