// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CreateSessionDialog } from './CreateSessionDialog';
import ProjectSettings from './ProjectSettings';
import { AIAgentsSettings } from './settings/categories/AIAgentsSettings';
import { DEFAULT_SETTINGS_PREFERENCES } from '../types/settings';

const project = { id: 7, name: 'Garden', active: true, path: '/garden', created_at: '', updated_at: '' };
const create = vi.fn(async () => ({ success: true }));
const update = vi.fn(async () => ({ success: true }));
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', {
    dialog: { openDirectory: async () => ({ success: true, data: '/shared library' }) },
    sessions: { create },
    config: { getSessionPreferences: async () => ({ success: true, data: { showAdvanced: true } }) },
    projects: {
      update,
      getAll: async () => ({ success: true, data: [project] }),
      listBranches: async () => ({ success: true, data: [{ name: 'main', isCurrent: true }] }),
      detectConfig: async () => ({ success: false }),
      getEnvVars: async () => ({ success: true, data: [] }),
    },
    git: { detectBranch: async () => ({ success: true, data: 'main' }) },
  });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function chooseAuto() {
  const group = document.querySelector('[role="radiogroup"][aria-label="Claude permissions"]');
  const buttons = Array.from(group!.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
  expect(buttons.map(button => button.textContent)).toEqual(expect.arrayContaining(['Bypass', 'Auto', 'Approve']));
  await act(async () => buttons.find(button => button.textContent === 'Auto')!.click());
}

it('saves Auto as the app default from AI & Agents', async () => {
  const saveConfig = vi.fn(async () => true);
  await act(async () => root.render(<AIAgentsSettings onDirtyChange={() => {}} persistence={{
    config: {}, isLoading: false, configError: null, fetchConfig: async () => ({}), saveConfig,
    runSave: async () => true, saveStates: {}, reportSaveError: () => {},
    preferences: DEFAULT_SETTINGS_PREFERENCES, preferencesLoading: false, savePreference: async () => true,
  }} />));
  await chooseAuto();
  expect(saveConfig).toHaveBeenCalledWith('claude-permissions', { defaultPermissionMode: 'auto' });
});

it('saves Auto for just this repository', async () => {
  await act(async () => root.render(<ProjectSettings project={project} isOpen onClose={() => {}} onUpdate={() => {}} onDelete={() => {}} />));
  await chooseAuto();
  await act(async () => Array.from(document.querySelectorAll('button')).find(button => button.textContent.includes('Save Changes'))!.click());
  expect(update).toHaveBeenCalledWith('7', { default_permission_mode: 'auto' });
});

it('adds a read-only folder, changes its access and removes an existing folder in Project Settings', async () => {
  const saved = { ...project, extra_directories: [{ path: '/old', editable: true }] };
  await act(async () => root.render(<ProjectSettings project={saved} isOpen onClose={() => {}} onUpdate={() => {}} onDelete={() => {}} />));
  const click = (label: string) => act(async () => Array.from(document.querySelectorAll('button')).find(button => button.textContent.includes(label))!.click());
  await click('Add folder');
  const access = document.querySelector<HTMLSelectElement>('select[aria-label="Access to /shared library"]')!;
  expect(access.value).toBe('read');
  await act(async () => {
    access.value = 'edit';
    access.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Remove /old"]')!.click());
  await click('Save Changes');
  expect(update).toHaveBeenCalledWith('7', { extra_directories: [{ path: '/shared library', editable: true }] });
});

it('submits Auto with the new Pane', async () => {
  await act(async () => root.render(<CreateSessionDialog projectId={7} initialSessionName="garden" isOpen onClose={() => {}} />));
  await chooseAuto();
  await act(async () => document.querySelector('form')!.requestSubmit());
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 7, permissionMode: 'auto' }));
});
