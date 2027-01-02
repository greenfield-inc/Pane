import * as SecureStore from 'expo-secure-store';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';
import { assignMachineColorSlots } from '@shared/utils/machineColor';

import { isReadOnlyProfile } from '@/auth/access';
import { loadHosts } from '@/auth/hosts';
import { useHostsStore } from '@/auth/hostsStore';
import { secureStore } from '@/auth/secureStore';
import { CLIENT_LABEL, getRuntimeId } from '@/daemon/createClient';
import { readChannel } from '@/daemon/invoke';
import { withMachineClient } from '@/daemon/machines';
import { queryClient } from '@/daemon/queryClient';
import { widgetFeedFiles, widgetPhoneFiles, widgetScriptFiles } from '@/daemon/savedStateFiles';
import type { MachineSnapshot } from '@/features/allMachines/allMachinesList';
import { readMachineSnapshot } from '@/features/allMachines/useOtherMachines';
import { useOpenedOnPhone } from '@/features/home/useOpenedOnPhone';
import { silentUpdatesWanted } from '@/features/liveBoard/liveBoardSetting';
import { syncLiveBoard } from '@/features/liveBoard/liveBoardSync';
import { useMachinePrefs } from '@/features/machines/machinePrefs';
import type { AgentStatusSnapshot } from '@/features/panes/agentStatus';
import { machineColors } from '@/theme/tokens';

import { holdMenuAvailable, phoneWidgetsPlaced, setWidgetSnapshot, widgetsAvailable } from '../../../modules/pane-widgets';

import widgetScript from './extension/widgetScript.generated.json';
import { HANDOFF_GROUP, HANDOFF_SERVICE, handoffFor, widgetHandoffSaver } from './extensionHandoff';
import { defineWidgetBackgroundTask, syncWidgetBackgroundTask } from './widgetBackground';
import { errorKind, oneAtATime, parseHistory, refreshWidgets, widgetClock, type WidgetProfile } from './widgetRefresh';

/** While Pane is open, the widgets' snapshot is rewritten this often, so it is never far behind when the app closes. */
const REFRESH_MS = 2 * 60_000;

type SavedProfile = WidgetProfile & { profile: RemotePaneConnectionProfile };

