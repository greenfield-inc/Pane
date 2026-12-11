import { describe, it } from 'vitest';
import { assertSame, forAll, PROPERTY_TEST_TIMEOUT_MS, shorterLists, type Rng } from '../../../../../shared/testing/propertyTest';
import { isSavedUrlRequest, saveAnswered, type PendingSaves } from './browserNavigation';

// A browser tab saves each page it reaches; the host applies the saves in order, answers each, and
// sends the saved URL back in a panel update. The answer and the update travel apart, an update can
// be replaced by a later one before the tab renders it, a save can be refused, and someone else (an
// agent) can set the saved URL too. These play that out and hold the tab to two rules:
// its own save coming back never moves it, and someone else's request always does.

/** How long after a save's answer its update can still arrive: under the 5 s the tab allows. */
const UPDATE_WITHIN_MS = 4_000;
const GRACE_MS = 5_000;
const PAGES = ['/', '/about', '/docs', '/pricing'].map(path => `http://localhost:5173${path}`);

type Step =
  /** The person follows a link; the tab saves the page it reached. */
  | { do: 'follow'; page: number }
  /** The host takes the next save in line, and applies or refuses it. */
  | { do: 'host'; saves: boolean }
  /** The next answer reaches the tab. */
  | { do: 'answer' }
  /** The tab renders: it sees the latest of the next `take` updates. */
  | { do: 'render'; take: number }
  /** Someone else asks the tab for a page by setting its saved URL. */
  | { do: 'request'; page: number }
  | { do: 'wait'; ms: number };

function step(rng: Rng): Step {
  const kind = rng.int(0, 11);
  if (kind <= 2) return { do: 'follow', page: rng.int(0, 40) };
  if (kind <= 4) return { do: 'host', saves: rng.bool(0.75) };
  if (kind <= 6) return { do: 'answer' };
  if (kind <= 8) return { do: 'render', take: rng.int(1, 3) };
  if (kind === 9) return { do: 'request', page: rng.int(0, 40) };
  return { do: 'wait', ms: rng.pick([1, 400, 2_000, 4_999, 5_001, 20_000]) };
}

interface Save {
  sent: number;
  url: string;
  failed?: boolean;
  answeredAt?: number;
  /** A request for this save's page reached the tab while the save could still come back: the two can't be told apart. */
  mixedUp?: boolean;
}
interface Update { url: string; own?: Save }

/**
 * Plays `steps`. With `revisits` the person goes back to pages already saved, so two saves can
 * carry one URL; without, every followed link is a new page and each update names one save.
 */
function play(steps: readonly Step[], revisits: boolean): void {
  let now = 1_800_000_000_000;
  let fresh = 0;
  // The tab.
  const pendingSaves: PendingSaves = new Map();
  let shownUrl: string | undefined;
  let savedUrlSeen: string | undefined;
  let sent = 0;
  // The host and the two channels back.
  const saves: Save[] = [];
  const inLine: Save[] = [];
  const answers: Save[] = [];
  const updates: Update[] = [];
  /** The latest of the tab's own saves whose update it has rendered: the host applies saves in order, so no earlier one is coming. */
  let lastOwnSeen = 0;

  /** A save whose update may still be on its way, by what the tab can know. */
  const mayStillEcho = (save: Save) => (save.answeredAt === undefined || (!save.failed && now <= save.answeredAt + GRACE_MS))
    // Two saves of one page can't be told apart, so only a page saved once is known to be done with.
    && (revisits || save.sent > lastOwnSeen);
  const pageFor = (page: number) => {
    if (revisits) return PAGES[page % PAGES.length];
    fresh += 1;
    return `http://localhost:5173/page-${fresh}`;
  };

  for (const next of steps) {
    const at = `at ${JSON.stringify(next)}`;
    if (next.do === 'follow') {
      shownUrl = pageFor(next.page);
      // The tab saves only a page that differs from the saved one it knows of.
      if (shownUrl === savedUrlSeen) continue;
      const save: Save = { sent: sent += 1, url: shownUrl };
      pendingSaves.set(save.sent, { url: save.url });
      saves.push(save);
      inLine.push(save);
    } else if (next.do === 'host') {
      const save = inLine.shift();
      if (!save) continue;
      if (next.saves) updates.push({ url: save.url, own: save });
      else save.failed = true;
      answers.push(save);
    } else if (next.do === 'answer') {
      const save = answers.shift();
      if (!save) continue;
      save.answeredAt = now;
      saveAnswered(pendingSaves, save.sent, !save.failed, now);
    } else if (next.do === 'wait') {
      // An update follows its save's answer within seconds, so time stops short of losing one.
      const owed = updates.flatMap(update => (update.own?.answeredAt === undefined ? [] : [update.own.answeredAt + UPDATE_WITHIN_MS - now]));
      now += Math.max(0, Math.min(next.ms, ...owed));
    } else if (next.do === 'request') {
      // Any page, or one this tab saved before.
      updates.push({ url: !revisits && saves.length > 0 && next.page % 2 === 0 ? saves[next.page % saves.length].url : pageFor(next.page) });
    } else {
      const update = updates.splice(0, next.take).at(-1);
      // React runs the tab's check only when the saved URL it is given changed.
      if (!update || update.url === savedUrlSeen) continue;
      savedUrlSeen = update.url;
      const moved = isSavedUrlRequest(update.url, { shownUrl, pendingSaves, now });
      if (update.own) {
        lastOwnSeen = update.own.sent;
        if (!update.own.mixedUp) assertSame(moved, false, `the tab's own save of ${update.own.url} came back while it shows ${shownUrl}, ${at}: it moved`);
      } else if (saves.some(save => save.url === update.url && mayStillEcho(save))) {
        // A request for a page whose own save may still come back reads as that save, by design.
        // Whatever the tab made of it, the saves sent so far no longer line up with their updates.
        for (const save of saves) save.mixedUp = true;
      } else {
        assertSame(moved, update.url !== shownUrl, `someone asked for ${update.url} while the tab shows ${shownUrl}, ${at}: it moved`);
      }
      if (moved) shownUrl = update.url;
    }
  }
}

describe('a browser tab\'s saves and the updates they cause, in any order', () => {
  it('never sends the person back for its own save, and never ignores a request, when each page is saved once', async () => {
    await forAll({ runs: 400, seed: 0xb405e, generate: rng => rng.list(1, 60, () => step(rng)), shrink: shorterLists }, steps => play(steps, false));
  }, PROPERTY_TEST_TIMEOUT_MS);

  it('holds the same when the person goes back and forth between a few pages', async () => {
    await forAll({ runs: 400, seed: 0x5a7ed, generate: rng => rng.list(1, 60, () => step(rng)), shrink: shorterLists }, steps => play(steps, true));
  }, PROPERTY_TEST_TIMEOUT_MS);
});
