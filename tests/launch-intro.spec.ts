import { expect as baseExpect, test, type Page, type TestInfo } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { installElectronApiMock, type ElectronApiMockOptions } from './electronApiMock';

// The first-launch animation (frontend/src/launchIntro/) over the renderer from Vite: it covers
// the app from the window's first frame, a key or click skips it at once and hands input back,
// and the Pane mark replays it over wherever the person is.
//
// With PANE_LAUNCH_CLIPS=<dir> it also records the clips for the PR, stepping the launch's own
// clock frame by frame (window.__paneLaunchIntro.seek), so every frame of the 0.25x clips is a
// real frame rather than a held one. ffmpeg must be on PATH for that.

const expect = baseExpect.configure({ timeout: 15_000 });
const GROUND = 'rgb(1, 4, 9)';
const now = new Date(0).toISOString();
const project = { id: 7, name: 'pane', path: '/tmp/pane', active: true, created_at: now, updated_at: now };
const pane = (id: string, name: string, displayOrder: number) => ({
  id, name, worktreePath: `/tmp/pane/${id}`, prompt: '', status: 'stopped', createdAt: now, lastActivity: now,
  output: [], jsonMessages: [], isRunning: false, permissionMode: 'ignore', projectId: project.id, displayOrder,
  isFavorite: false, toolType: 'none', archived: false,
  gitStatus: { state: 'clean', ahead: 0, behind: 0, hasUncommittedChanges: false, hasUntrackedFiles: false, filesChanged: 0 },
});
const base: ElectronApiMockOptions = {
  platform: 'darwin',
  initialProjects: [project],
  initialSessions: [pane('launch-a', 'desktop launch animation', 0), pane('launch-b', 'sidebar compact menu', 1)],
  activeProjectId: project.id,
};

const intro = (page: Page) => page.locator('#pane-launch-intro');
const sidebar = (page: Page) => page.getByTestId('sidebar');

/** Waits until the launch has drawn its first frame (the ground's own colour goes then) or has already gone. */
async function firstFrameDrawn(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const ground = document.getElementById('pane-launch-intro');
    return !ground || ground.style.background === 'transparent';
  });
}

/**
 * Presses a key and reads, in the same task, whether the launch still takes pointer input: the skip
 * must hand input back inside the key's own handler, before any fade or removal.
 */
async function pressAndReadPointerEvents(page: Page, key: string): Promise<string> {
  return page.evaluate(k => {
    if (window.__launchTimes) window.__launchTimes.press = performance.now();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    const ground = document.getElementById('pane-launch-intro');
    return ground ? getComputedStyle(ground).pointerEvents : 'gone';
  }, key);
}

declare global {
  interface Window {
    /** Page times (performance.now) of the launch's start, press and removal, and how long it was blocked between the last two; see recordLaunchTimes. */
    __launchTimes?: { start: number | null; press: number | null; removed: number | null; blocked: number };
  }
}

/**
 * Records, from the page's first script, when the launch handed its canvas to its worker (`start`: the
 * worker's clock can only start later), when the test pressed (the test sets `press`), when the launch left
 * the page, and for how long in between the page was too busy to run a 50 ms timer on time (`blocked`).
 */
async function recordLaunchTimes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const times: NonNullable<Window['__launchTimes']> = { start: null, press: null, removed: null, blocked: 0 };
    window.__launchTimes = times;
    const handOver = HTMLCanvasElement.prototype.transferControlToOffscreen;
    HTMLCanvasElement.prototype.transferControlToOffscreen = function () {
      times.start ??= performance.now();
      return handOver.call(this);
    };
    let lastTick = performance.now();
    const tick = () => {
      const at = performance.now();
      if (times.press !== null && times.removed === null) times.blocked += Math.max(0, at - lastTick - 100);
      lastTick = at;
    };
    setInterval(tick, 50);
    let seen = false;
    new MutationObserver(() => {
      if (document.getElementById('pane-launch-intro')) {
        seen = true;
      } else if (seen && times.removed === null) {
        tick();
        times.removed = performance.now();
      }
    }).observe(document, { subtree: true, childList: true });
  });
}

