import { expect, test } from '@playwright/test';
import { boot, openSearch, PANES, results } from './commandPaletteFixture';

const gitStatus = { state: 'ahead', ahead: 1, behind: 0, totalCommits: 1, hasUncommittedChanges: true, hasUntrackedFiles: false, filesChanged: 1 };
const panes = PANES.map(pane => pane.id === 'p-spotlight' ? { ...pane, status: 'stopped', gitStatus } : pane);
const initialPanels = ['waiting', 'agent'].map(id => ({ id, sessionId: 'p-spotlight', type: 'terminal', title: id, state: { customState: { isCliPanel: true, agentType: 'claude' } }, metadata: {} }));

for (const state of ['working', 'idle'] as const) {
  test(`Git actions beside an agent that is ${state} while another tab waits`, async ({ page }) => {
    await boot(page, { panes, initialPanels, agentStatuses: [{ sessionId: 'p-spotlight', panelId: 'waiting', state: 'blocked' }, { sessionId: 'p-spotlight', panelId: 'agent', state }] });
    for (const name of ['Stash', 'Commit', 'Undo Commit', 'Pull', 'Merge', 'Fetch', 'Push']) {
      const enabled = state === 'idle' || name === 'Fetch' || name === 'Push';
      await expect(page.getByRole('button', { name: new RegExp(`^${name}`) }).first()).toBeEnabled({ enabled });
    }
    await page.keyboard.press('ControlOrMeta+Shift+K');
    if (state === 'working') {
      await (await openSearch(page)).fill('Git: Commit');
      await expect(results(page).getByRole('option', { name: /Git: Commit/ })).toBeDisabled();
    }
    await expect(page.getByLabel('Title', { exact: true })).toHaveCount(state === 'idle' ? 1 : 0);
  });
}
