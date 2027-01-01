import { boundary, decodeOptionalBoundary, type BoundarySchema } from '../../../../shared/validation/boundaryDecoder';
import { app, BrowserWindow, ipcMain, screen } from 'electron';
import path from 'path';
import type { RemoteScreenPermissions } from '../../../../shared/types/remoteScreen';
import type { RemoteScreenNoticeAction, RemoteScreenNoticeState } from '../../../../shared/types/remoteScreenNotice';
import { getViteDevPort } from '../../utils/env';
import { openExternalUrl } from '../../utils/openExternalUrl';
import { keepOwnPage, OWN_WINDOW_PREFERENCES } from '../ownWindow';
import type { ScreenNotice } from './remoteScreenHost';

const SIZES = { setup: { width: 440, height: 300 }, viewing: { width: 380, height: 96 } } as const;
const MARGIN = 12;
const actionSchema = boundary.enumeration('stop', 'screenRecording', 'accessibility') satisfies BoundarySchema<RemoteScreenNoticeAction>;

/**
 * The small window at the top right of the Mac's screen (frontend/screen.html): setup with the two
 * switches, then "<phone> is using this Mac" with Stop. It floats over every app and never takes focus.
 */
export function screenNoticeWindow(rendererArguments: () => string[]): ScreenNotice {
  let window: BrowserWindow | null = null;
  let state: RemoteScreenNoticeState | null = null;
  let act: (action: RemoteScreenNoticeAction) => void = () => undefined;

  ipcMain.handle('remote-screen:notice-state', () => state);
  ipcMain.on('remote-screen:notice-action', (event, sent: string) => {
    const action = decodeOptionalBoundary(sent, actionSchema);
    if (window && event.sender === window.webContents && action) act(action);
  });

  const show = (next: RemoteScreenNoticeState) => {
    if (JSON.stringify(next) === JSON.stringify(state) && window?.isVisible()) return;
    state = next;
    const current = window && !window.isDestroyed() ? window : create();
    const size = SIZES[next.kind];
    const area = screen.getPrimaryDisplay().workArea;
    current.setBounds({ x: area.x + area.width - size.width - MARGIN, y: area.y + MARGIN, ...size });
    current.webContents.send('remote-screen:notice-state', next);
    if (!current.isVisible()) current.showInactive();
  };

  const create = () => {
    const created = new BrowserWindow({
      ...SIZES.viewing,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      type: 'panel',
      webPreferences: {
        ...OWN_WINDOW_PREFERENCES,
        preload: path.join(__dirname, '../../preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        additionalArguments: rendererArguments(),
      },
    });
    keepOwnPage(created.webContents, openExternalUrl);
    created.setAlwaysOnTop(true, 'screen-saver');
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    created.on('closed', () => { window = null; });
    const loaded = app.isPackaged || process.env.NODE_ENV === 'production'
      ? created.loadFile(path.join(app.getAppPath(), 'frontend/dist/screen.html'))
      : created.loadURL(`http://localhost:${getViteDevPort()}/screen.html`);
    loaded.catch(error => console.error('[Remote screen] Could not load the notice window:', error));
    window = created;
    return created;
  };

  return {
    setup(phone: string, permissions: RemoteScreenPermissions, turnOn) {
      act = (action) => { if (action !== 'stop') turnOn(action); };
      show({ kind: 'setup', phone, permissions });
    },
    viewing(phone, since, stop) {
      act = (action) => { if (action === 'stop') stop(); };
      show({ kind: 'viewing', phone, since: since.toISOString() });
    },
    hide() {
      state = null;
      act = () => undefined;
      if (window && !window.isDestroyed()) window.hide();
    },
  };
}
