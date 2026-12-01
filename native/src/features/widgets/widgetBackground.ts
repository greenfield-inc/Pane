import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { widgetsAvailable } from '../../../modules/pane-widgets';

import { refreshWidgetsNow } from './widgetSync';

/**
 * Refreshes the home-screen widgets while Pane is closed, loaded from the app entry (index.ts)
 * so a background launch defines the task before the system runs it. The system decides when:
 * about every 15 minutes at best on Android, and less often on iPhone. Only the app can read a
 * computer (it holds the token), so this is what keeps a widget from going out of date.
 */
const TASK = 'pane-widget-refresh';
const EVERY_MINUTES = 15;

TaskManager.defineTask(TASK, async () => {
  await refreshWidgetsNow();
  return BackgroundTask.BackgroundTaskResult.Success;
});

if (widgetsAvailable) void BackgroundTask.registerTaskAsync(TASK, { minimumInterval: EVERY_MINUTES }).catch(() => undefined);
