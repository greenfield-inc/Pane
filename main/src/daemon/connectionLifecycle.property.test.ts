import { afterEach, describe, it, vi } from 'vitest';
import { ConnectionLifecycle, type ConnectionPhase, type RemoteTimer } from '../../../shared/remoteClient/connectionLifecycle';
import { RecoveryCycle } from '../../../shared/remoteClient/recoveryCycle';
import { assertSame, forAll, PROPERTY_TEST_TIMEOUT_MS, shorterLists, type Rng } from '../../../shared/testing/propertyTest';

const TIMERS = ['reconnect', 'heartbeat', 'deadline'] as const;
type TimerName = typeof TIMERS[number];

/** What a client does to its lifecycle, or what a timer's callback does when it fires. */
type Act =
  | { do: 'connect' | 'disconnect' | 'suspend' | 'resume' | 'stop' }
  | { do: 'arm' | 'clear'; timer: TimerName };
/** `fire` runs a pending timer (the `pick`-th, wrapping), whose callback then does `after`. */
type Step = Act | { do: 'fire'; pick: number; after?: Act };

function act(rng: Rng): Act {
  const kind = rng.int(0, 9);
  if (kind <= 3) return { do: 'arm', timer: rng.pick(TIMERS) };
  if (kind === 4) return { do: 'clear', timer: rng.pick(TIMERS) };
  return { do: rng.pick(['connect', 'disconnect', 'suspend', 'resume', 'stop'] as const) };
}

function step(rng: Rng): Step {
  return rng.bool(0.3) ? { do: 'fire', pick: rng.int(0, 5), after: rng.bool(0.6) ? act(rng) : undefined } : act(rng);
}

/** The phases and timers as the lifecycle's own comments describe them. */
class Model {
  phase: ConnectionPhase = 'disconnected';
  armed = new Set<TimerName>();

  /** What the call returns, where it returns anything. */
  apply(action: Act): boolean | undefined {
    switch (action.do) {
      case 'connect': this.phase = 'active'; this.armed.clear(); return undefined;
      case 'disconnect': this.phase = 'disconnected'; this.armed.clear(); return undefined;
      case 'suspend':
        if (this.phase !== 'active') return false;
        this.phase = 'suspended';
        this.armed.delete('reconnect');
        this.armed.delete('heartbeat');
        return true;
      case 'resume':
        if (this.phase !== 'suspended') return false;
        this.phase = 'active';
        return true;
      case 'stop':
        if (this.phase === 'disconnected') return false;
        this.phase = 'stopped';
        this.armed.clear();
        return true;
      case 'arm':
        if (this.phase !== 'active') return false;
        this.armed.add(action.timer);
        return true;
      case 'clear': this.armed.delete(action.timer); return undefined;
    }
  }
}

interface Scheduled { name: TimerName; callback: () => void; cancelled: boolean }

describe('ConnectionLifecycle, through any sequence of calls and timers', () => {
  it('keeps to its phases and never leaves a timer running that its phase must not run', async () => {
    await forAll({ runs: 300, seed: 0xc0de, generate: rng => rng.list(1, 60, () => step(rng)), shrink: shorterLists }, (steps) => {
      const pending: Scheduled[] = [];
      let arming: TimerName = 'reconnect';
      const lifecycle = new ConnectionLifecycle((callback): RemoteTimer => {
        const scheduled: Scheduled = { name: arming, callback, cancelled: false };
        pending.push(scheduled);
        return { cancel: () => { scheduled.cancelled = true; } };
      });
      const model = new Model();
      const run = (action: Act): boolean | undefined => {
        switch (action.do) {
          case 'connect': return void lifecycle.connect();
          case 'disconnect': return void lifecycle.disconnect();
          case 'clear': return void lifecycle.clear(action.timer);
          case 'arm':
            arming = action.timer;
            return lifecycle.arm(action.timer, () => {
              fired.push(action.timer);
              const next = afterFire;
              afterFire = undefined;
              if (next) assertSame(run(next), model.apply(next), `in a ${action.timer} callback, ${JSON.stringify(next)} returned`);
            }, 1_000);
          default: return lifecycle[action.do]();
        }
      };
      const fired: TimerName[] = [];
      let afterFire: Act | undefined;

      for (const next of steps) {
        if (next.do === 'fire') {
          // Only a timer nobody cancelled can fire: a cancelled one is gone from the real clock too.
          const live = pending.filter(scheduled => !scheduled.cancelled);
          if (live.length === 0) continue;
          const due = live[next.pick % live.length];
          pending.splice(pending.indexOf(due), 1);
          assertSame(model.armed.has(due.name), true, `a ${due.name} timer was left on the clock to fire`);
          model.armed.delete(due.name);
          afterFire = next.after;
          fired.length = 0;
          due.callback();
          assertSame(fired, [due.name], 'the callbacks that ran');
        } else {
          assertSame(run(next), model.apply(next), `${JSON.stringify(next)} returned`);
        }

        const live = pending.filter(scheduled => !scheduled.cancelled).map(scheduled => scheduled.name).sort();
        const after = `after ${JSON.stringify(next)}`;
        assertSame(lifecycle.phase, model.phase, `the phase ${after}`);
        assertSame(lifecycle.active, model.phase === 'active', `active ${after}`);
        assertSame(live, [...model.armed].sort(), `the timers on the clock ${after}`);
        assertSame(TIMERS.filter(timer => lifecycle.isArmed(timer)).sort(), live, `the timers it says are armed ${after}`);
        // The rules the two remote clients rely on, said outright.
        if (lifecycle.phase === 'disconnected' || lifecycle.phase === 'stopped') assertSame(live, [], `timers left running while ${lifecycle.phase}`);
        if (lifecycle.phase === 'suspended') assertSame(live.filter(timer => timer !== 'deadline'), [], 'timers left running while suspended');
      }
    });
  }, PROPERTY_TEST_TIMEOUT_MS);
});

