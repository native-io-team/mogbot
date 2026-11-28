/**
 * Reading back, a message on screen that grows (a picture loading) keeps the
 * messages above it in place (lib/keepPlace). The numbers are the Simulator's
 * (27 Nov, Long Rich): offset 400, a 668-point pane, the bottom row's picture
 * landing and growing it from 224 to 424 points moved what you were reading
 * 200 points up.
 */
import { fireEvent, render } from '@testing-library/react-native';
import { useEffect, type ComponentType } from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import { placeShift, useKeepPlace, type KeepPlace } from '../src/lib/keepPlace';

const PANE = 668;

describe('placeShift', () => {
  it('reading back, a picture landing in the bottom row moves the list by what it grew', () => {
    expect(placeShift({ y: 234, height: 224 }, { y: 234, height: 424 }, 400, PANE, false)).toBe(
      200
    );
  });

  it('a row on screen above it too, and a shrinking one moves it back', () => {
    expect(placeShift({ y: 600, height: 100 }, { y: 600, height: 180 }, 400, PANE, false)).toBe(80);
    expect(placeShift({ y: 600, height: 180 }, { y: 600, height: 100 }, 400, PANE, false)).toBe(
      -80
    );
  });

  it('following the newest line, nothing moves (the newest stays on the composer)', () => {
    expect(placeShift({ y: 0, height: 224 }, { y: 0, height: 424 }, 0, PANE, true)).toBe(0);
  });

  it('a row wholly above the pane, a first layout, or rounding: nothing', () => {
    expect(placeShift({ y: 1100, height: 224 }, { y: 1100, height: 424 }, 400, PANE, false)).toBe(
      0
    );
    expect(placeShift(undefined, { y: 234, height: 424 }, 400, PANE, false)).toBe(0);
    expect(placeShift({ y: 234, height: 224 }, { y: 234, height: 224.4 }, 400, PANE, false)).toBe(
      0
    );
  });

  it('a row only moved by another (same height) is not counted again', () => {
    expect(placeShift({ y: 458, height: 90 }, { y: 658, height: 90 }, 400, PANE, false)).toBe(0);
  });
});

describe('useKeepPlace with the list cell', () => {
  const layout = (height: number, y: number) => ({
    nativeEvent: { layout: { x: 0, y, width: 370, height } },
  });

  async function setup(pinned: boolean, onLayout?: () => void) {
    const scrollToOffset = jest.fn();
    const list = { current: { scrollToOffset } };
    const held: { keep?: KeepPlace } = {};
    function Chat({ shown = true }: { shown?: boolean }) {
      const keep = useKeepPlace(list, pinned, PANE);
      useEffect(() => {
        held.keep = keep;
      });
      // As FlatList draws it, plus a testID to find it by.
      const Cell = keep.Cell as unknown as ComponentType<Record<string, unknown>>;
      return shown ? (
        <Cell cellKey="lr_4996" index={3} item={{}} style={null} testID="cell" onLayout={onLayout}>
          {null}
        </Cell>
      ) : null;
    }
    const r = await render(<Chat />);
    return {
      keep: held.keep!,
      scrollToOffset,
      cell: () => r.getByTestId('cell'),
      show: (shown: boolean) => r.rerender(<Chat shown={shown} />),
    };
  }

  it('reading back: the list moves by the growth, from where it was scrolled to', async () => {
    const { keep, scrollToOffset, cell } = await setup(false);
    await fireEvent(cell(), 'layout', layout(224, 234));
    keep.scrolled(400);
    await fireEvent(cell(), 'layout', layout(424, 234));
    expect(scrollToOffset).toHaveBeenCalledTimes(1);
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 600, animated: false });
  });

  it('following the newest line: never moved', async () => {
    const { keep, scrollToOffset, cell } = await setup(true);
    await fireEvent(cell(), 'layout', layout(224, 234));
    keep.scrolled(0);
    await fireEvent(cell(), 'layout', layout(424, 234));
    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it('a row mounted again starts over: its first layout moves nothing', async () => {
    const { keep, scrollToOffset, cell, show } = await setup(false);
    await fireEvent(cell(), 'layout', layout(424, 234));
    keep.scrolled(400);
    await show(false);
    await show(true);
    await fireEvent(cell(), 'layout', layout(224, 234));
    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it('the cell still hands FlatList its own layout', async () => {
    const onLayout = jest.fn();
    const { cell } = await setup(false, onLayout);
    await fireEvent(cell(), 'layout', layout(50, 0));
    expect(onLayout).toHaveBeenCalledTimes(1);
  });
});

it('the chat list uses the keeper: its cell and every scroll offset', () => {
  const src = readFileSync(join(__dirname, '../src/components/ChatView.tsx'), 'utf8');
  expect(src).toContain('CellRendererComponent={keep.Cell}');
  expect(src).toContain('keep.scrolled(e.nativeEvent.contentOffset.y)');
  expect(src).toMatch(/useKeepPlace\(list, follow\.pinned, listHeight\)/);
});
