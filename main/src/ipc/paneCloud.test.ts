import { EventEmitter } from 'events';
import type { IpcMain } from 'electron';
import { expect, it } from 'vitest';
import { PANE_CLOUD_CHANNELS, type PaneCloudState } from '../../../shared/types/paneCloud';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { registerPaneCloudHandlers } from './paneCloud';
import type { AppServices } from './types';

class SignedOutCloud extends EventEmitter {
  signIn = undefined;
  state = (): PaneCloudState => ({ on: true, available: true, noGroup: null, neverProjects: [] });
  readAccount = async () => undefined;
  change = () => [];
  startSignIn = this.state;
  signOut = async () => this.state();
  deleteSaved = async () => [];
}

it('reads saved Sessions for this computer’s own window only, never for a phone, a teammate or another computer', async () => {
  const registry = new PaneCommandRegistry();
  const ipcMain: Pick<IpcMain, 'handle'> = { handle: () => undefined };
  // SAFETY: binding a channel only calls handle, and a given cloud needs no services.
  registerPaneCloudHandlers(ipcMain as IpcMain, {} as AppServices, registry, new SignedOutCloud());
  const ids = { organization: 'acme', session: 'pay' };
  const requests = {
    [PANE_CLOUD_CHANNELS.sessions]: { organization: 'acme' },
    [PANE_CLOUD_CHANNELS.search]: { organization: 'acme', q: 'refund' },
    [PANE_CLOUD_CHANNELS.session]: ids,
    [PANE_CLOUD_CHANNELS.messages]: { ...ids, conversation: 'lead', from: 0, limit: 10 },
    [PANE_CLOUD_CHANNELS.file]: { ...ids, file: { id: 'plan', path: 'plan.md', size: 1 } },
  };
  for (const [channel, request] of Object.entries(requests)) {
    expect(await registry.invokeRemote(channel, [request])).toMatchObject({ success: false, code: 'ERR_PANE_CLOUD_LOCAL_ONLY' });
    expect(await registry.invoke(channel, [request])).toMatchObject({ success: false, code: 'ERR_PANE_CLOUD_SIGNED_OUT' });
  }
  expect(await registry.invoke(PANE_CLOUD_CHANNELS.session, [{ organization: 'acme', session: '../globex' }])).toMatchObject({ success: false, error: expect.stringContaining('expected an id') });
});
