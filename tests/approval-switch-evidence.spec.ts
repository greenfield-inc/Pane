import { expect, test, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyItem, type NotifySnapshot } from '../shared/types/notify';

// Evidence for the approval-switch motion options (not a CI spec; playwright.approval-switch.config.ts).
// The real Approvals screen, from a fixture snapshot. Every Web Animation is created paused and
// driven by a virtual clock stepped 1/60 s per frame, so each saved frame is an exact frame of
// the motion at that instant: slow motion is real frames, not a slowed video.

const OPTION = process.env.APPROVAL_MOTION ?? '0';
const OUT = process.env.APPROVAL_SWITCH_OUT ?? path.resolve('tmp/approval-switch');
const FRAME = 1000 / 60;

const project = { id: 1, name: 'bloom-mono', path: '/tmp/bloom-mono', active: true, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' };
const pane = (id: string, name: string) => ({
  id, name, projectId: 1, worktreePath: `/tmp/${name}`, prompt: '', status: 'stopped', createdAt: '2026-01-01T00:00:00.000Z',
  lastActivity: '2026-01-01T00:00:00.000Z', output: [], jsonMessages: [], permissionMode: 'ignore', toolType: 'none', archived: false, isHidden: false, isFavorite: false,
});
const session = { id: 'session-launch', name: 'Launch', paneId: 'session-launch-pane' };
const MINUTE = 60_000;

function item(id: string, minutesAgo: number, fields: Partial<NotifyItem>): NotifyItem {
  return {
    id, ui: 'options', title: '', state: 'waiting', createdAt: Date.now() - minutesAgo * MINUTE,
    source: { paneId: 'pane-auth', panelId: 'panel-auth', name: 'auth-refactor', agent: 'Claude', session },
    ...fields,
  };
}

const items: NotifyItem[] = [
  item('a1', 2, {
    title: 'Which session store should the refactor use?',
    context: 'The current Redis store logs everyone out on each deploy. All three pass the auth tests.',
    choices: [
      { label: 'Postgres table', detail: 'No new infrastructure. One migration.', recommended: true },
      { label: 'Keep Redis', detail: 'Persistence in each environment.' },
      { label: 'Stateless JWT', detail: 'No server-side sign-out.' },
    ],
    links: [{ label: 'plan.html', path: '/tmp/auth-refactor/plan.html' }],
  }),
  item('a2', 5, {
    ui: 'approve', title: 'Apply migration 0042 to staging?', context: 'Adds one nullable column. Staging only; production waits for your go.',
    source: { paneId: 'pane-billing', panelId: 'panel-billing', name: 'billing-migration', agent: 'Codex', session },
  }),
  item('a3', 8, {
    title: 'Okta sign-out: two choices before the cover sheet is approved',
    context: 'The one-day check passed: option A holds (5 of 5 checks, 2 with caveats the plan absorbs).',
    questions: [
      { title: 'With Require SSO off, does someone Okta removes keep their password session?', choices: [{ label: 'Keep it', recommended: true }, { label: 'Sign them out everywhere' }] },
      { title: 'When Require SSO is on, whose password sessions end?', why: 'Same rule as SSO sign-in.', choices: [{ label: 'Everyone on the domain', recommended: true }, { label: 'Only the account’s members' }] },
    ],
    source: { paneId: 'pane-okta', panelId: 'panel-okta', name: 'okta-sso-account', agent: 'Claude', session },
  }),
  item('a4', 12, {
    title: 'Merge #1521 once the follow-up review passes?', context: 'The follow-up review checks only the fix commit. CI is green; merging unblocks P3.',
    choices: [{ label: 'Merge when green', recommended: true }, { label: 'Wait for me' }],
    source: { paneId: 'pane-review', panelId: 'panel-review', name: 'p2-review', agent: 'Claude', session },
  }),
  item('a5', 21, {
    title: 'Show the version badge in the web footer too?', context: 'The badge ships in the app header today.',
    choices: [{ label: 'Yes, footer too' }, { label: 'Header only', recommended: true }],
    source: { paneId: 'pane-docs', panelId: 'panel-docs', name: 'docs-changelog', agent: 'Cursor', session },
  }),
];

function snapshot(list: NotifyItem[]): NotifySnapshot {
  return {
    settings: { ...DEFAULT_NOTIFY_SETTINGS }, items: list, queue: list.filter((entry) => entry.state === 'waiting').map((entry) => entry.id), hidden: [],
    strip: null, stripSurface: null, pausedUntil: null, shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [],
  };
}

type Step = { at: number; key: string };

/** The moment, in virtual ms: step on, back, three quick presses (interrupting), back, then ⇧↩ sends the recommended answers. */
interface Moment { steps: Step[]; end: number; reduced?: boolean }

const MOMENTS = {
  switch: {
    steps: [
      { at: 400, key: 'ArrowRight' }, { at: 1000, key: 'ArrowLeft' },
      { at: 1600, key: 'ArrowRight' }, { at: 1660, key: 'ArrowRight' }, { at: 1720, key: 'ArrowRight' },
      { at: 2400, key: 'ArrowLeft' },
      { at: 3000, key: 'Shift+Enter' },
    ],
    end: 3800,
  },
  reduced: { steps: [{ at: 300, key: 'ArrowRight' }, { at: 800, key: 'ArrowLeft' }], end: 1300, reduced: true },
} satisfies Record<string, Moment>;

declare global {
  interface Window { __approvalClock: { tick: (ms: number) => void } }
}

async function installClock(page: Page): Promise<void> {
  await page.addInitScript((option) => {
    window.localStorage.setItem('pane.approvalMotion', option);
    const created: Array<{ animation: Animation; born: number }> = [];
    let now = 0;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
      const animation = animate.apply(this, args);
      animation.pause();
      animation.currentTime = 0;
      created.push({ animation, born: now });
      return animation;
    };
    window.__approvalClock = {
      tick: (ms: number) => {
        now = ms;
        for (const entry of created) {
          if (entry.animation.playState !== 'paused') continue;
          const end = Number(entry.animation.effect?.getComputedTiming().endTime ?? 0);
          const local = ms - entry.born;
          if (local >= end) entry.animation.finish();
          else entry.animation.currentTime = local;
        }
      },
    };
  }, OPTION);
}

