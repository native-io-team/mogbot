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
  if (visible && (phase === 'hidden' || phase === 'leaving')) setPhase('entering');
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
 * How long the room left by something shrinking at the bottom is held before
 * it eases away. An Allow folds the card's buttons into one line, and the
 * agent's next line usually lands within this and fills the room instead.
 */
const HOLD_MS = 700;

/** The custom property on the content that holds that room (agents-chat.css). */
const HOLD_VAR = '--agent-chat-hold';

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

  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const follow = useCallback(
    (smooth: boolean) => {
      const el = scrollRef.current;
      if (!el) return;
      const top = el.scrollHeight - el.clientHeight;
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

  /**
   * Jump to latest: following again, from wherever the reader was. Far up it
   * lands at once (a glide over thousands of pixels is a blur, and WebKit
   * drops one when anything moves under it); a screen or two away it glides.
   * Either way what grows after it (rows drawn at their real height, pictures
   * loading, a long reply) keeps it on the bottom through the observer below,
   * until the reader scrolls. The reader's last wheel was before the click,
   * so it no longer counts against following.
   */
  const toBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    (atBottomRef as { current: boolean }).current = true;
    lastInput.current = -Infinity;
    if (el.scrollHeight - el.clientHeight - el.scrollTop > el.clientHeight * 2) {
      glideUntil.current = 0;
      el.scrollTop = el.scrollHeight;
    } else {
      follow(true);
    }
  }, [scrollRef, atBottomRef, follow]);

  const isGliding = useCallback(() => performance.now() < glideUntil.current, []);
  /**
   * Whether a scroll could be the reader's. A scroll nobody asked for (the
   * browser clamping after lines above were drawn at their real height, say)
   * is not the reader leaving the bottom, and must not stop the following.
   */
  const readerScrolled = useCallback(() => performance.now() - lastInput.current < 1000, []);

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
      if (el.scrollHeight - el.clientHeight - el.scrollTop < 1) glideUntil.current = 0;
    };
    // Something shrinking at the bottom (a card's buttons folding into
    // "Allowed" on Allow, your bubble settling after a send) made the
    // browser clamp the scroll, so every line on screen dropped at once.
    // Instead the room it leaves is held under the content (its bottom
    // padding, which the content box doesn't count), so nothing on screen
    // moves; a line that arrives fills it, and what's left eases away.
    let lastHeight: number | null = null;
    let hold = 0;
    let release: ReturnType<typeof setTimeout> | null = null;
    /** Set the held room at once: no easing while it is being added to. */
    const setHold = (px: number) => {
      delete content.dataset.holdEasing;
      hold = px;
      if (px > 0) content.style.setProperty(HOLD_VAR, `${px}px`);
      else content.style.removeProperty(HOLD_VAR);
    };
    /** The room still held, wherever an easing has got to. */
    const heldNow = () => {
      if (content.dataset.holdEasing === undefined) return hold;
      const padding = parseFloat(getComputedStyle(content).paddingBottom) || 0;
      content.style.removeProperty(HOLD_VAR);
      delete content.dataset.holdEasing;
      const base = parseFloat(getComputedStyle(content).paddingBottom) || 0;
      return Math.max(0, Math.round(padding - base));
    };
    // The room eases away with the padding's CSS transition
    // (agents-chat.css, none under reduced motion). The browser keeps a chat
    // at the bottom there as the content gets shorter, so nothing has to
    // follow it frame by frame.
    const easeAway = () => {
      release = null;
      hold = 0;
      content.dataset.holdEasing = '';
      content.style.removeProperty(HOLD_VAR);
    };
    const observer = new ResizeObserver((entries) => {
      const mine = entries.find((e) => e.target === content);
      if (mine) {
        const height = mine.contentRect.height;
        const delta = lastHeight === null ? 0 : height - lastHeight;
        lastHeight = height;
        if (delta !== 0 && atBottomRef.current && !readerScrolled()) {
          const held = heldNow();
          // Never more than half the view: a conversation swapped for a
          // shorter one is a new page, not a card folding.
          if (delta < 0 && held - delta <= el.clientHeight / 2) {
            setHold(held - delta);
            // The browser clamped the scroll when the content shrank: back to
            // where it was, which the held room makes the bottom again.
            el.scrollTop = el.scrollHeight;
            if (release) clearTimeout(release);
            release = setTimeout(easeAway, HOLD_MS);
            return;
          }
          // A line arriving fills the room first; what's left eases away now.
          if (held > 0) {
            setHold(delta > 0 ? Math.max(0, held - delta) : held);
            if (release) clearTimeout(release);
            release = hold > 0 ? setTimeout(easeAway, 0) : null;
          }
        }
      }
      if (atBottomRef.current) follow(false);
    });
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
    return () => {
      observer.disconnect();
      if (release) clearTimeout(release);
      setHold(0);
      el.removeEventListener('scroll', landed);
      el.removeEventListener('wheel', stop);
      el.removeEventListener('touchstart', stop);
      el.removeEventListener('keydown', key);
      el.removeEventListener('pointerdown', press);
    };
  }, [scrollRef, contentRef, atBottomRef, follow, readerScrolled]);

  return { follow, isGliding, readerScrolled, toBottom };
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
