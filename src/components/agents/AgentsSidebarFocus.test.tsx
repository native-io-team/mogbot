/**
 * #146: Space, pressed outside the message box, opened another agent's chat.
 * A chat opened by its key, ⌘J, ⌘] or a notification left focus on the row
 * last clicked, and Space clicks a focused button. Focus now follows the open
 * chat (`moveRowFocusTo`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { moveRowFocusTo } from './AgentsSidebar';

function list(ids: string[]): HTMLElement {
  const nav = document.createElement('div');
  for (const id of ids) {
    const b = document.createElement('button');
    b.dataset.agentId = id;
    b.textContent = id;
    nav.appendChild(b);
  }
  document.body.appendChild(nav);
  return nav;
}

const row = (nav: HTMLElement, id: string) =>
  nav.querySelector<HTMLElement>(`[data-agent-id="${id}"]`)!;

describe('the sidebar row in focus follows the open chat', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('moves focus from the last clicked row to the open one', () => {
    const nav = list(['chief', 'builder', 'designer']);
    row(nav, 'builder').focus();
    // ⌘J opens Designer; Builder's row still had focus.
    moveRowFocusTo(nav, 'designer');
    expect(document.activeElement).toBe(row(nav, 'designer'));
    // Space now clicks Designer's own row: no switch.
    let clicked = '';
    nav.addEventListener('click', (e) => {
      clicked = (e.target as HTMLElement).dataset.agentId ?? '';
    });
    (document.activeElement as HTMLElement).click();
    expect(clicked).toBe('designer');
  });

  it('leaves the list when the open chat has no row shown (a room, a hidden agent)', () => {
    const nav = list(['chief', 'builder']);
    row(nav, 'builder').focus();
    moveRowFocusTo(nav, 'room:launch');
    expect(nav.contains(document.activeElement)).toBe(false);
  });

  it('never takes focus from the message box or anything outside the list', () => {
    const nav = list(['chief', 'builder']);
    const box = document.createElement('textarea');
    document.body.appendChild(box);
    box.focus();
    moveRowFocusTo(nav, 'builder');
    expect(document.activeElement).toBe(box);
  });

  it('does nothing when the focused row is already the open one', () => {
    const nav = list(['chief', 'builder']);
    row(nav, 'chief').focus();
    moveRowFocusTo(nav, 'chief');
    expect(document.activeElement).toBe(row(nav, 'chief'));
  });
});
