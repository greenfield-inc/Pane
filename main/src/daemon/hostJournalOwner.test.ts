import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { expect, it, onTestFinished, vi } from 'vitest';
import { getAppDirectory } from '../utils/appDirectory';
import { createPaneDaemonHost } from './bootstrap';
import { PaneCommandRegistry } from './commandRegistry';
import { PaneDaemonServer } from './server';

it.each([
  { socket: 'free', appends: true },
  { socket: 'taken by another Pane', appends: false },
])('with the daemon socket $socket, the host appends journal events to the log: $appends', async ({ appends }) => {
  const home = mkdtempSync(path.join(tmpdir(), 'pane-home-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, home);
  vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
  vi.stubEnv('PANE_DISABLE_TAILSCALE', '1');
  const journalPath = path.join(getAppDirectory(), 'workspace-journal.json');
  for (const file of [journalPath, `${journalPath}.log`]) rmSync(file, { force: true });
  if (!appends) {
    const other = new PaneDaemonServer(new PaneCommandRegistry(), getAppDirectory());
    await other.start();
    onTestFinished(() => other.stop());
  }

  const host = await createPaneDaemonHost({
    app, getMainWindow: () => null, getPtyHostRuntime: () => null,
    mode: 'headless', restoreSpotlights: false, startRemoteTransport: false,
  });
  try {
    for (const reason of ['a', 'b']) host.services.workspaceJournal.appendPaneEntry('worker', { kind: 'agent.busy', source: 'agent', reason });
    expect(existsSync(journalPath)).toBe(true);
    expect(existsSync(`${journalPath}.log`)).toBe(appends);
  } finally {
    await host.shutdown();
  }
});
