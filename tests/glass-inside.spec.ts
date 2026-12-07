import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Theme } from '../shared/types/appearance';
import { windowBaseFor } from '../shared/theme/themeCatalog';
import type { ChangedFileSummary, DiffManifest } from '../shared/types/gitDiff';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyItem, type NotifySnapshot } from '../shared/types/notify';
import type { TodoDetail, TodoListRow, TodoRecord } from '../shared/types/todos';
import { installElectronApiMock, gotoApp, type TodosMockOptions } from './electronApiMock';

/**
 * Inside the window (glass plan, D2). The surfaces inside the frame follow the
 * window base: in Approvals the sidebar and the open approval are platforms and
 * the list column sits on the window's base; Home, Settings, to-dos, a chat tab
 * and a diff view draw no dividing lines. Run in one sharp and one rounded
 * theme, light and dark.
 *
 * Captures land in the Playwright output folder, or in PANE_GLASS_SWEEP_DIR when
 * it is set (the PR's evidence run).
 */

const SWEEP_DIR = process.env.PANE_GLASS_SWEEP_DIR;
const THEMES: readonly Theme[] = ['folio', 'dark', 'light-rounded', 'dusk-oled'];

const now = new Date(0).toISOString();
const NOW = Date.now();
const HOUR = 3_600_000;
const project = { id: 711, name: 'pane', path: '/tmp/glass-inside/pane', active: true, created_at: now, updated_at: now };
const pane = {
  id: 'inside-pane', name: 'rate-limit-retries', worktreePath: '/tmp/glass-inside/pane/worktrees/rate-limit-retries', prompt: '', status: 'stopped',
  createdAt: now, lastActivity: now, output: [], jsonMessages: [], isRunning: false, permissionMode: 'ignore', projectId: project.id, displayOrder: 0,
  isFavorite: false, toolType: 'none', archived: false,
  gitStatus: { state: 'modified', ahead: 1, behind: 0, hasUncommittedChanges: true, hasUntrackedFiles: false, filesChanged: 2, additions: 5, deletions: 2, totalCommits: 1 },
};
const panels = [
  { id: 'inside-dock', sessionId: pane.id, type: 'terminal', title: 'Terminal', state: { isActive: false, hasBeenViewed: true, customState: { isInitialized: false } }, metadata: { createdAt: now, lastActiveAt: now, position: 0, permanent: true } },
  { id: 'inside-diff', sessionId: pane.id, type: 'diff', title: 'Diff', state: { isActive: false, hasBeenViewed: true }, metadata: { createdAt: now, lastActiveAt: now, position: 1, permanent: true } },
  {
    id: 'inside-chat', sessionId: pane.id, type: 'chat', title: 'Claude',
    state: { isActive: true, hasBeenViewed: true, customState: { agent: 'claude', launch: { kind: 'new' }, cwd: pane.worktreePath, status: 'idle' } },
    metadata: { createdAt: now, lastActiveAt: now, position: 2 },
  },
];

const changed = (file: string, extra: Partial<ChangedFileSummary> = {}): ChangedFileSummary => ({ path: file, kind: 'modified', additions: 3, deletions: 1, isBinary: false, ...extra });
const files = [changed('src/retry.ts'), changed('src/limits.ts', { additions: 2, deletions: 1 })];
const RETRY_PATCH = [
  'diff --git a/src/retry.ts b/src/retry.ts', '--- a/src/retry.ts', '+++ b/src/retry.ts', '@@ -1,4 +1,6 @@',
  ' export async function withRetry<T>(run: () => Promise<T>): Promise<T> {', '-  return run();', '+  for (let attempt = 0; attempt < 3; attempt++) {',
  '+    try { return await run(); } catch { await sleep(2 ** attempt * 100); }', '+  }', '+  return run();', ' }', '',
].join('\n');
const manifest: DiffManifest = {
  scope: { kind: 'session' }, files,
  resolvedBase: { kind: 'comparison-base', ref: 'main', hash: '1111111111111111111111111111111111111111' },
  resolvedTarget: { kind: 'working-tree' },
  stats: { additions: 5, deletions: 2, filesChanged: 2 },
};

