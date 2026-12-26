import { Directory, File, Paths } from 'expo-file-system';

import type { SavedStateFiles } from './savedState';

/**
 * One JSON file per machine in a folder of the app's cache, which iCloud and Android backups leave
 * out: the files hold approval text and project paths. Saved state is a convenience, so a failed
 * read or write is skipped, and the system may clear the folder at any time.
 */
function filesIn(folder: Directory): SavedStateFiles {
  return {
    read: name => {
      try {
        const file = new File(folder, name);
        return file.exists ? file.textSync() : null;
      } catch {
        return null;
      }
    },
    write: (name, text) => {
      try {
        folder.create({ intermediates: true, idempotent: true });
        new File(folder, name).write(text);
      } catch {
        // The next change writes again.
      }
    },
    remove: name => {
      try {
        const file = new File(folder, name);
        if (file.exists) file.delete();
      } catch {
        // Nothing to delete.
      }
    },
    list: () => {
      try {
        return folder.exists ? folder.list().map(entry => entry.name) : [];
      } catch {
        return [];
      }
    },
  };
}

/** Each machine's last-known lists. */
export const savedStateFiles = filesIn(new Directory(Paths.cache, 'saved-state'));

/** Which Sessions are open on each machine. */
export const openSessionFiles = filesIn(new Directory(Paths.cache, 'open-sessions'));

/** When the phone last opened each Pane on each machine. */
export const openedOnPhoneFiles = filesIn(new Directory(Paths.cache, 'opened-on-phone'));

/** The tabs the phone last showed in each Pane and Session on each machine. */
export const lastTabsFiles = filesIn(new Directory(Paths.cache, 'last-tabs'));

/** The app group the iPhone app shares with its widget extension (`SnapshotStore.appGroup` in native/targets/widgets). */
const WIDGET_APP_GROUP = 'group.com.dcouple.pane.mobile';

/** The widgets' folder in that group, or null on Android and in a build without the group. */
function sharedWidgetFolder(): Directory | null {
  try {
    const container = Paths.appleSharedContainers[WIDGET_APP_GROUP];
    return container ? new Directory(container, 'widgets') : null;
  } catch {
    return null;
  }
}
const sharedWidgets = sharedWidgetFolder();

/**
 * Each machine's last answer to the home-screen widgets' refresh (features/widgets/widgetRefresh.ts).
 * On iPhone they live in the app group, because the widget extension refreshes too and both must
 * start from the same last answer (native/targets/widgets/Refresh.swift).
 */
export const widgetFeedFiles = filesIn(sharedWidgets ? new Directory(sharedWidgets, 'feed') : new Directory(Paths.cache, 'widget-feed'));

/**
 * The script package the widget extension runs (features/widgets/extension/widgetScript.generated.json),
 * saved as `script.json`. Null where there is no extension.
 */
export const widgetScriptFiles = sharedWidgets ? filesIn(new Directory(sharedWidgets, 'script')) : null;

/** What else the widget extension reads from the phone: `opened.json`, when the phone opened each Pane. Null where there is no extension. */
export const widgetPhoneFiles = sharedWidgets ? filesIn(new Directory(sharedWidgets, 'phone')) : null;
