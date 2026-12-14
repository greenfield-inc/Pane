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
    /** Page times (performance.now) of the launch's first frame, the press and its removal; see recordLaunchTimes. */
    __launchTimes?: { first: number | null; press: number | null; removed: number | null };
  }
}

/**
 * Records, from the page's first script, when the launch drew its first frame (the ground's own colour
 * goes then), when the test pressed (the test sets `press`) and when the launch left the page.
 */
async function recordLaunchTimes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const times = { first: null as number | null, press: null as number | null, removed: null as number | null };
    window.__launchTimes = times;
    let seen = false;
    new MutationObserver(() => {
      const ground = document.getElementById('pane-launch-intro');
      if (ground) {
        seen = true;
        if (times.first === null && ground.style.background === 'transparent') times.first = performance.now();
      } else if (seen && times.removed === null) {
        times.removed = performance.now();
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
  });
}

/** How long the launch's scene runs after its first frame before its own fade (launchScene.ts SCENE_END_S). */
const SCENE_MS = 3_800;
/** A press later than this after the first frame leaves too little of the scene to tell a skip from its end. */
const LATEST_TELLING_PRESS_MS = 2_000;

/**
 * Checks that a skip, not the launch's own end, removed it. Unskipped, the launch goes 4.25 s after its
 * first frame (the scene, then a 0.45 s fade), so a fixed wait after the press can pass on a slow page
 * even when the animation never heard the skip; removal before the scene's end cannot. A press before the
 * first frame skips in the page itself (its own 0.18 s fade); one too late to tell is recorded, not passed
 * off as proof.
 */
async function expectSkipEndedLaunch(page: Page, testInfo: TestInfo): Promise<void> {
  const times = await page.evaluate(() => window.__launchTimes!);
  if (times.press === null || times.removed === null) throw new Error(`The launch times are incomplete: ${JSON.stringify(times)}`);
  if (times.first === null || times.first > times.press) {
    testInfo.annotations.push({ type: 'launch skip', description: 'pressed before the first frame was on screen' });
    expect(times.removed - times.press).toBeLessThan(SCENE_MS);
    return;
  }
  const pressedAfter = Math.round(times.press - times.first);
  if (pressedAfter > LATEST_TELLING_PRESS_MS) {
    testInfo.annotations.push({ type: 'launch skip not proven', description: `pressed ${pressedAfter} ms after the first frame, too late to tell a skip from the launch's own end` });
    return;
  }
  expect(times.removed - times.first).toBeLessThan(SCENE_MS);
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
    await page.waitForFunction(() => !!window.__paneLaunchIntro);
    expect(await pressAndReadPointerEvents(page, 'a')).toBe('none');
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
      testInfo.annotations.push({ type: 'launch skip not proven', description: 'the launch had played out before the click' });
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
    // Timed from its first drawn frame (the ground's own colour goes then), not from the worker's start.
    await page.waitForFunction(() => {
      const ground = document.getElementById('pane-launch-intro');
      return !ground || ground.style.background === 'transparent';
    });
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