const session = { id: 'spring', name: 'Spring sale launch', paneId: 'spring-pane' };
function approval(id: string, title: string, minutesAgo: number, extra: Partial<NotifyItem> = {}): NotifyItem {
  return {
    id, ui: 'options', title, state: 'waiting', createdAt: NOW - minutesAgo * 60_000, originKind: 'worker',
    context: 'Shoppers look for it in the account menu; the design system puts it in the footer.',
    source: { paneId: pane.id, panelId: 'inside-chat', name: 'rate-limit-retries', agent: 'Claude', session },
    choices: [
      { label: 'Account menu', detail: 'Where most shoppers look first', recommended: true },
      { label: 'Footer', detail: 'Matches the design system, easy to miss' },
      { label: 'Both', detail: 'Two places to keep in sync' },
    ],
    links: [{ label: 'Cover sheet', path: '/tmp/glass-inside/cover.html' }, { label: 'PR #1352', url: 'https://github.com/acme/shop/pull/1352' }],
    ...extra,
  };
}
const approvalItems = [
  approval('q5', 'Q-5 Toggle placement: where should the dark-mode switch go?', 12),
  approval('q6', 'Run the staging migration for rate-limit-retries?', 30, { ui: 'approve', choices: undefined }),
  approval('q7', 'Q-7: Merge #1352 now that CI is green?', 51),
];
function notifySnapshot(items: NotifyItem[]): NotifySnapshot {
  return {
    settings: { ...DEFAULT_NOTIFY_SETTINGS }, items, queue: items.map(item => item.id), hidden: [], strip: null, stripSurface: null,
    pausedUntil: null, shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [],
  };
}

function todoRecord(number: number, title: string): TodoRecord {
  return {
    number, ref: `T-${number}`, sessionId: `s-${number}`, parentNumber: null, title, summary: 'Render every paid invoice as a PDF and attach it to the receipt email.',
    doneWhen: [{ text: 'A paid invoice has a PDF within 10 s', met: true }, { text: 'The receipt email carries it', met: false }], state: 'in_progress',
    requester: { kind: 'person', name: 'you' }, projectId: project.id, agent: 'claude', assignee: null,
    createdBy: 'you', createdAt: NOW - 3 * HOUR, startedAt: NOW - 3 * HOUR, updatedAt: NOW, acceptedAt: null, closedAt: null,
    lastProgressAt: NOW, stuckSince: null, episodeReminders: 0, episodeRestarts: 0, stallsToday: 0, stallsDay: null, attachRemindedAt: null,
    workMs: 0, loadHold: null, loadHoldSince: null, loadOverride: null, stuckCardId: null,
  };
}
const todoRows: TodoListRow[] = [
  { todo: todoRecord(12, 'Invoice PDFs'), status: { status: 'working', reason: '' }, sessionName: 'Invoice PDFs', projectName: 'pane', machine: 'devbox' },
  { todo: todoRecord(13, 'Tax ID on invoices'), status: { status: 'idle', reason: 'not started' }, sessionName: 'Tax ID', projectName: 'pane', machine: 'devbox' },
];
function todos(): TodosMockOptions {
  const detail = (row: TodoListRow): TodoDetail => ({
    ...row, subTodos: [], attachments: [{ attachments: [] }], activity: [], approvalIds: [],
    chatTarget: { panelId: 'orch', name: 'orchestrator', kind: 'orchestrator' }, orchestrator: { panelId: 'orch', name: 'orchestrator', agentId: 'claude' },
    load: { gate: 'normal', canPause: true }, keepMoving: 'quiet 2m · 0 reminders',
  });
  return {
    snapshot: { rows: todoRows, gate: { state: 'normal', enabled: true, since: 0 }, machine: 'devbox', ownSessionIds: [] },
    details: { 12: detail(todoRows[0]), 13: detail(todoRows[1]) },
  };
}

