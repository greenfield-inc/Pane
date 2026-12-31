interface Flight<Result> {
  running: Promise<Result>;
  /** The one run that follows this one, shared by every call made meanwhile. */
  again?: Promise<Result>;
}

/**
 * Runs `read` one at a time for each `key`. A call made during a run gets the run after it, so its
 * answer is never older than the call, and any number of calls cost that one run.
 */
export function singleFlight<Key extends object, Result>(read: (key: Key) => Promise<Result>): (key: Key) => Promise<Result> {
  const flights = new WeakMap<Key, Flight<Result>>();
  const start = (key: Key): Promise<Result> => {
    const flight: Flight<Result> = { running: read(key) };
    flights.set(key, flight);
    const settled = () => { if (!flight.again) flights.delete(key); };
    flight.running.then(settled, settled);
    return flight.running;
  };
  return key => {
    const flight = flights.get(key);
    if (!flight) return start(key);
    const next = () => start(key);
    flight.again ??= flight.running.then(next, next);
    return flight.again;
  };
}