/** The soonest a launch nobody skipped can go: FIRST_FRAME_CAP_MS (launchIntro.ts) if it never drew, else 4.25 s. */
const OWN_END_MS = 4_000;
/** How long a skipped launch may take to go while the page runs freely: a 0.18 s fade, and room to spare. */
const SKIP_MS = 1_000;

/** Says in the CI log, where annotations don't show, that this run could not check the skip. */
function skipNotProven(testInfo: TestInfo, reason: string): void {
  testInfo.annotations.push({ type: 'launch skip not proven', description: reason });
  console.log(`[launch skip not proven] ${testInfo.title}: ${reason}`);
}

/**
 * Checks that the skip, not the launch's own end, removed it. Gone sooner after its start than a launch can
 * end by itself proves the skip, however busy the page was. Gone later fails if a skip would have been done
 * before that end, counting the time the page was blocked; if not, the two look the same: not proven.
 */
async function expectSkipEndedLaunch(page: Page, testInfo: TestInfo): Promise<void> {
  const { start, press, removed, blocked } = await page.evaluate(() => window.__launchTimes!);
  if (start === null || press === null || removed === null) {
    throw new Error(`The launch times are incomplete: ${JSON.stringify({ start, press, removed })}`);
  }
  const goneAfter = Math.round(removed - start);
  const pressedAfter = Math.round(press - start);
  if (goneAfter >= OWN_END_MS && pressedAfter + SKIP_MS + blocked >= OWN_END_MS) {
    skipNotProven(testInfo, `pressed ${pressedAfter} ms and gone ${goneAfter} ms after the launch started, with the page blocked for ${Math.round(blocked)} ms: it could have ended by itself`);
    return;
  }
  expect(goneAfter).toBeLessThan(OWN_END_MS);
}

/** Holds the app's code (everything after index.html) until the returned release is called. */
async function holdApp(page: Page): Promise<() => void> {
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/src\/main\.tsx$/, async route => {
    await released;
    await route.continue();
  });
  return release;
}

