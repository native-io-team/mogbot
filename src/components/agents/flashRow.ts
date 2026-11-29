// The one flash a row gets when the chat takes you to it (a search hit or a
// reply's original). It runs the ring animation once and clears the marker
// when that animation ends, never on a timer: a timer snapped the ring off
// early and cut its tail.
const pending = new WeakMap<HTMLElement, (e: AnimationEvent) => void>();

export function flashRow(target: HTMLElement): void {
  const previous = pending.get(target);
  if (previous) target.removeEventListener('animationend', previous);
  // Restart if it is already running (the same hit, clicked twice).
  target.removeAttribute('data-flash');
  void target.offsetWidth;
  target.setAttribute('data-flash', '');
  const clear = (e: AnimationEvent) => {
    if (e.animationName !== 'agents-motion-flash') return;
    target.removeAttribute('data-flash');
    target.removeEventListener('animationend', clear);
    pending.delete(target);
  };
  pending.set(target, clear);
  target.addEventListener('animationend', clear);
}
