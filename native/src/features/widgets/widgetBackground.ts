import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { errorKind } from './widgetRefresh';

/**
 * Refreshes the home-screen widgets while Pane is closed. The system decides when:
 * about every 15 minutes at best on Android, and less often on iPhone. Only the app can read a
 * computer (it holds the token), so this is what keeps a widget from going out of date.
 */
const TASK = 'pane-widget-refresh';
const EVERY_MINUTES = 15;

/** Called once as the app loads (widgetSync.ts) with the refresh, which itself turns the task on and off. */
export function defineWidgetBackgroundTask(refresh: () => Promise<void>): void {
  TaskManager.defineTask(TASK, async () => {
    await refresh();
    return BackgroundTask.BackgroundTaskResult.Success;
  });
}

/**
 * Registers the task while a Pane widget is placed, or Pane is on a paired Apple Watch, and
 * removes it otherwise, so a phone with neither is never woken for one.
 */
export async function syncWidgetBackgroundTask(placed: boolean): Promise<void> {
  try {
    const registered = await TaskManager.isTaskRegisteredAsync(TASK);
    if (placed && !registered) await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: EVERY_MINUTES });
    if (!placed && registered) await BackgroundTask.unregisterTaskAsync(TASK);
  } catch (error) {
    console.warn(`[widgets] The background refresh could not be ${placed ? 'turned on' : 'turned off'} (${errorKind(error)}). The widgets still refresh while Pane is open.`);
  }
}