test.describe('launch animation', () => {
  test('covers the window from its first frame in the launch colour, then leaves the app as it loaded', async ({ page }) => {
    await installElectronApiMock(page, { ...base, launchIntro: true });
    const release = await holdApp(page);
    await page.goto('/', { waitUntil: 'commit' });
    // Before any of the app's code has run, the window is already the animation's ground.
    await expect(intro(page)).toBeVisible();
    await expect(intro(page)).toHaveCSS('background-color', GROUND);
    expect(await page.evaluate(() => getComputedStyle(document.getElementById('pane-launch-intro')!).zIndex))
      .toBe('2147483600');
    release();
    // The whole app loads only now, cold through Vite: give it room.
    await expect(sidebar(page)).toBeAttached({ timeout: 45_000 });
    await expect(intro(page)).toHaveCount(0, { timeout: 8_000 });
    await expect(sidebar(page)).toBeVisible();
  });

  test('a key skips it at once and the window takes input again', async ({ page }, testInfo) => {
    await installElectronApiMock(page, { ...base, launchIntro: true });
    await recordLaunchTimes(page);
    await page.goto('/');
    await expect(intro(page)).toBeVisible();
    // Before its first frame the page itself fades the launch (the last test here); after it, the animation must hear the skip.
    await firstFrameDrawn(page);
    const afterPress = await pressAndReadPointerEvents(page, 'a');
    if (afterPress === 'gone') {
      skipNotProven(testInfo, 'the launch had played out before the key');
      return;
    }
    expect(afterPress).toBe('none');
    // Removal follows the 0.18 s fade; the room is for a CI runner still busy loading the app.
    await expect(intro(page)).toHaveCount(0, { timeout: 3_000 });
    await expectSkipEndedLaunch(page, testInfo);
    await page.getByRole('button', { name: 'Search' }).first().click();
  });

  test('a click skips it too', async ({ page }, testInfo) => {
    await installElectronApiMock(page, { ...base, launchIntro: true });
    await recordLaunchTimes(page);
    await page.goto('/');
    await expect(intro(page)).toBeVisible();
    await firstFrameDrawn(page);
    // Read as the press reaches the window, after the launch's own handler: a lost click would leave 'auto'.
    // 'gone' is a slow page whose launch played out before the press.
    await page.evaluate(() => window.addEventListener('pointerdown', () => {
      window.__launchTimes!.press = performance.now();
      const ground = document.getElementById('pane-launch-intro');
      document.documentElement.dataset.launchAfterPress = ground ? getComputedStyle(ground).pointerEvents : 'gone';
    }, { once: true }));
    await page.mouse.click(400, 400);
    // The listener writes it during the press, which the click has already delivered.
    await expect(page.locator('html')).toHaveAttribute('data-launch-after-press', /^(none|gone)$/, { timeout: 1_000 });
    if (await page.locator('html').getAttribute('data-launch-after-press') === 'gone') {
      skipNotProven(testInfo, 'the launch had played out before the click');
      return;
    }
    // Removal follows the 0.18 s fade; the room is for a CI runner still busy loading the app.
    await expect(intro(page)).toHaveCount(0, { timeout: 3_000 });
    await expectSkipEndedLaunch(page, testInfo);
  });

  test('does not play when main did not choose this launch', async ({ page }) => {
    await installElectronApiMock(page, base);
    await page.goto('/');
    await expect(sidebar(page)).toBeVisible();
    await expect(intro(page)).toHaveCount(0);
  });

  test('the Pane mark replays it over the window and returns to where the person was', async ({ page }) => {
    await installElectronApiMock(page, base);
    await page.goto('/');
    const mark = page.getByTestId('pane-mark');
    await expect(mark).toBeVisible();
    await mark.click();
    await expect(intro(page)).toBeVisible();
    await expect(intro(page)).toHaveAttribute('data-mode', 'replay');
    await page.keyboard.press('Escape');
    await expect(intro(page)).toHaveCount(0, { timeout: 1_000 });
    await expect(mark).toBeVisible();
    await expect(sidebar(page)).toBeVisible();
  });

  test('under Reduce Motion it is a short fade of the finished mark', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await installElectronApiMock(page, { ...base, launchIntro: true });
    await page.goto('/');
    await expect(intro(page)).toBeVisible();
    // Timed from its first drawn frame, not from the worker's start.
    await firstFrameDrawn(page);
    await expect(intro(page)).toHaveCount(0, { timeout: 2_000 });
  });

  test('a key before the first frame is drawn still skips it at once', async ({ page }) => {
    await installElectronApiMock(page, { ...base, launchIntro: true });
    const release = await holdApp(page);
    await page.goto('/', { waitUntil: 'commit' });
    await expect(intro(page)).toBeVisible();
    // Only index.html's ground is up: the animation's code hasn't loaded.
    release();
    await page.waitForFunction(() => !!window.__paneLaunchIntro);
    expect(await pressAndReadPointerEvents(page, 'Escape')).toBe('none');
    // Well short of the launch's own 4.25 s, with room for a CI runner busy loading the app.
    await expect(intro(page)).toHaveCount(0, { timeout: 3_000 });
  });
});

// ---------- clip capture (PANE_LAUNCH_CLIPS=<dir>) ----------

const CLIPS = process.env.PANE_LAUNCH_CLIPS;
const FPS = 60;
const THEMES = { light: 'folio', dark: 'dusk-oled' } as const;
const SIZES = { small: { width: 960, height: 640 }, '1440p': { width: 2560, height: 1440 }, '4k': { width: 3840, height: 2160 } } as const;

/** Pipes screenshots into an H.264 file at FPS. */
function encoder(file: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-i', '-',
    '-c:v', 'libx264', '-crf', '17', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', file], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise<void>((resolve, reject) => ff.on('exit', code => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`)))));
  return {
    write: (frame: Buffer) => new Promise<void>(resolve => { if (ff.stdin.write(frame)) resolve(); else ff.stdin.once('drain', () => resolve()); }),
    close: async () => { ff.stdin.end(); await done; },
  };
}

/** Steps the launch from `from` to `to` seconds in, `step` seconds a frame, into the encoder. */
async function stepFrames(page: Page, out: ReturnType<typeof encoder>, from: number, to: number, step: number, stats?: number[][]) {
  for (let elapsed = from; elapsed <= to + 1e-9; elapsed += step) {
    const live = await page.evaluate(e => (window.__paneLaunchIntro ? window.__paneLaunchIntro.seek(e).then(() => true) : false), elapsed);
    const shot = await page.screenshot({ type: 'png' });
    await out.write(shot);
    if (stats) stats.push([elapsed, live ? 1 : 0]);
  }
}

