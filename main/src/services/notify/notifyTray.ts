import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron';
import path from 'path';
import type { NotifyItem, NotifySettings } from '../../../../shared/types/notify';

const TRAY_ASSETS = path.join(__dirname, '../../../assets/tray');
/** The menu lists this many waiting questions; the round holds the rest. */
const MENU_QUESTION_LIMIT = 8;
/** How often the menu's agent count and waiting update are read again. */
const APP_POLL_MS = 5_000;

export interface NotifyTrayState {
  settings: NotifySettings;
  waiting: NotifyItem[];
  paused: boolean;
  /** False on native Wayland, where Show outside Pane can't work. */
  showOutsideSupported: boolean;
}

/** Pane itself in the tray menu: what runs, and the ways back in and out. */
export interface PaneTrayApp {
  runningAgents: () => number;
  /** The downloaded update waiting for a restart. */
  readyUpdate: () => string | null;
  openPane: () => void;
  restartToUpdate: () => void;
  quitAndStopAgents: () => void;
}

export interface NotifyTrayActions {
  openRound: (itemId?: string) => void;
  setShowOutsidePane: (show: boolean) => void;
  pause: () => void;
  resume: () => void;
  openInbox: () => void;
  openSettings: () => void;
}

/**
 * Pane's menu-bar (macOS) or system-tray icon. It carries an amber dot while any question
 * waits, and its menu holds the quick toggles, how many agents run, and Quit and stop agents.
 * It exists while Notify is on, and while Pane runs in the background without its window.
 */
export class NotifyTray {
  private tray: Tray | null = null;
  private dotted: boolean | null = null;

  private state: NotifyTrayState | null = null;
  private app: PaneTrayApp | null = null;
  private background = false;
  /** Redraws the menu when the agent count or the waiting update it shows has changed. */
  private appPoll: ReturnType<typeof setInterval> | null = null;
  private shownApp = '';

  constructor(private readonly actions: NotifyTrayActions) {}

  update(state: NotifyTrayState): void {
    this.state = state;
    this.render();
  }

  setApp(app: PaneTrayApp): void {
    this.app = app;
    this.render();
  }

  setBackground(background: boolean): void {
    this.background = background;
    this.render();
  }

  private render(): void {
    const { state, app } = this;
    const approvals = state?.settings.enabled ? state : null;
    if (!approvals && !(this.background && app)) {
      this.destroy();
      return;
    }
    if (!this.tray) {
      this.tray = new Tray(image(false));
      this.dotted = false;
      this.tray.setToolTip('Pane');
      // macOS opens the menu on a click. Elsewhere that is the right button's, and the left one opens the app.
      if (process.platform !== 'darwin') this.tray.on('click', () => this.app?.openPane());
    }
    const dotted = (approvals?.waiting.length ?? 0) > 0;
    if (dotted !== this.dotted) {
      this.tray.setImage(image(dotted));
      this.dotted = dotted;
    }
    this.shownApp = this.appSignature();
    this.tray.setContextMenu(Menu.buildFromTemplate([
      ...(app ? appMenuTop(app) : []),
      ...(approvals ? [...this.approvalsMenu(approvals), { type: 'separator' } as const] : []),
      ...(app ? appMenuBottom(app) : []),
    ]));
    this.appPoll ??= setInterval(() => {
      if (this.appSignature() !== this.shownApp) this.render();
    }, APP_POLL_MS);
    this.appPoll.unref?.();
  }

  private appSignature(): string {
    return this.app ? `${this.app.runningAgents()} ${this.app.readyUpdate()}` : '';
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
    this.dotted = null;
    if (this.appPoll) clearInterval(this.appPoll);
    this.appPoll = null;
  }

  private approvalsMenu({ settings, waiting, paused, showOutsideSupported }: NotifyTrayState): MenuItemConstructorOptions[] {
    const count = waiting.length;
    const questions: MenuItemConstructorOptions[] = waiting.slice(0, MENU_QUESTION_LIMIT).map(item => ({
      label: `${truncate(item.title, 48)} · ${item.source.name}`,
      click: () => this.actions.openRound(item.id),
    }));
    return [
      { label: 'Pane Approvals', enabled: false },
      count > 0
        ? { label: `${count} ${count === 1 ? 'question' : 'questions'} waiting`, accelerator: settings.shortcut, registerAccelerator: false, click: () => this.actions.openRound() }
        : { label: 'Nothing waiting', enabled: false },
      ...questions,
      { type: 'separator' },
      {
        label: 'Show outside Pane', type: 'checkbox', checked: settings.showOutsidePane && showOutsideSupported, enabled: showOutsideSupported,
        click: (menuItem) => this.actions.setShowOutsidePane(menuItem.checked),
      },
      paused
        ? { label: 'Resume notifications', click: () => this.actions.resume() }
        : { label: 'Pause for 1 hour', click: () => this.actions.pause() },
      { label: 'Open Approvals', click: () => this.actions.openInbox() },
      { type: 'separator' },
      { label: 'Approvals settings…', click: () => this.actions.openSettings() },
    ];
  }
}

function appMenuTop(app: PaneTrayApp): MenuItemConstructorOptions[] {
  const agents = app.runningAgents();
  return [
    { label: agents === 0 ? 'No agents running' : `${agents} ${agents === 1 ? 'agent' : 'agents'} running`, enabled: false },
    { label: 'Open Pane', click: () => app.openPane() },
    { type: 'separator' },
  ];
}

function appMenuBottom(app: PaneTrayApp): MenuItemConstructorOptions[] {
  const update = app.readyUpdate();
  return [
    ...(update ? [{ label: `Restart to update to ${update}`, click: () => app.restartToUpdate() }] : []),
    { label: 'Quit and stop agents', click: () => app.quitAndStopAgents() },
  ];
}

/** The dot Windows draws over Pane's taskbar button. */
export function taskbarDot(): Electron.NativeImage {
  return nativeImage.createFromPath(path.join(TRAY_ASSETS, 'taskbar-dot.png'));
}

function image(dotted: boolean): Electron.NativeImage {
  // tray@2x.png sits beside tray.png, so Electron picks the sharp one on high-DPI screens.
  return nativeImage.createFromPath(path.join(TRAY_ASSETS, dotted ? 'tray-dot.png' : 'tray.png'));
}

function truncate(text: string, length: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}
