/**
 * What moves when the panel beside a chat changes (`AgentActivity.tsx`): a
 * card answered, a row leaving Now, one landing in Done. The rows and
 * sections after it are in a new place; this carries each from where it was
 * to where it is, once, with the element's own transform transition
 * (`--motion-change`, agents-motion.css). Nothing flies: a row that is new
 * fades in where it lands (`data-arrived`), and only its neighbours close up.
 *
 * Scrolled away from the top, nothing glides. The first thing the reader can
 * see stays exactly where it is, and the change happens around it.
 *
 * Does nothing under Reduce Motion beyond holding the reader's place.
 *
 * @module components/agents/usePanelSettle
 */

import { useLayoutEffect, useRef, type RefObject } from 'react';
import { prefersReducedMotion } from '../../lib/motion';

/** Where each `[data-settle]` thing sits, by its key: a section, or a row within one. */
function measure(body: HTMLElement): Map<string, { el: HTMLElement; top: number; own: number }> {
  const places = new Map<string, { el: HTMLElement; top: number; own: number }>();
  for (const el of Array.from(body.querySelectorAll<HTMLElement>('[data-settle]'))) {
    const section = el.parentElement?.closest<HTMLElement>('[data-settle]');
    // offsetTop ignores transforms, so one caught mid-glide measures where it
    // is going. A row is placed within its section, which moves it too.
    const top = el.offsetTop;
    places.set(`${section?.dataset.settle ?? ''}/${el.dataset.settle}`, {
      el,
      top,
      own: section ? top - section.offsetTop : top,
    });
  }
  return places;
}

/**
 * `bodyRef`: the panel's body, whose `[data-settle]` children are tracked.
 * `scrollRef`: what scrolls it. `signature`: changes when the lists do.
 */
export function usePanelSettle(
  bodyRef: RefObject<HTMLElement | null>,
  scrollRef: RefObject<HTMLElement | null>,
  signature: string
) {
  const before = useRef<{ places: ReturnType<typeof measure>; scrollTop: number } | null>(null);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const scroller = scrollRef.current;
    if (!body) return;
    const was = before.current;
    const places = measure(body);
    const remember = () => {
      before.current = { places, scrollTop: scroller?.scrollTop ?? 0 };
    };
    if (!was) return remember();

    // Reading further down: keep the first thing in view where it is.
    if (scroller && was.scrollTop > 0) {
      let anchor: { from: number; to: number } | null = null;
      for (const [key, old] of was.places) {
        const now = places.get(key);
        if (!now || old.top < was.scrollTop) continue;
        if (!anchor || old.top < anchor.from) anchor = { from: old.top, to: now.top };
      }
      if (anchor && anchor.to !== anchor.from) scroller.scrollTop += anchor.to - anchor.from;
      return remember();
    }
    remember();
    if (prefersReducedMotion()) return;

    const moved: HTMLElement[] = [];
    for (const [key, now] of places) {
      const old = was.places.get(key);
      if (!old || old.own === now.own) continue;
      now.el.style.transition = 'none';
      now.el.style.transform = `translateY(${old.own - now.own}px)`;
      moved.push(now.el);
    }
    if (moved.length === 0) return;
    void body.offsetHeight;
    for (const el of moved) {
      el.style.transition = '';
      el.style.transform = '';
    }
  }, [bodyRef, scrollRef, signature]);
}