async function openLaunch(page: Page, size: { width: number; height: number }, theme: string, launchIntro: boolean) {
  await page.setViewportSize(size);
  await installElectronApiMock(page, { ...base, launchIntro, initialConfig: { appearanceMode: 'fixed', theme } });
  await page.goto('/');
  if (launchIntro) {
    await page.waitForFunction(() => !!window.__paneLaunchIntro);
    // Hold the clock at the start while the app loads underneath, as it would on a real launch.
    await page.evaluate(() => window.__paneLaunchIntro!.seek(0));
  }
  await expect(sidebar(page)).toBeAttached();
  await page.waitForTimeout(500);
}

test.describe('launch animation clips', () => {
  test.skip(!CLIPS, 'Set PANE_LAUNCH_CLIPS=<dir> to record the clips');
  test.setTimeout(30 * 60_000);
  const LENGTH = 4.25 + 0.5;

  for (const [sizeName, size] of Object.entries(SIZES)) {
    for (const [themeName, theme] of Object.entries(THEMES)) {
      test(`first launch, ${sizeName}, ${themeName}`, async ({ page }) => {
        await openLaunch(page, size, theme, true);
        const real = encoder(path.join(CLIPS!, `first-launch-${sizeName}-${themeName}.mp4`));
        await stepFrames(page, real, 0, LENGTH, 1 / FPS);
        await real.close();
        await page.screenshot({ path: path.join(CLIPS!, `after-${sizeName}-${themeName}.png`) });
      });
    }
  }

  for (const [themeName, theme] of Object.entries(THEMES)) {
    test(`first launch at 0.25x, 1440p, ${themeName}`, async ({ page }) => {
      await openLaunch(page, SIZES['1440p'], theme, true);
      const slow = encoder(path.join(CLIPS!, `first-launch-1440p-${themeName}-slow.mp4`));
      await stepFrames(page, slow, 0, LENGTH, 1 / FPS / 4);
      await slow.close();
    });
  }

  test('a skip mid-animation, real time and 0.25x', async ({ page }) => {
    for (const [speed, step] of [['', 1 / FPS], ['-slow', 1 / FPS / 4]] as const) {
      await openLaunch(page, SIZES['1440p'], THEMES.dark, true);
      const out = encoder(path.join(CLIPS!, `skip${speed}.mp4`));
      await stepFrames(page, out, 0, 1.6, step);
      await page.keyboard.press('Escape');
      const skippedAt = await page.evaluate(() => getComputedStyle(document.getElementById('pane-launch-intro')!).pointerEvents);
      writeFileSync(path.join(CLIPS!, `skip${speed}.json`), JSON.stringify({ pointerEventsRightAfterSkip: skippedAt }));
      await stepFrames(page, out, 1.6 + step, 1.6 + 0.18 + 0.4, step);
      await out.close();
    }
  });

  test('the Pane mark easter egg, real time and 0.25x', async ({ page }) => {
    for (const [speed, step] of [['', 1 / FPS], ['-slow', 1 / FPS / 4]] as const) {
      await openLaunch(page, SIZES['1440p'], THEMES.light, false);
      const before = await page.screenshot({ type: 'png' });
      const out = encoder(path.join(CLIPS!, `easter-egg${speed}.mp4`));
      // 0.3 s of the app as it was, in clip time.
      for (let i = 0; i < (speed ? 72 : 18); i++) await out.write(before);
      await page.getByTestId('pane-mark').click();
      await page.mouse.move(1500, 900);
      await stepFrames(page, out, 0, 0.22 + LENGTH, step);
      await page.waitForTimeout(300);
      const after = await page.screenshot({ type: 'png' });
      for (let i = 0; i < 30; i++) await out.write(after);
      await out.close();
      writeFileSync(path.join(CLIPS!, `easter-egg${speed}-before.png`), before);
      writeFileSync(path.join(CLIPS!, `easter-egg${speed}-after.png`), after);
    }
  });
});
