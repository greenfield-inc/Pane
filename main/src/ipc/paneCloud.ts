import type { IpcMain } from 'electron';
import { isRemotePaneCommand, ownersWindowCaller, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import { PaneError, paneErrorText, reasonOf } from '../../../shared/paneError';
import {
  organizationSchema, paneCloudChangeSchema, savedFileRequest, savedMessagesRequest, savedSearchRequest, savedSessionRequest, savedSessionsRequest,
  PANE_CLOUD_CHANGED_EVENT, PANE_CLOUD_CHANNELS,
} from '../../../shared/types/paneCloud';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { getPaneEventSink } from '../core/runtime';
import { startPaneCloud } from '../services/paneCloud/host';
import { PaneCloudAskError } from '../services/paneCloud/paneCloud';
import { SavedSessionReader } from '../services/paneCloud/savedSessions';

const deleteSchema = boundary.object({ sessions: boundary.array(boundary.nonEmptyString), organization: organizationSchema });

/** Pane Cloud's channels (docs/SESSIONS.md, "Pane Cloud"). Each answers `{ success, data }` or `{ success: false, error, code }`. */
export function registerPaneCloudHandlers(ipcMain: IpcMain, services: AppServices, commandRegistry: PaneCommandRegistry): void {
  const cloud = startPaneCloud(services);
  if (!cloud) return;
  cloud.on('changed', () => getPaneEventSink().send(PANE_CLOUD_CHANGED_EVENT));
  /** Starting to save, signing in or out and deleting are the owner's, in Pane's window. */
  const owners = () => {
    if (!ownersWindowCaller()) throw new PaneError('ERR_PANE_CLOUD_OWNER', 'Only this computer’s owner can change Pane Cloud, in Pane’s own window. Nothing was changed.', 'Ask them to do it in Pane.');
  };
  const register = (channel: string, handler: (...args: PaneCommandValue[]) => object | Promise<object>) => {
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
    const { signIn, ask, stopped, ...state } = cloud.state();
    return ownersWindowCaller() ? { ...state, signIn, ask, stopped } : state;
  });
  register(PANE_CLOUD_CHANNELS.change, (change, confirmed) => { owners(); return cloud.change(decodeBoundary(change, paneCloudChangeSchema), confirmed === true); });
  register(PANE_CLOUD_CHANNELS.signIn, () => { owners(); return cloud.startSignIn(); });
  register(PANE_CLOUD_CHANNELS.signOut, () => { owners(); return cloud.signOut(); });
  register(PANE_CLOUD_CHANNELS.deleteSaved, value => {
    owners();
    const { sessions, organization } = decodeBoundary(value, deleteSchema);
    return cloud.deleteSaved(sessions, organization);
  });
  // Everyone an organization lets in signs in on their own computer: this one's sign-in reads for nobody else.
  const saved = new SavedSessionReader(cloud);
  const registerRead = (channel: string, read: (request: PaneCommandValue) => Promise<object>) => register(channel, request => {
    if (isRemotePaneCommand() || !ownersWindowCaller()) throw new PaneError('ERR_PANE_CLOUD_LOCAL_ONLY', 'Saved Sessions can be read only in Pane’s own window, on the computer that is signed in.', 'Open the organization’s page in Pane there.');
    return read(request);
  });
  registerRead(PANE_CLOUD_CHANNELS.sessions, request => saved.sessions(decodeBoundary(request, savedSessionsRequest)));
  registerRead(PANE_CLOUD_CHANNELS.search, request => saved.search(decodeBoundary(request, savedSearchRequest)));
  registerRead(PANE_CLOUD_CHANNELS.session, request => saved.session(decodeBoundary(request, savedSessionRequest)));
  registerRead(PANE_CLOUD_CHANNELS.messages, request => saved.messages(decodeBoundary(request, savedMessagesRequest)));
  registerRead(PANE_CLOUD_CHANNELS.file, request => saved.file(decodeBoundary(request, savedFileRequest)));
}
