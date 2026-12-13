/**
 * Computes the next index when cycling through an array with wrap-around.
 *
 * Returns -1 for an empty array. A `currentIndex` of -1 (nothing selected)
 * gives 0 in either direction.
 */
export function cycleIndex(
  currentIndex: number,
  arrayLength: number,
  direction: 'next' | 'prev'
): number {
  if (arrayLength === 0) return -1;
  if (currentIndex === -1) return 0;

  return direction === 'next'
    ? (currentIndex + 1) % arrayLength
    : (currentIndex - 1 + arrayLength) % arrayLength;
}
