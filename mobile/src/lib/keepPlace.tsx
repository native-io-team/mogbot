/**
 * Reading back, what you're reading stays put while a message on screen
 * changes height.
 *
 * A picture's tile starts at 4:3 and takes the picture's own shape once it
 * loads (the Mac doesn't send sizes), and a code block or a table can settle
 * a frame late. In the inverted chat a row that grows pushes every message
 * above it up. `maintainVisibleContentPosition` (lib/follow.ts `HOLD`) was
 * meant to hold the rows on screen, and didn't: measured on the Simulator
 * (Long Rich, pictures served late, 27 Nov), a picture landing in the bottom
 * row moved the message being read 200 points up in one frame while the
 * offset never changed, standing still or mid-drag. Julian: "I always start
 * scrolling up and it jumps way too high."
 *
 * So, while you're reading back (let go of the newest line), a cell that
 * starts below the top of the pane (on screen, or below it) moves the list by
 * exactly what it grew: the messages above stay where they were and it opens
 * downward. A cell wholly above the pane moves nothing you can see. Following
 * the newest line, nothing changes: the newest stays on the composer and
 * older lines rise, as before.
 *
 * Content coordinates: the list is inverted, so a cell's `y` is its distance
 * from the newest end, the same scale as the scroll offset.
 */
import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import { View, type FlatListProps, type LayoutChangeEvent, type ViewProps } from 'react-native';

/** A cell where the list put it: its start from the newest end, and its height. */
export interface CellAt {
  y: number;
  height: number;
}

/** Below this a change is rounding, not a message changing size. */
const SETTLE = 1;

/**
 * How far to move the list after a cell changed from `before` to `now`: what
 * it grew when you're reading back and it starts below the top of the pane;
 * otherwise nothing.
 */
export function placeShift(
  before: CellAt | undefined,
  now: CellAt,
  offset: number,
  pane: number,
  pinned: boolean
): number {
  if (pinned || !before || pane <= 0) return 0;
  const grew = now.height - before.height;
  if (Math.abs(grew) < SETTLE) return 0;
  // Wholly above the pane: what grows there moves nothing on screen.
  if (before.y >= offset + pane) return 0;
  return grew;
}

type Scroller = { scrollToOffset: (p: { offset: number; animated?: boolean }) => void };

// FlatList also passes the row's index and item: not View props.
type CellProps = ViewProps & {
  cellKey?: string;
  index?: number;
  item?: unknown;
  onLayout?: (e: LayoutChangeEvent) => void;
};

type Report = (key: string, at: CellAt | null) => void;

/** FlatList's own type for it (its focus event isn't quite a View's). */
type ListCell = NonNullable<FlatListProps<unknown>['CellRendererComponent']>;

/**
 * The list's cell: what FlatList draws anyway (a View with its onLayout),
 * also telling the keeper where the cell is, and forgetting it when it
 * unmounts (a row mounted again starts over). Made once per list, so the
 * list keeps one stable cell type across renders.
 */
function cellFor(report: Report) {
  return function KeepPlaceCell({
    cellKey,
    onLayout,
    index: _index,
    item: _item,
    ...rest
  }: CellProps) {
    useEffect(() => (cellKey ? () => report(cellKey, null) : undefined), [cellKey]);
    return (
      <View
        {...rest}
        onLayout={(e) => {
          onLayout?.(e);
          if (cellKey) {
            const { y, height } = e.nativeEvent.layout;
            report(cellKey, { y, height });
          }
        }}
      />
    );
  };
}

export interface KeepPlace {
  /** The list's `CellRendererComponent`. */
  Cell: ListCell;
  /** Every scroll event's offset (`contentOffset.y`). */
  scrolled: (offset: number) => void;
}

export function useKeepPlace(
  list: RefObject<Scroller | null>,
  pinned: boolean,
  pane: number
): KeepPlace {
  const cells = useRef(new Map<string, CellAt>());
  const offset = useRef(0);
  const state = useRef({ pinned, pane });
  // eslint-disable-next-line react-hooks/refs -- the latest render's values, read by layout callbacks
  state.current = { pinned, pane };
  const report = useCallback<Report>(
    (key, at) => {
      if (!at) {
        cells.current.delete(key);
        return;
      }
      const before = cells.current.get(key);
      cells.current.set(key, at);
      const shift = placeShift(
        before,
        at,
        offset.current,
        state.current.pane,
        state.current.pinned
      );
      if (!shift) return;
      offset.current += shift;
      list.current?.scrollToOffset({ offset: offset.current, animated: false });
    },
    [list]
  );
  const scrolled = useCallback((y: number) => {
    offset.current = y;
  }, []);
  // eslint-disable-next-line react-hooks/refs -- the cell calls `report` only from onLayout, never while rendering
  const Cell = useMemo(() => cellFor(report) as unknown as ListCell, [report]);
  return useMemo(() => ({ Cell, scrolled }), [Cell, scrolled]);
}