describe('RecoveryCycle, for any budget and jitter', () => {
  afterEach(() => vi.useRealTimers());

  it('waits within its cap and its budget, gives up once the budget is spent, and starts over only on reset', async () => {
    vi.useFakeTimers();
    await forAll({
      runs: 300,
      seed: 0xbac0,
      generate: (rng) => {
        const durationMs = rng.int(1, 400_000);
        // A cap far under the budget only makes the same case longer.
        return { durationMs, maxDelayMs: rng.int(Math.ceil(durationMs / 100), 60_000), jitter: rng.list(64, 64, () => rng.next()) };
      },
    }, ({ durationMs, maxDelayMs, jitter }) => {
      vi.setSystemTime(1_800_000_000_000);
      let draw = 0;
      const cycle = new RecoveryCycle(() => jitter[draw++ % jitter.length], durationMs, maxDelayMs);
      for (const round of [1, 2]) {
        let waited = 0;
        for (let delay = cycle.nextDelay(); delay !== null; delay = cycle.nextDelay()) {
          assertSame(delay > 0 && delay <= maxDelayMs, true, `round ${round}: a wait of ${delay} ms is within the cap`);
          waited += delay;
          vi.setSystemTime(Date.now() + delay);
        }
        // Each wait is cut to what is left, so the tries end exactly when the budget does.
        assertSame(waited, durationMs, `round ${round}: the time waited before giving up`);
        vi.setSystemTime(Date.now() + maxDelayMs);
        assertSame(cycle.nextDelay(), null, `round ${round}: a try after giving up`);
        assertSame(cycle.remainingMs, 0, `round ${round}: the budget left`);
        cycle.reset();
      }
    });
  }, PROPERTY_TEST_TIMEOUT_MS);

  it('never shortens the wait from one try to the next while the jitter holds still, and starts short again after a reset', async () => {
    vi.useFakeTimers();
    await forAll({
      runs: 300,
      seed: 0x51de,
      generate: rng => ({ maxDelayMs: rng.int(1, 120_000), jitter: rng.next() }),
    }, ({ maxDelayMs, jitter }) => {
      vi.setSystemTime(1_800_000_000_000);
      const cycle = new RecoveryCycle(() => jitter, Number.POSITIVE_INFINITY, maxDelayMs);
      let previous = 0;
      let first = Number.NaN;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const delay = cycle.nextDelay() ?? Number.NaN;
        assertSame(delay >= previous && delay <= maxDelayMs, true, `try ${attempt} waits ${delay} ms after ${previous} ms`);
        if (attempt === 0) first = delay;
        previous = delay;
      }
      // Past the quick tries and the doubling, every wait is the cap, jittered down at most 20 %.
      assertSame(previous >= Math.floor(maxDelayMs * 0.8), true, `the last wait, ${previous} ms, is near the cap`);
      // A connection that came back starts the next outage from the first, short wait.
      cycle.reset();
      assertSame(cycle.nextDelay(), first, 'the first wait after a reset');
    });
  }, PROPERTY_TEST_TIMEOUT_MS);
});