/** Where the handoff's keychain items live. The app's other items (auth/secureStore.ts) stay outside this group. */
const HANDOFF_ITEMS = { keychainService: HANDOFF_SERVICE, accessGroup: HANDOFF_GROUP, keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const saveHandoff = widgetHandoffSaver({
  getItem: key => SecureStore.getItemAsync(key, HANDOFF_ITEMS),
  setItem: (key, value) => SecureStore.setItemAsync(key, value, HANDOFF_ITEMS),
  deleteItem: key => SecureStore.deleteItemAsync(key, HANDOFF_ITEMS),
});

/**
 * Tells the iPhone widget extension which computers to read while Pane is closed, or with null
 * that it has none to read, and gives it the app's current script to read them with. The script
 * file is saved before the keychain index that names its hash, so the extension never finds a
 * hash for a file that is not there yet; a hash that matches no file makes it run the copy it
 * was compiled with. A failure leaves the extension drawing what the app last saved.
 */
async function handOffToExtension(saved: readonly SavedProfile[] | null): Promise<void> {
  if (Platform.OS !== 'ios') return;
  try {
    const computers = saved?.map(({ id, name, color, profile }) => ({ id, name, color, readOnly: isReadOnlyProfile(profile), baseUrl: profile.baseUrl, token: profile.token, fingerprint: profile.relay?.fingerprint })) ?? null;
    const script = widgetScriptFiles ? { api: widgetScript.api, sha256: widgetScript.sha256 } : undefined;
    const handoff = handoffFor(computers, { runtimeId: await getRuntimeId(), clientLabel: CLIENT_LABEL, script });
    if (handoff && widgetScriptFiles && savedScript !== widgetScript.sha256) {
      widgetScriptFiles.write('script.json', widgetScript.package);
      savedScript = widgetScript.sha256;
    }
    await saveHandoff(handoff);
  } catch (error) {
    console.warn(`[widgets] The widgets were not given the computers to read while Pane is closed (${errorKind(error)}). They update when Pane does.`);
  }
}

/** The hash of the script package this launch has saved for the extension. */
let savedScript: string | undefined;

const refreshOneAtATime = oneAtATime(async () => {
  try {
    await refresh();
  } catch (error) {
    console.warn(`[widgets] The widgets were not refreshed (${errorKind(error)}). They keep their last data until the next refresh.`);
  }
});

/** Set by the open app's own refreshes: the hold menu wants a snapshot even with no widget placed. */
let forMenu = false;

/**
 * Reads every saved computer and hands the home-screen widgets a new snapshot. Runs while Pane is
 * open, from the periodic background task (widgetBackground.ts) and when a push wakes the app. One
 * run at a time; a call during a run is followed by one more run. Does nothing in a build without
 * the widgets. In the background it also does nothing while the person has placed no widget, has
 * no Apple Watch with Pane and has the Live Activity board off (or a build that can't show one):
 * the hold menu alone is not worth waking the phone for (plan S-3).
 */
export function refreshWidgetsNow(): Promise<void> {
  if (!widgetsAvailable) return Promise.resolve();
  return refreshOneAtATime();
}

/**
 * The open app's refresh (`WidgetSnapshotSync`): at launch, when the saved computers change, every
 * two minutes and as Pane leaves the foreground. In a build with the hold menu it writes the
 * snapshot whether or not a widget is placed, so the menu on Pane's icon is filled for everyone.
 */
function refreshFromApp(): Promise<void> {
  if (holdMenuAvailable) forMenu = true;
  return refreshWidgetsNow();
}

// Loaded from the app entry (index.ts), so a background launch has the task before the system runs it.
defineWidgetBackgroundTask(refreshWidgetsNow);

async function refresh(): Promise<void> {
  const menu = forMenu;
  forMenu = false;
  const placed = await silentUpdatesWanted();
  // The background task exists only while there is a widget, a watch or a board to keep current.
  await syncWidgetBackgroundTask(placed);
  if (!placed) {
    // No widget and no watch: the extension keeps no copy of any computer's token.
    await handOffToExtension(null);
    // Only the open app writes a snapshot for the hold menu alone.
    if (!menu) return;
  }
  const { profiles } = await loadHosts(secureStore);
  // The same colours Home gives its saved machines: they settle first there too, from these names
  // alone (features/machines/machines.ts).
  const colorName = (profile: RemotePaneConnectionProfile) => profile.tailnetMachine ?? profile.label;
  const slots = assignMachineColorSlots(profiles.map(colorName));
  const saved: SavedProfile[] = profiles.map(profile => {
    const slot = (slots.get(colorName(profile)) ?? 0) % machineColors.light.length;
    return { id: profile.id, name: profile.label, color: { light: machineColors.light[slot] ?? machineColors.light[0], dark: machineColors.dark[slot] ?? machineColors.dark[0] }, readOnly: isReadOnlyProfile(profile), profile };
  });
  // A background launch starts with nothing restored.
  const opened = useOpenedOnPhone.getState();
  if (Object.keys(opened.opened).length === 0 && saved.length > 0) opened.restore(saved.map(profile => profile.id));
  // Pane on an Apple Watch alone gets here too. The extension is given the computers only when
  // a widget is placed on the phone; otherwise it keeps no copy of any computer's token.
  if (placed) await handOffToExtension(Platform.OS === 'ios' && (await phoneWidgetsPlaced()) ? saved : null);
  widgetPhoneFiles?.write('opened.json', JSON.stringify(useOpenedOnPhone.getState().opened));
  const snapshot = await refreshWidgets({
    profiles: saved,
    read: async ({ profile }, previous) => {
      const [snapshot, history] = await Promise.all([
        readMachineSnapshot(profile, withLiveStatuses(profile.id, previous)),
        // A computer on an older Pane has no history: its line draws without a strip.
        withMachineClient(profile, client => readChannel<unknown>(client, 'mobile:status-history')).then(parseHistory, () => null),
      ]);
      return { snapshot, history };
    },
    files: widgetFeedFiles,
    onPhone: useOpenedOnPhone.getState().opened,
    lastNew: useMachinePrefs.getState().lastNew,
    now: Date.now,
    clock: widgetClock,
    write: async json => {
      try {
        await setWidgetSnapshot(json);
      } catch (error) {
        // The module's own messages name the cause and the fix (a missing app group, say) and carry no names.
        const message = error instanceof Error ? error.message.slice(0, 300) : errorKind(error);
        // An error, not a warning: release builds keep only errors in the system log, and this one is a build fault.
        console.error(`[widgets] The snapshot was not saved, so the widgets keep their last data: ${message}`);
      }
    },
    // Part names only ("statuses, notify"): they say which read to look at, and name no computer.
    onPartMissed: (_profile, parts) => console.warn(`[widgets] A computer answered without its ${parts.join(', ')}. Its line on the Status board reads "Not up to date" until they are read.`),
    onReadFailed: error => console.warn(`[widgets] A computer did not answer (${errorKind(error)}). The widgets show its last answer.`),
  });
  // The Live Activity or Live Update board follows the same read (features/liveBoard).
  await syncLiveBoard(snapshot);
}

/**
 * While Pane is connected to a computer it knows which finished Panes the person has looked at;
 * the widgets' own last read doesn't. So Ready follows the app's memory when there is one.
 */
function withLiveStatuses(profileId: string, previous: MachineSnapshot | undefined): MachineSnapshot | undefined {
  const live = queryClient.getQueryData<AgentStatusSnapshot>([profileId, 'runpane:workspace:state']);
  if (!live) return previous;
  return { ...(previous ?? { projects: [] }), statuses: live };
}

/**
 * Keeps the widgets' snapshot and the hold menu current while Pane is open: at launch, when the
 * saved computers change (pairing, signing out), every two minutes in the foreground, and as the
 * app leaves it.
 */
export function WidgetSnapshotSync(): null {
  const profiles = useHostsStore(state => state.profiles);
  useEffect(() => {
    void refreshFromApp();
  }, [profiles]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', status => {
      if (status !== 'inactive') void refreshFromApp();
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refreshFromApp();
    }, REFRESH_MS);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, []);
  return null;
}
