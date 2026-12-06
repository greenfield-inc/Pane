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