async function openWindow(page: Page, theme: Theme, highContrast = false): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(({ themeId, hc }) => {
    window.localStorage.setItem('theme', themeId);
    if (hc) window.localStorage.setItem('high-contrast', 'true');
  }, { themeId: theme, hc: highContrast });
  await installElectronApiMock(page, {
    initialConfig: { theme, appearanceMode: 'fixed', highContrast },
    initialProjects: [project],
    initialSessions: [pane],
    initialPanels: panels,
    diffManifests: { session: manifest },
    fileDiffs: { 'session:src/retry.ts': { file: files[0], patch: RETRY_PATCH, status: 'changed' } },
    initialUiState: { expandedProjects: [project.id] },
    activeProjectId: project.id,
    notifySnapshot: notifySnapshot(approvalItems),
    todos: todos(),
    chatMessages: { 'inside-chat': [
      { id: 'u1', role: 'user', text: 'What is left before the sale?' },
      { id: 'a1', role: 'assistant', text: 'fix-checkout-race: tests pass. rate-limit-retries wants approval for a staging migration.' },
    ] },
  });
  await gotoApp(page);
  await expect(page.locator('[data-testid="sidebar"]').first()).toBeVisible({ timeout: 15_000 });
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.mouse.move(4, 4);
  await page.waitForTimeout(300);
  if (SWEEP_DIR) mkdirSync(SWEEP_DIR, { recursive: true });
  const file = SWEEP_DIR ? path.join(SWEEP_DIR, name) : testInfo.outputPath(name);
  await page.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

/**
 * Every neutral line drawn on some sides of a box but not all four, in the
 * window: a divider. Full outlines (cards, chips, fields) and coloured lines
 * (the selected tab, errors, focus) are not dividers. The terminal's own canvas
 * and anything under the sidebar (D1's) are left out.
 */
function dividers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const probe = document.createElement('div');
    document.body.append(probe);
    const neutral = new Set(['--color-border-primary', '--color-border-secondary'].map((token) => {
      probe.style.color = `var(${token})`;
      return getComputedStyle(probe).color;
    }));
    probe.remove();
    const app = document.querySelector('[data-pane-part="app"]');
    if (!app) throw new Error('no window');
    const found: string[] = [];
    for (const el of app.querySelectorAll<HTMLElement>('*')) {
      if (el.closest('.pane-sidebar-shell, .xterm, [data-testid="window-title-bar"]')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2 || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
      const drawn = (['Top', 'Right', 'Bottom', 'Left'] as const).filter((side) =>
        Number.parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0
        && style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== 'none'
        && neutral.has(style.getPropertyValue(`border-${side.toLowerCase()}-color`)));
      if (drawn.length === 0 || drawn.length === 4) continue;
      const id = el.dataset.testid ?? el.getAttribute('aria-label') ?? el.className.toString().slice(0, 80);
      found.push(`${el.tagName.toLowerCase()} ${id} (${drawn.join(',')})`);
    }
    return found;
  });
}

/** How Approvals draws its list column and the open approval. */
function approvalsFrame(page: Page) {
  return page.evaluate(() => {
    const list = document.querySelector<HTMLElement>('[data-testid="approvals-queue"]');
    const beside = document.querySelector<HTMLElement>('[data-testid="approvals-beside"]');
    // The reply field is the composer's frame (T-152), not the bare textarea inside it.
    const reply = document.querySelector<HTMLElement>('[data-pane-part="approval-composer"]');
    if (!list || !beside || !reply) throw new Error('Approvals is missing a region');
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'var(--color-window-base)';
    document.body.append(probe);
    const windowBase = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const listBox = list.getBoundingClientRect();
    const besideBox = beside.getBoundingClientRect();
    // The list's resize handle: both halves of its strip reach the pointer (nothing clips it).
    const handle = document.querySelector<HTMLElement>('[role="separator"][aria-label="Resize approvals list"]');
    const handleBox = handle?.getBoundingClientRect();
    const handleWhole = handleBox
      ? [handleBox.left + 1, handleBox.right - 1].every((x) => handle?.contains(document.elementFromPoint(x, handleBox.top + handleBox.height / 2)))
      : null;
    return {
      handleWhole,
      windowBase,
      listBackground: getComputedStyle(list).backgroundColor,
      besideBackground: getComputedStyle(beside).backgroundColor,
      besideRadius: Number.parseFloat(getComputedStyle(beside).borderTopLeftRadius) || 0,
      gap: besideBox.left - listBox.right,
      replyBackground: getComputedStyle(reply).backgroundColor,
      replyBorder: getComputedStyle(reply).borderTopColor,
    };
  });
}

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

