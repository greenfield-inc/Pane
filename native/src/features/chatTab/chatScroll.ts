import type { LegendListState } from '@legendapp/list/react-native';

import type { ChatPlace } from './chatPlaces';

/** How far the newest message may sit below the fold before the chat offers Latest. */
const LATEST_AFTER = 160;

/** Whether the chat is scrolled far enough up that its newest message is out of reach: it then offers Latest. */
export function awayFromLatest({ contentOffset, contentSize, layoutMeasurement }: {
  contentOffset: { y: number };
  contentSize: { height: number };
  layoutMeasurement: { height: number };
}): boolean {
  return contentSize.height - (contentOffset.y + layoutMeasurement.height) > LATEST_AFTER;
}

/** What the list says of itself, for finding the row at the top of the screen. */
type Shown = Pick<LegendListState, 'data' | 'start' | 'scroll' | 'positionAtIndex'>;

/** The place a chat stands at. `above` is what the list draws before its first row: its top padding and header. */
export function placeShown({ data, start, scroll, positionAtIndex }: Shown, above: number): ChatPlace | undefined {
  // SAFETY: the chat's list holds chat rows, which all have a key.
  const row = data[start] as { key: string } | undefined;
  return row && { row: row.key, into: scroll - above - positionAtIndex(start) };
}

/** Where the list opens to stand at `place` again, or undefined when its row is no longer in the chat. */
export function openingAt(rows: readonly { key: string }[], place: ChatPlace | undefined): { index: number; viewOffset: number } | undefined {
  const index = place ? rows.findIndex(row => row.key === place.row) : -1;
  // The list takes the offset off the row's position, so a place inside the row is a negative one.
  return place && index >= 0 ? { index, viewOffset: -place.into } : undefined;
}
