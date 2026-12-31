import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { PaneError } from '../../../shared/paneError';
import type { ComputerScreenAnswer } from '../../../shared/types/computerScreen';
import { remoteScreenClientMessageSchema } from '../../../shared/types/remoteScreen';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { PaneCommandValue } from '../daemon/commandRegistry';
import type { ComputerScreens } from '../services/computerScreens';

/**
 * The window's channels for other computers' screens. Only Pane's own page in its main window may use them
 * (`fromPane`): they are not daemon commands, so runpane, the MCP, a web page and a remote client can't reach them.
 */
export function registerComputerScreenHandlers(ipcMain: Pick<IpcMain, 'handle' | 'on'>, screens: Pick<ComputerScreens, 'check' | 'open' | 'close' | 'send' | 'keys' | 'paste'>, fromPane: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean): void {
  const id = (value: PaneCommandValue) => decodeBoundary(value, boundary.nonEmptyString);
  const handle = (channel: string, run: (machineId: string, value: PaneCommandValue) => Promise<ComputerScreenAnswer>) => {
    ipcMain.handle(channel, (event, machineId: PaneCommandValue, value: PaneCommandValue) => {
      if (!fromPane(event)) throw new PaneError('ERR_COMPUTER_SCREEN_SENDER', 'Only Pane itself can show another computer\'s screen, and another page asked. Nothing was opened.', 'Open it from the plus menu in a Session.');
      return run(id(machineId), value);
    });
  };
  const on = (channel: string, run: (machineId: string, value: PaneCommandValue) => void) => {
    ipcMain.on(channel, (event, machineId: PaneCommandValue, value: PaneCommandValue) => {
      if (fromPane(event)) run(id(machineId), value);
    });
  };
  handle('computer-screen:check', machineId => screens.check(machineId));
  handle('computer-screen:open', (machineId, takeOver) => screens.open(machineId, takeOver === true));
  on('computer-screen:close', machineId => screens.close(machineId));
  on('computer-screen:keys', (machineId, keys) => screens.keys(machineId, keys === true));
  on('computer-screen:paste', machineId => screens.paste(machineId));
  on('computer-screen:send', (machineId, input) => {
    const message = decodeBoundary(input, remoteScreenClientMessageSchema);
    // Main alone says who has the keyboard and sends clipboard text.
    if (message.t !== 'keys' && message.t !== 'clipboard') screens.send(machineId, message);
  });
}