/** The colour a point shows: the first painted background from the element there up. */
function paintedAt(page: Page, x: number, y: number): Promise<string> {
  return page.evaluate(([px, py]) => {
    for (let el = document.elementFromPoint(px, py); el; el = el.parentElement) {
      const color = getComputedStyle(el).backgroundColor;
      if (color !== 'rgba(0, 0, 0, 0)') return color;
    }
    return 'none';
  }, [x, y]);
}

for (const theme of THEMES) {
  const base = windowBaseFor(theme);

  test(`${theme} (${base}): Approvals, Home, Settings, to-dos, a chat tab and a diff`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await openWindow(page, theme);

    await page.getByRole('button', { name: /^Approvals/ }).first().click();
    await expect(page.getByTestId('notify-inbox')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Reply' })).toBeVisible();
    await capture(page, testInfo, `${theme}-approvals.png`);
    const frame = await approvalsFrame(page);
    if (base === 'layers') {
      // The list column has no platform: the window's base shows through it, and the open approval is a rounded platform beside it.
      expect(frame.listBackground).toBe(TRANSPARENT);
      expect(frame.besideRadius).toBeGreaterThan(0);
      expect(frame.gap).toBeGreaterThan(0);
    } else {
      expect(frame.listBackground).toBe(frame.windowBase);
      expect(frame.besideRadius).toBe(0);
    }
    expect(frame.besideBackground).not.toBe(frame.listBackground);
    expect(frame.handleWhole, 'the list resize handle is not clipped').toBe(true);
    // The reply box is a tinted field, not an outline.
    expect(frame.replyBackground).not.toBe(TRANSPARENT);
    expect(frame.replyBorder).toBe(TRANSPARENT);
    expect(await dividers(page), 'Approvals').toEqual([]);

    await page.getByRole('button', { name: 'Home', exact: true }).first().click();
    await capture(page, testInfo, `${theme}-home.png`);
    expect(await dividers(page), 'home').toEqual([]);

    await page.getByTestId('todos-nav').first().click();
    await expect(page.getByTestId('todos-view')).toBeVisible();
    await capture(page, testInfo, `${theme}-todos.png`);
    expect(await dividers(page), 'todos').toEqual([]);
    await page.locator('[data-testid="todo-row"][data-todo="12"]').first().click();
    await expect(page.getByTestId('todo-page')).toBeVisible();
    await capture(page, testInfo, `${theme}-todo-page.png`);
    expect(await dividers(page), 'todo-page').toEqual([]);

    await page.getByRole('button', { name: pane.name, exact: true }).first().click();
    await expect(page.getByRole('textbox', { name: 'Message Claude' })).toBeVisible();
    await capture(page, testInfo, `${theme}-chat.png`);
    // The details column is a tone step from the chat beside it, with no line between.
    const details = await page.locator('.pane-detail-panel').boundingBox();
    if (!details) throw new Error('no details column');
    expect(await paintedAt(page, details.x + details.width / 2, 500)).not.toBe(await paintedAt(page, details.x / 2 + 200, 500));
    expect(await dividers(page), 'chat').toEqual([]);

    await page.getByRole('tab', { name: 'Changes', exact: true }).click();
    await expect(page.getByRole('listbox', { name: 'Changed files' })).toBeVisible();
    await page.getByRole('option', { name: /src\/retry\.ts/ }).click();
    await expect(page.getByText('for (let attempt = 0; attempt < 3; attempt++) {')).toBeVisible();
    await capture(page, testInfo, `${theme}-diff.png`);
    expect(await dividers(page), 'diff').toEqual([]);

    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await capture(page, testInfo, `${theme}-settings.png`);
    expect(await dividers(page), 'settings').toEqual([]);
  });
}

test('High contrast draws the lines back, and the open approval keeps its border', async ({ page }) => {
  await openWindow(page, 'light-rounded', true);
  await page.getByRole('button', { name: /^Approvals/ }).first().click();
  await expect(page.getByRole('textbox', { name: 'Reply' })).toBeVisible();
  expect((await dividers(page)).length).toBeGreaterThan(0);
  const frame = await approvalsFrame(page);
  expect(frame.replyBorder).not.toBe(TRANSPARENT);
});
