import { mkdtempSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { afterEach, expect, it } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { PANE_CLOUD_CHANNELS } from '../../../shared/types/paneCloud';
import { registerPaneCloudHandlers } from './paneCloud';

const previous = process.env.PANE_DIR;
let root = '';
afterEach(() => {
  if (previous === undefined) delete process.env.PANE_DIR; else process.env.PANE_DIR = previous;
  rmSync(root, { recursive: true, force: true });
});

function setup(): PaneCommandRegistry {
  root = mkdtempSync(path.join(os.tmpdir(), 'pane-cloud-owner-'));
  process.env.PANE_DIR = root;
  const registry = new PaneCommandRegistry();
  const services = {
    configManager: Object.assign(new EventEmitter(), { getConfig: () => ({}) }), databaseService: {}, sessionManager: {},
    orchestrationSessionManager: Object.assign(new EventEmitter(), { setPaneCloud: () => undefined, notifyPaneCloud: () => undefined, storedSessions: () => [] }),
  };
  // SAFETY: the handlers read only these members of the services, and ipcMain only for handle.
  registerPaneCloudHandlers({ handle: () => undefined } as never, services as never, registry);
  return registry;
}
const signal = new AbortController().signal;
const agent = { paneId: 'p', panelId: 't' };

it('changes, signs in or out and deletes for the owner’s own window alone', async () => {
  const registry = setup();
  const requests = [
    [PANE_CLOUD_CHANNELS.change, { kind: 'rule', group: null, to: 'acme' }, true], [PANE_CLOUD_CHANNELS.signIn], [PANE_CLOUD_CHANNELS.signOut],
    [PANE_CLOUD_CHANNELS.deleteSaved, { sessions: [], organization: 'acme' }],
  ] as const;
  for (const [channel, ...args] of requests) {
    const others = [
      registry.invokeConnected(channel, args, signal, agent), registry.invokeConnected(channel, args, signal), registry.invokeRemote(channel, args),
      registry.invokeRemote(channel, args, { teammate: 'omar@example.com' }), registry.invokeRemote(channel, args, { owner: 'own', caller: agent }),
    ];
    for (const answer of others) expect(await answer).toMatchObject({ success: false, code: 'ERR_PANE_CLOUD_OWNER' });
    for (const answer of [registry.invoke(channel, args), registry.invokeRemote(channel, args, { owner: 'own' })]) expect(await answer).not.toMatchObject({ code: 'ERR_PANE_CLOUD_OWNER' });
  }
});

it('reads saved Sessions for the owner’s own window alone, never for an agent, a phone or a teammate', async () => {
  const registry = setup();
  const ids = { organization: 'acme', session: 'pay' };
  const requests = [
    [PANE_CLOUD_CHANNELS.sessions, { organization: 'acme' }], [PANE_CLOUD_CHANNELS.search, { organization: 'acme', q: 'refund' }], [PANE_CLOUD_CHANNELS.session, ids],
    [PANE_CLOUD_CHANNELS.messages, { ...ids, conversation: 'lead', from: 0, limit: 10 }], [PANE_CLOUD_CHANNELS.file, { ...ids, file: { id: 'plan', path: 'plan.md', size: 1 } }],
  ] as const;
  for (const [channel, ...args] of requests) {
    const others = [registry.invokeConnected(channel, args, signal, agent), registry.invokeConnected(channel, args, signal), registry.invokeRemote(channel, args), 
      registry.invokeRemote(channel, args, { teammate: 'omar@example.com' }), registry.invokeRemote(channel, args, { owner: 'own', caller: agent })];
    for (const answer of others) expect(await answer).toMatchObject({ success: false, code: 'ERR_PANE_CLOUD_OWNER' });
    // The switch is off here, so the window's own request gets that far and no further.
    expect(await registry.invoke(channel, args)).toMatchObject({ success: false, code: 'ERR_PANE_CLOUD_OFF' });
  }
  expect(await registry.invoke(PANE_CLOUD_CHANNELS.session, [{ organization: 'acme', session: '../globex' }])).toMatchObject({ success: false, error: expect.stringContaining('expected an id') });
});
