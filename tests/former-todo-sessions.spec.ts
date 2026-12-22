import { expect, test, type Page } from '@playwright/test';
import type { MachineState } from '../shared/types/machineConnections';
import type { JsonValue } from '../shared/validation/boundaryDecoder';
import { openSearch, results } from './commandPaletteFixture';
import { gotoApp, installElectronApiMock } from './electronApiMock';

// To-dos is removed. A to-do's Session is an ordinary Session: listed once in the sidebar, in All machines and
// in Search, also when an older computer still sends the to-do's number with it. Nothing of To-dos is left to
// open, though the saved setting is still on and the host still answers the to-do channels.

const AT = '2026-10-30T08:00:00Z';
const project = (id: number, name: string, sessions: JsonValue[]) => ({ id, name, path: `/code/${name}`, remoteUrl: `git@github.com:acme/${name}.git`, created_at: AT, updated_at: AT, sessions, folders: [] });
const pane = (id: string, name: string) => ({ id, name, worktreePath: `/w/${id}`, prompt: '', status: 'stopped' as const, createdAt: AT, lastActivity: AT, output: [], jsonMessages: [], projectId: 1, gitStatus: { state: 'clean' as const } });
const record = (id: string, name: string, paneIds: string[], todoNumber?: number) => ({
  id, name, agent: 'claude' as const, archived: false, todoNumber,
  panelIds: { claude: `${id}-claude`, codex: `${id}-codex`, cursor: `${id}-cursor` }, internalSessionId: `${id}-owner`,
  goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [], activity: [], revision: 1,
  associations: paneIds.map(paneId => ({ paneId, panelIds: [], attachedAt: AT })), createdAt: AT, updatedAt: AT,
});
const plain = record('billing', 'Billing rewrite', []);
const former = record('invoices', 'T-26 · Invoice PDFs', ['p1'], 26);
const formerElsewhere = record('keys', 'T-4 · Rotate deploy keys', ['b1'], 4);

const machines: MachineState[] = [
  { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
  { id: 'build', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null },
];
const lists = (projects: JsonValue[], sessions: JsonValue[]) => ({
  'sessions:get-all-with-projects': { success: true, data: projects },
  'orchestration-sessions:list': { success: true, data: { sessions } },
  'panels:agent-statuses': { success: true, data: [] },
  'permission:getPending': { success: true, data: [] },
  'notify:remote-snapshot': null,
});

async function open(page: Page, preferences: Record<string, string> = {}): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installElectronApiMock(page, {
    initialPreferences: preferences,
    initialProjects: [{ id: 1, name: 'acme-web', path: '/code/acme-web', active: true, created_at: AT, updated_at: AT }],
    initialSessions: [pane('p1', 'invoice-pdfs')],
    initialConfig: { todosEnabled: true },
    todos: { snapshot: { rows: [], gate: { state: 'normal', enabled: true, since: 0 }, machine: 'studio-mac', ownSessionIds: ['invoices'] }, details: {} },
    computers: [{ id: 'build', label: 'build-box', routes: [{ id: 'public:https://build.test', kind: 'public', source: 'manual', baseUrl: 'https://build.test', token: 't' }] }],
    machineConnections: { machines, reads: {
      local: lists([project(1, 'acme-web', [pane('p1', 'invoice-pdfs')])], [plain, former]),
      build: lists([project(1, 'infra', [pane('b1', 'rotate-keys')])], [formerElsewhere]),
    } },
  });
  await page.addInitScript(sessions => {
    const list = async () => ({ success: true, data: { sessions, selectedSessionId: 'billing' } });
    Object.assign(window.electronAPI, { orchestrationSessions: { ...window.electronAPI.orchestrationSessions, list, select: list } });
  }, [plain, former]);
  await gotoApp(page);
}

test("the sidebar and Search list a to-do's former Session once, and nothing of To-dos is left", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('orchestration-session-billing')).toHaveCount(1);
  await expect(page.getByTestId('orchestration-session-invoices')).toHaveCount(1);
  await expect(page.getByTestId('orchestration-session-invoices')).toContainText('T-26 · Invoice PDFs');
  await expect(page.getByTestId('todos-nav')).toHaveCount(0);
  await expect(page.getByTestId('todos-view')).toHaveCount(0);

  const search = await openSearch(page);
  await search.fill('Invoice PDFs');
  await expect(results(page).getByRole('option', { name: /T-26 · Invoice PDFs/ })).toHaveCount(1);
  await search.fill('to-dos');
  await expect(results(page).getByRole('option', { name: /to-dos/i })).toHaveCount(0);
});

test("All machines lists this computer's and an older computer's former to-do Sessions once each", async ({ page }) => {
  await open(page, { sidebar_all_machines: 'true' });
  await expect(page.getByTestId('all-machines-sidebar')).toBeVisible();
  const rows = page.getByTestId('all-machines-session-row');
  await expect(rows.filter({ hasText: 'Billing rewrite' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'T-26 · Invoice PDFs' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'T-4 · Rotate deploy keys' })).toHaveCount(1);
  await expect(page.getByTestId('todos-nav')).toHaveCount(0);
});
