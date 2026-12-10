// Property tests without a dependency: a seeded generator, a runner that names the failing seed,
// and shrinking for cases built from a list. Every case comes from `seed + run`, so a failure
// replays alone with `forAll({ seed: <the seed it printed>, runs: 1, ... })`.

/** A property test's timeout: its hundreds of cases take a second or two, and a loaded CI runner gets room. */
export const PROPERTY_TEST_TIMEOUT_MS = 60_000;

/** A deterministic source of random values (mulberry32). */
export interface Rng {
  /** A float in [0, 1). */
  next(): number;
  /** An integer from `min` to `max`, both included. */
  int(min: number, max: number): number;
  /** True with probability `chance`. */
  bool(chance?: number): boolean;
  pick<T>(items: readonly T[]): T;
  /** `min` to `max` values, each from `make`. */
  list<T>(min: number, max: number, make: () => T): T[];
  /** `min` to `max` of `fragments`, joined. */
  text(fragments: readonly string[], min: number, max: number): string;
}

export function rngFrom(seed: number): Rng {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)];
  const list = <T>(min: number, max: number, make: () => T): T[] => Array.from({ length: int(min, max) }, make);
  return {
    next,
    int,
    bool: (chance = 0.5) => next() < chance,
    pick,
    list,
    text: (fragments, min, max) => list(min, max, () => pick(fragments)).join(''),
  };
}

/** Splits `text` at random places into chunks of 1 to `maxChunk` units. Joined, the chunks are `text`. */
export function randomChunks<T extends { length: number; slice(start: number, end: number): T }>(rng: Rng, whole: T, maxChunk: number): T[] {
  const chunks: T[] = [];
  for (let at = 0; at < whole.length;) {
    const size = rng.int(1, maxChunk);
    chunks.push(whole.slice(at, at + size));
    at += size;
  }
  return chunks;
}

/** `text` quoted, with the characters a terminal would hide (controls, zero-width, byte order marks) as escapes. */
export function showText(text: string): string {
  return JSON.stringify(text).replace(/[\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/gu, hidden => `\\u${hidden.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * Fails with `label` unless the two values are the same once written as JSON (so objects must list
 * their keys in one order). For a check made thousands of times a case, where `expect` is too slow.
 */
export function assertSame<T>(actual: T, expected: T, label: string): void {
  const got = JSON.stringify(actual);
  const want = JSON.stringify(expected);
  if (got !== want) throw new Error(`${label}: expected ${want}, got ${got}`);
}

/** Shorter lists to try in place of a failing one: halves first, then the list less each one element. */
export function* shorterLists<T>(list: readonly T[]): Generator<T[]> {
  if (list.length > 3) {
    const half = Math.ceil(list.length / 2);
    yield list.slice(0, half);
    yield list.slice(half);
  }
  for (let index = list.length - 1; index >= 0; index -= 1) yield [...list.slice(0, index), ...list.slice(index + 1)];
}

type Outcome = { ok: true } | { ok: false; error: unknown };

interface PropertyOptions<T> {
  /** How many cases to check. */
  runs: number;
  /** The first case's seed; case `n` uses `seed + n`. */
  seed: number;
  generate: (rng: Rng) => T;
  /** Smaller cases to try once one fails; the smallest that still fails is the one reported. */
  shrink?: (value: T) => Iterable<T>;
  /** The failing case as the report prints it. JSON by default. */
  show?: (value: T) => string;
}

const SHRINK_TRIES = 2_000;

/**
 * Checks `property` on `runs` generated cases. It holds when it returns (or resolves); it fails by
 * throwing. The first failure is shrunk, then thrown with its seed and the case, so the report alone
 * reproduces it.
 */
export async function forAll<T>(options: PropertyOptions<T>, property: (value: T) => void | Promise<void>): Promise<void> {
  const attempt = async (value: T): Promise<Outcome> => {
    try {
      await property(value);
      return { ok: true };
    } catch (error) {
      return { ok: false, error };
    }
  };
  for (let run = 0; run < options.runs; run += 1) {
    const seed = options.seed + run;
    let value = options.generate(rngFrom(seed));
    const first = await attempt(value);
    if (first.ok) continue;
    let error = first.error;
    let tries = 0;
    for (let smaller = true; smaller && options.shrink;) {
      smaller = false;
      for (const candidate of options.shrink(value)) {
        if ((tries += 1) > SHRINK_TRIES) break;
        const outcome = await attempt(candidate);
        if (outcome.ok) continue;
        value = candidate;
        error = outcome.error;
        smaller = true;
        break;
      }
    }
    const shown = (options.show ?? (failing => JSON.stringify(failing)))(value);
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Property failed at seed ${seed} (case ${run + 1} of ${options.runs}).\nSmallest failing case: ${shown}\n${reason}`, { cause: error });
  }
}
