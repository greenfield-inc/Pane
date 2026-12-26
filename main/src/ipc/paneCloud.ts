import type { IpcMain } from 'electron';
import type { PaneCommandRegistry, PaneCommandValue } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import { PaneError, paneErrorText, reasonOf } from '../../../shared/paneError';
import { organizationSchema, paneCloudChangeSchema, PANE_CLOUD_CHANGED_EVENT, PANE_CLOUD_CHANNELS, type PaneCloudState } from '../../../shared/types/paneCloud';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { getPaneEventSink } from '../core/runtime';
import { startPaneCloud } from '../services/paneCloud/host';
import { PaneCloudAskError } from '../services/paneCloud/paneCloud';

const deleteSchema = boundary.object({ sessions: boundary.array(boundary.nonEmptyString), organization: organizationSchema });

/** Pane Cloud's channels (docs/SESSIONS.md, "Pane Cloud"). Each answers `{ success, data }` or `{ success: false, error, code }`. */
export function registerPaneCloudHandlers(ipcMain: IpcMain, services: AppServices, commandRegistry: PaneCommandRegistry): void {
  const cloud = startPaneCloud(services);
  if (!cloud) return;
  cloud.on('changed', () => getPaneEventSink().send(PANE_CLOUD_CHANGED_EVENT));
  const register = (channel: string, handler: (...args: PaneCommandValue[]) => PaneCloudState | string[] | Promise<PaneCloudState | string[]>) => {
    commandRegistry.register(channel, async (...args: PaneCommandValue[]) => {
      try {
        return { success: true, data: await handler(...args) };
      } catch (error) {
        return error instanceof PaneError ? { success: false, error: paneErrorText(error), code: error.code, ...(error instanceof PaneCloudAskError && { ask: error.ask }) } : { success: false, error: reasonOf(error) };
      }
    });
    commandRegistry.bindChannel(ipcMain, channel);
  };
  register(PANE_CLOUD_CHANNELS.state, async refresh => {
    if (refresh === true) await cloud.readAccount();
    return cloud.state();
  });
  register(PANE_CLOUD_CHANNELS.change, (change, confirmed) => cloud.change(decodeBoundary(change, paneCloudChangeSchema), confirmed === true));
  register(PANE_CLOUD_CHANNELS.signIn, () => cloud.startSignIn());
  register(PANE_CLOUD_CHANNELS.signOut, () => cloud.signOut());
  register(PANE_CLOUD_CHANNELS.deleteSaved, value => {
    const { sessions, organization } = decodeBoundary(value, deleteSchema);
    return cloud.deleteSaved(sessions, organization);
  });
}