for (const [name, moment] of Object.entries<Moment>(MOMENTS)) {
  test(`approval switch: ${name} (option ${OPTION})`, async ({ page }) => {
    test.skip(name === 'reduced' && OPTION === '0', 'today has no motion to reduce');
    test.setTimeout(240_000);
    await installClock(page);
    if (moment.reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
    await installElectronApiMock(page, {
      initialProjects: [project],
      initialSessions: [pane('pane-auth', 'auth-refactor'), pane('pane-billing', 'billing-migration'), pane('pane-okta', 'okta-sso-account'), pane('pane-review', 'p2-review'), pane('pane-docs', 'docs-changelog')],
      initialUiState: { expandedProjects: [1], repositoriesSectionExpanded: true },
      notifySnapshot: snapshot(items),
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoApp(page);
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    await expect(column.getByTestId('approval-title')).toHaveText(items[0].title);
    // Keys belong to the column: focus it on its title, as a click on the card does.
    await column.getByTestId('approval-title').click();
    await page.mouse.move(2, 790);
    await page.waitForTimeout(800);
    const box = await column.boundingBox();
    if (!box) throw new Error('approval column not on screen');
    const clip = { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.floor(box.width / 2) * 2, height: Math.floor(box.height / 2) * 2 };
    const dir = path.join(OUT, `option${OPTION}`, name);
    await mkdir(dir, { recursive: true });
    const pending = [...moment.steps];
    const frames = Math.ceil(moment.end / FRAME);
    const log: string[] = [];
    for (let frame = 0; frame <= frames; frame += 1) {
      const t = frame * FRAME;
      while (pending.length > 0 && pending[0].at <= t) {
        const step = pending.shift();
        if (!step) break;
        await page.evaluate((ms) => window.__approvalClock.tick(ms), step.at);
        await page.keyboard.press(step.key);
        // Send resolves through a promise before the column moves on.
        await page.waitForTimeout(step.key.includes('Enter') ? 120 : 30);
        log.push(`${step.at}ms ${step.key} -> pager ${await page.getByTestId('approval-pager').innerText()}`);
      }
      await page.evaluate((ms) => window.__approvalClock.tick(ms), t);
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.screenshot({ path: path.join(dir, `f${String(frame).padStart(4, '0')}.png`), clip });
    }
    await writeFile(path.join(dir, 'log.txt'), `${log.join('\n')}\nclip ${JSON.stringify(clip)}\n`);
  });
}
