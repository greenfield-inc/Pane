import type { AppConfig } from '../../../../shared/types/config';
import type { RunningWork } from './quitController';

export interface QuitQuestion {
  message: string;
  detail: string;
  /** Offered while Pane doesn't already keep a plugged-in computer awake for agents. */
  checkboxLabel?: string;
}

/** The words of "Keep 4 agents running?". `tray`: whether Pane's menu bar or tray icon can show. */
export function quitQuestion(running: RunningWork, options: { platform: NodeJS.Platform; tray: boolean; keepsAwake: boolean }): QuitQuestion {
  const { agents, programs } = running;
  const count = agents || programs;
  const noun = `${agents > 0 ? 'agent' : 'program'}${count === 1 ? '' : 's'}`;
  const they = count === 1 ? 'it works' : 'they work';
  const stays = options.tray
    ? `Pane can stay in the ${options.platform === 'darwin' ? 'menu bar' : 'system tray'} while ${agents > 0 ? they : count === 1 ? 'it runs' : 'they run'}.`
    : 'Pane can keep working in the background. Open Pane again to come back.';
  const phone = agents > 0 ? ` You can still answer ${count === 1 ? 'it' : 'them'} from your phone.` : '';
  return {
    message: `Keep ${count} ${noun} running?`,
    detail: `${stays}${phone}\n\nIf you keep ${count === 1 ? 'it' : 'them'} running, Pane won't ask again. You can change this in Settings → General.`,
    checkboxLabel: agents > 0 && !options.keepsAwake
      ? `Keep this ${options.platform === 'darwin' ? 'Mac' : 'computer'} awake while ${they}, when it's plugged in`
      : undefined,
  };
}

export function keepsAwakePluggedIn(config: AppConfig): boolean {
  return config.keepAwakeWhileSessionsActive !== false && config.keepAwakeWhilePluggedIn !== false;
}

/** What ticking the question's checkbox saves. With the master switch off, only plugged-in keep-awake comes on. */
export function keepAwakePluggedInUpdate(config: AppConfig): Partial<AppConfig> {
  return config.keepAwakeWhileSessionsActive === false
    ? { keepAwakeWhileSessionsActive: true, keepAwakeWhilePluggedIn: true, keepAwakeOnBattery: false }
    : { keepAwakeWhilePluggedIn: true };
}
