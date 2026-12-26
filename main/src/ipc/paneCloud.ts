import type { IpcMain } from 'electron';
import { isRemotePaneCommand, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import { PaneError, paneErrorText, reasonOf } from '../../../shared/paneError';
import {
  organizationSchema, paneCloudChangeSchema, savedFileRequest, savedMessagesRequest, savedSearchRequest, savedSessionRequest, savedSessionsRequest,
  PANE_CLOUD_CHANGED_EVENT, PANE_CLOUD_CHANNELS,
} from '../../../shared/types/paneCloud';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { getPaneEventSink } from '../core/runtime';
import { startPaneCloud } from '../services/paneCloud/host';
import { PaneCloudAskError, type PaneCloud } from '../services/paneCloud/paneCloud';
import { SavedSessionReader } from '../services/paneCloud/savedSessions';

const deleteSchema = boundary.object({ sessions: boundary.array(boundary.nonEmptyString), organization: organizationSchema });

type ServedCloud = Pick<PaneCloud, 'on' | 'state' | 'readAccount' | 'change' | 'startSignIn' | 'signOut' | 'deleteSaved' | 'signIn'>;

/** Pane Cloud's channels (docs/SESSIONS.md, "Pane Cloud"). Each answers `{ success, data }` or `{ success: false, error, code }`. */
export function registerPaneCloudHandlers(ipcMain: IpcMain, services: AppServices, commandRegistry: PaneCommandRegistry, cloud: ServedCloud | undefined = startPaneCloud(services)): void {
  if (!cloud) return;
  cloud.on('changed', () => getPaneEventSink().send(PANE_CLOUD_CHANGED_EVENT));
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
    return cloud.state();
  });
  register(PANE_CLOUD_CHANNELS.change, (change, confirmed) => cloud.change(decodeBoundary(change, paneCloudChangeSchema), confirmed === true));
  register(PANE_CLOUD_CHANNELS.signIn, () => cloud.startSignIn());
  register(PANE_CLOUD_CHANNELS.signOut, () => cloud.signOut());
  register(PANE_CLOUD_CHANNELS.deleteSaved, value => {
    const { sessions, organization } = decodeBoundary(value, deleteSchema);
    return cloud.deleteSaved(sessions, organization);
  });
  // Everyone an organization lets in signs in on their own computer: this one's sign-in reads for nobody else.
  const saved = new SavedSessionReader(cloud);
  const registerRead = (channel: string, read: (request: PaneCommandValue) => Promise<object>) => register(channel, request => {
    if (isRemotePaneCommand()) throw new PaneError('ERR_PANE_CLOUD_LOCAL_ONLY', 'Saved Sessions can be read only on the computer that is signed in.', 'Sign in to Pane Cloud on your own computer.');
    return read(request);
  });
  registerRead(PANE_CLOUD_CHANNELS.sessions, request => saved.sessions(decodeBoundary(request, savedSessionsRequest)));
  registerRead(PANE_CLOUD_CHANNELS.search, request => saved.search(decodeBoundary(request, savedSearchRequest)));
  registerRead(PANE_CLOUD_CHANNELS.session, request => saved.session(decodeBoundary(request, savedSessionRequest)));
  registerRead(PANE_CLOUD_CHANNELS.messages, request => saved.messages(decodeBoundary(request, savedMessagesRequest)));
  registerRead(PANE_CLOUD_CHANNELS.file, request => saved.file(decodeBoundary(request, savedFileRequest)));
}
