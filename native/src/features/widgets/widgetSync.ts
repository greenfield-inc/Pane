import { useEffect } from 'react';
import { AppState } from 'react-native';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';
import { STATUS_HISTORY_SLOTS, type StatusHistory } from '@shared/types/statusHistory';
import { assignMachineColorSlots } from '@shared/utils/machineColor';

import { loadHosts } from '@/auth/hosts';
import { useHostsStore } from '@/auth/hostsStore';
import { secureStore } from '@/auth/secureStore';
import { readChannel } from '@/daemon/invoke';
import { withMachineClient } from '@/daemon/machines';
import { queryClient } from '@/daemon/queryClient';
import { widgetFeedFiles } from '@/daemon/savedStateFiles';
import type { MachineSnapshot } from '@/features/allMachines/allMachinesList';
import { readMachineSnapshot } from '@/features/allMachines/useOtherMachines';
import { useOpenedOnPhone } from '@/features/home/useOpenedOnPhone';
import type { AgentStatusSnapshot } from '@/features/panes/agentStatus';
import { machineColors } from '@/theme/tokens';

import { setWidgetSnapshot, widgetsAvailable, widgetsPlaced } from '../../../modules/pane-widgets';

import { defineWidgetBackgroundTask, syncWidgetBackgroundTask } from './widgetBackground';
import { errorKind, oneAtATime, refreshWidgets, type WidgetProfile } from './widgetRefresh';

/** While Pane is open, the widgets' snapshot is rewritten this often, so it is never far behind when the app closes. */
const REFRESH_MS = 2 * 60_000;

type SavedProfile = WidgetProfile & { profile: RemotePaneConnectionProfile };

const refreshOneAtATime = oneAtATime(async () => {
  try {
    await refresh();
  } catch (error) {
    console.warn(`[widgets] The widgets were not refreshed (${errorKind(error)}). They keep their last data until the next refresh.`);
  }
});

/**
 * Reads every saved computer and hands the home-screen widgets a new snapshot. Runs while Pane is
 * open, from the periodic background task (widgetBackground.ts) and when a push wakes the app. One
 * run at a time; a call during a run is followed by one more run. Does nothing in a build without
 * the widgets, or while the person has placed none.
 */
export function refreshWidgetsNow(): Promise<void> {
  if (!widgetsAvailable) return Promise.resolve();
  return refreshOneAtATime();
}

// Loaded from the app entry (index.ts), so a background launch has the task before the system runs it.
defineWidgetBackgroundTask(refreshWidgetsNow);

async function refresh(): Promise<void> {
  const placed = await widgetsPlaced();
  // The background task exists only while there is a widget to keep current.
  await syncWidgetBackgroundTask(placed);
  if (!placed) return;
  const { profiles } = await loadHosts(secureStore);
  // The same colours Home gives its machines, from their names (features/machines/machines.ts).
  const colorName = (profile: RemotePaneConnectionProfile) => profile.tailnetMachine ?? profile.label;
  const slots = assignMachineColorSlots(profiles.map(colorName));
  const saved: SavedProfile[] = profiles.map(profile => {
    const slot = (slots.get(colorName(profile)) ?? 0) % machineColors.light.length;
    return { id: profile.id, name: profile.label, color: { light: machineColors.light[slot] ?? machineColors.light[0], dark: machineColors.dark[slot] ?? machineColors.dark[0] }, profile };
  });
  // A background launch starts with nothing restored.
  const opened = useOpenedOnPhone.getState();
  if (Object.keys(opened.opened).length === 0 && saved.length > 0) opened.restore(saved.map(profile => profile.id));
  await refreshWidgets({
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
    now: Date.now,
    clock: at => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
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

function parseHistory(value: unknown): StatusHistory | null {
  if (typeof value !== 'object' || value === null) return null;
  const { slotMs, endsAt, slots } = value as Partial<StatusHistory>;
  if (typeof slotMs !== 'number' || typeof endsAt !== 'number' || typeof slots !== 'string' || slots.length !== STATUS_HISTORY_SLOTS) return null;
  return { slotMs, endsAt, slots };
}

/**
 * Keeps the widgets' snapshot current while Pane is open: at launch, when the saved computers
 * change (pairing, signing out), every two minutes in the foreground, and as the app leaves it.
 */
export function WidgetSnapshotSync(): null {
  const profiles = useHostsStore(state => state.profiles);
  useEffect(() => {
    void refreshWidgetsNow();
  }, [profiles]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', status => {
      if (status !== 'inactive') void refreshWidgetsNow();
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refreshWidgetsNow();
    }, REFRESH_MS);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, []);
  return null;
}
