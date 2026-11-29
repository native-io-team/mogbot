/**
 * The height a card fits itself to. With no pinned question the list fills the
 * pane's whole box, so that box is the answer; the list's own `onLayout` can
 * report a first, tiny height (60 on the web build, seen on a cold open) and
 * never correct it, which fitted every pending card's detail down to
 * `MIN_DETAIL`: the command being approved cut to two lines. With the pin
 * showing, the list is what's left of the box, so its own reading stands.
 */
export function paneHeight(listHeight: number, roomHeight: number, pinned: boolean): number {
  return !pinned && roomHeight > 0 ? roomHeight : listHeight;
}
