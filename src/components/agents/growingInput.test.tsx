/**
 * H-55: a room's message box at 800px. Once the words wrapped they moved to a
 * wider row of their own, fit on one line there, so the box "unwrapped",
 * went back to the narrow row, wrapped again, and React stopped the room with
 * "Maximum update depth exceeded". Wrapping is sticky until the box is empty,
 * as the main composer's is.
 */
import { render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useGrowingInput } from './AgentComposer';

function Box({ draft }: { draft: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const wrapped = useGrowingInput(ref, draft);
  // inline-style-ok: the one-line height under test (20px, no padding) is the fixture's whole
  // point: the hook reads it back through getComputedStyle, so it must live on the element.
  const oneLine = { lineHeight: '20px', paddingTop: '0px', paddingBottom: '0px' };
  return <textarea ref={ref} readOnly value={draft} data-wrapped={wrapped} style={oneLine} />;
}

const scrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
afterEach(() => {
  if (scrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeight);
});

/** The threshold: three lines on the narrow row, one on the wide row it moves to. */
function atTheThreshold() {
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.wrapped === 'true' ? 20 : 60;
    },
  });
}

describe('useGrowingInput (H-55)', () => {
  it('stays wrapped where its own row fits the words on one line, instead of looping', () => {
    atTheThreshold();
    const { container, rerender } = render(
      <Box draft="@Finance @Social Posts can you two line up" />
    );
    const box = () => container.querySelector('textarea')!;
    expect(box().dataset.wrapped).toBe('true');
    // More words: still on its own row, no flip back.
    rerender(<Box draft="@Finance @Social Posts can you two line up the launch email?" />);
    expect(box().dataset.wrapped).toBe('true');
  });

  it('goes back to one line when the box is emptied', () => {
    atTheThreshold();
    const { container, rerender } = render(<Box draft="@Finance @Social Posts can you two" />);
    rerender(<Box draft="" />);
    expect(container.querySelector('textarea')!.dataset.wrapped).toBe('false');
  });
});
