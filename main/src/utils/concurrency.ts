/**
 * Run `worker` over `items`, at most `limit` at a time, preserving input order in the returned array.
 * Stops dispatching new items if any worker rejects, and propagates the first rejection.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];

  const boundedLimit = limit === Infinity
    ? items.length
    : Number.isFinite(limit)
      ? Math.max(1, Math.floor(limit))
      : 1;
  const laneCount = Math.min(boundedLimit, items.length);
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;

  const lanes = Array.from({ length: laneCount }, async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  });

  await Promise.all(lanes);
  return results;
}
