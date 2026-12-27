import type { IpcMain } from 'electron';
import { FrameScaler } from '../services/devices/frameScaler';
import os from 'os';
import path from 'path';
import { PaneError, paneErrorText, reasonOf } from '../../../shared/paneError';
import type { DeviceCapture, DeviceControls, DeviceInput, DeviceLogPage, DeviceMac, DeviceRecording, DeviceRecordingEnd, DeviceOrientation, DevicePosture, DeviceOpenMarker, DevicePanelState, DevicePlatform, DeviceSettings, DeviceSettingsView } from '../../../shared/types/devices';
import type { MachineConnections } from '../services/machineConnections';
import { DEFAULT_DEVICE_SETTINGS } from '../../../shared/types/devices';
import type { ToolPanel } from '../../../shared/types/panels';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import { isRemotePaneCommand, paneCommandCaller, paneCommandSignal, teammatePaneCaller, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { panelManager } from '../services/panelManager';
import { defaultProbeEnvironment, type ProbeEnvironment } from '../services/devices/deviceProbe';
import { DeviceBusyError, deviceMemory, DeviceService, type DeviceCaller, type DeviceChange, type DeviceServiceOptions } from '../services/devices/deviceService';
import { findExecutableInPath } from '../utils/shellPath';
import { DeviceInputSockets, inputMessages } from '../services/devices/deviceInput';
import { StreamFrameRates, hubUrl, sizeStream, streamSize } from '../services/devices/deviceStream';
import { EmulatorLogs, simulatorLogs } from '../services/devices/deviceLogs';
import { DeviceDriverGate } from '../services/devices/deviceDriverGate';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { stagedPromptText } from '../services/agents/promptDelivery';
import { agentLabel } from '../../../shared/agents';
import { usableRoutes } from '../../../shared/types/remoteComputers';
import { mkdir, readFile, readdir, rm, writeFile } from 'fs/promises';
import { refuseRetarget } from '../services/devices/deviceHelpers';
import { MacUnavailableError, RemoteDevices } from '../services/devices/remoteDevices';
import { registerMacDeviceHandler, remotePaneName } from './macDevices';
import { registerMediaRoute } from '../services/mediaPreview';
import { getAppDirectory } from '../utils/appDirectory';
import type { AppServices } from './types';

const RUN_WAIT_MS = 120_000;

/** What device_run returns: the contract's devicesRunResult. */
interface DeviceRunResult { ok: true; synced?: boolean; cwd?: string; machine: string; jobId?: string; state?: 'running' | 'exited'; exitCode?: number; logTail?: string }

const openSchema = boundary.object({
  platform: boundary.enumeration('ios', 'android'),
  device: boundary.optional(boundary.string),
  noFocus: boundary.optional(boundary.boolean),
  focus: boundary.optional(boundary.boolean),
});
const platformField = boundary.optional(boundary.enumeration('ios', 'android'));
const targetSchema = boundary.object({ platform: platformField });
const actSchema = boundary.object({ args: boundary.array(boundary.string), platform: platformField });
const runSchema = boundary.object({ command: boundary.optional(boundary.string), background: boundary.optional(boundary.boolean), waitMs: boundary.optional(boundary.number), platform: platformField });
const freeSchema = boundary.object({ mode: boundary.enumeration('idle', 'all') });
const orientationSchema = boundary.enumeration('portrait', 'landscape_left', 'portrait_upside_down', 'landscape_right');
const inputSchema = boundary.union(
  boundary.object({ kind: boundary.literal('touch'), phase: boundary.enumeration('begin', 'move', 'end'), x: boundary.number, y: boundary.number }),
  boundary.object({ kind: boundary.literal('button'), button: boundary.enumeration('home', 'back') }),
  boundary.object({ kind: boundary.literal('rotate'), orientation: orientationSchema }),
  boundary.object({ kind: boundary.literal('fold'), posture: boundary.enumeration('closed', 'half', 'open') }),
  boundary.object({ kind: boundary.literal('scroll'), x: boundary.number, y: boundary.number, dx: boundary.number, dy: boundary.number }),
  boundary.object({ kind: boundary.literal('key'), key: boundary.string }),
);
/** The hub's screen config for a simulator (GET …/config): only the fields the tab's controls read. */
const simConfigSchema = boundary.object({
  orientation: boundary.optional(boundary.string),
  supportsHingeAngle: boundary.optional(boundary.boolean),
  hingePose: boundary.optional(boundary.nullable(boundary.string)),
  hingeAngle: boundary.optional(boundary.nullable(boundary.number)),
});
const emuFoldSchema = boundary.object({ fold: boundary.optional(boundary.object({ supported: boundary.boolean, posture: boundary.optional(boundary.nullable(boundary.string)), hingeAngle: boundary.optional(boundary.nullable(boundary.number)) })) });
/** serve-emu's GET /api/orientation: `pose` names the turn when it is locked; free rotation has none. */
const emuOrientationSchema = boundary.object({ orientation: boundary.optional(boundary.object({ pose: boundary.optional(boundary.nullable(boundary.string)) })) });
const inputSockets = new DeviceInputSockets();
const frameRates = new StreamFrameRates();
const emulatorLogs = new EmulatorLogs();
/** Recordings running, by device tab; each stops on its own at RECORDING_LIMIT_MS. */
const recordings = new Map<string, { startedAt: number; cap: NodeJS.Timeout }>();
const RECORDING_LIMIT_MS = 10 * 60_000;

/** How device tabs and results name this machine. */
function localMachineLabel(): string {
  return process.platform === 'darwin' ? 'This Mac' : process.platform === 'win32' ? 'This PC' : 'This computer';
}

function localMachineName(): string {
  return os.hostname().replace(/\.local$/i, '');
}

function decode<Value>(value: PaneCommandValue, schema: Parameters<typeof decodeBoundary<Value>>[1], command: string): Value {
  try {
    return decodeBoundary(value ?? {}, schema);
  } catch (cause) {
    throw new PaneError('ERR_DEVICE_INVALID_REQUEST', `The ${command} request is malformed: ${reasonOf(cause)}. Nothing ran.`, `See \`runpane help ${command}\`.`);
  }
}

let service: DeviceService | undefined;
/** The platform each Pane opened last; screenshot, act, run and close act on it when they name none. */
const lastPlatform = new Map<string, DevicePlatform>();

/** Whether the Pane's device for `platform` (or the one it opened last) is on a linked Mac. */
function onMac(paneId: string, platform: DevicePlatform | undefined): boolean {
  const lease = remote?.leaseOf(paneId);
  if (!lease) return false;
  const wanted = platform ?? lastPlatform.get(paneId);
  return wanted === undefined || wanted === lease.platform;
}
let remote: RemoteDevices | undefined;
/** The saved computers' connections, as the device code uses them. */
type DeviceMachines = Pick<MachineConnections, 'invokeOn' | 'machineState' | 'openPortStream'>;
let machines: DeviceMachines | undefined;

/** iOS on a linked Mac for a computer without Xcode. */
function remoteDevices(services: AppServices): RemoteDevices {
  remote ??= new RemoteDevices({
    macs: () => savedMacs(services),
    pinned: () => deviceSettings(services).iosMachineId,
    invoke: (machineId, channel, args) => {
      if (!machines) throw new PaneError('ERR_DEVICE_MAC_OFFLINE', 'Pane has not connected to its saved computers yet.', 'Wait a moment, then try again.');
      return machines.invokeOn(machineId, channel, args).then(result => decodeBoundary(result ?? null, boundary.json));
    },
    openPortStream: (machineId, port) => {
      if (!machines) throw new PaneError('ERR_DEVICE_MAC_OFFLINE', 'Pane has not connected to its saved computers yet.', 'Wait a moment, then try again.');
      return machines.openPortStream(machineId, port);
    },
    self: () => ({ id: services.configManager.getConfig().machineId ?? localMachineName(), name: localMachineName() }),
  }, path.join(getAppDirectory(), 'devices'));
  return remote;
}

/** Main hands over the saved machines' connections once they exist; iOS on a PC routes through them. */
export function setDeviceMachines(connections: DeviceMachines): void {
  machines = connections;
}

/** Saved Macs, in the order the person saved them, with whether each answers now. */
function savedMacs(services: Pick<AppServices, 'configManager'>): DeviceMac[] {
  const computers = services.configManager.getConfig().remoteDaemon?.client.computers ?? [];
  return computers
    .filter(computer => computer.os === 'macOS' && usableRoutes(computer).length > 0 && machines?.machineState(computer.id)?.access !== 'read')
    .map(computer => ({ id: computer.id, name: computer.label, online: machines?.machineState(computer.id)?.status === 'online' }));
}
let appServices: AppServices | undefined;

function paneNameOf(services: AppServices, paneId: string): string {
  return services.sessionManager.getSession(paneId)?.name ?? remotePaneName(paneId) ?? paneId;
}

/** The devices service on this machine; created on the first device call. */
function deviceService(services: AppServices): DeviceService {
  if (service) return service;
  const options: DeviceServiceOptions = {
    root: path.join(getAppDirectory(), 'devices'),
    machineName: localMachineName,
    machineLabel: localMachineLabel,
    findExecutable: findExecutableInPath,
    probeEnvironment: () => (deviceOptions.probeEnvironment ?? defaultProbeEnvironment)(findExecutableInPath),
    maxBooted: () => deviceSettings(services).maxBooted,
    paneName: (paneId) => paneNameOf(services, paneId),
    onChange: (change) => { void followDeviceChange(change); },
    // A recording stops, and saves, before the lease that made it ends.
    beforeRelease: (paneId, id, by) => stopRecordingsOn(services, paneId, id, by),
    log: (message) => console.log(message),
  };
  if (deviceOptions.bootIdentity) options.bootIdentity = deviceOptions.bootIdentity;
  service = new DeviceService(options);
  return service;
}

function deviceSettings(services: Pick<AppServices, 'configManager'>): DeviceSettings {
  return { ...DEFAULT_DEVICE_SETTINGS, ...services.configManager.getConfig().devices };
}

/**
 * The caller of a device tool: an agent's Pane. Device tools act only on devices leased to the
 * calling tab's Pane, so a call with no Pane (a shell outside Pane, or Pane's own UI) or from
 * another machine is refused before anything runs.
 */
function deviceCaller(services: AppServices): DeviceCaller {
  if (isRemotePaneCommand()) {
    throw new PaneError('ERR_DEVICE_LOCAL_ONLY', 'Device tools answer only agents running on this machine. Nothing ran.', 'Run the agent in a Pane on this machine; a machine without Xcode reaches a linked Mac on its own.');
  }
  const caller = paneCommandCaller();
  const session = caller?.paneId ? services.sessionManager.getSession(caller.paneId) : undefined;
  if (!caller?.paneId || !session) {
    throw new PaneError('ERR_DEVICE_NO_PANE', 'Device tools work only for agents running in a Pane tab, and this call came from outside one. Nothing ran.', 'Run the command from a terminal or agent tab inside a Pane.');
  }
  if (!deviceSettings(services).enabled) {
    throw new PaneError('ERR_DEVICE_TOOLS_OFF', 'Agent device tools are turned off in Settings > Devices. Nothing ran.', 'Turn on Settings > Devices > Agent device tools, then try again.');
  }
  const deviceCaller: DeviceCaller = { paneId: caller.paneId, paneName: session.name };
  if (caller.panelId) deviceCaller.panelId = caller.panelId;
  return deviceCaller;
}

function devicePanels(paneId: string): ToolPanel[] {
  return panelManager.getPanelsBySessionAndType(paneId, 'device');
}

/** The device tabs that have shown each device since Pane started, so a lease change reaches all of them. */
const tabsByDevice = new Map<string, Set<string>>();

function rememberTab(deviceId: string, panelId: string): void {
  const tabs = tabsByDevice.get(deviceId) ?? new Set<string>();
  tabs.add(panelId);
  tabsByDevice.set(deviceId, tabs);
}

const holderSchema = boundary.object({ paneId: boundary.string, paneName: boundary.string });
const panelStateSchema = boundary.object({
  deviceId: boundary.optional(boundary.string),
  platform: boundary.enumeration('ios', 'android'),
  name: boundary.string,
  os: boundary.optional(boundary.string),
  machine: boundary.string,
  machineId: boundary.optional(boundary.string),
  machineReason: boundary.optional(boundary.object({ kind: boundary.enumeration('local', 'automatic', 'pinned'), text: boundary.string })),
  phase: boundary.enumeration('installing', 'booting', 'live', 'off', 'in-use', 'closed', 'no-mac', 'mac-offline', 'error'),
  heldBy: boundary.optional(holderSchema),
  macName: boundary.optional(boundary.string),
  openedBy: boundary.optional(boundary.string),
  stoppedBy: boundary.optional(boundary.enumeration('person', 'agent', 'idle', 'freed', 'archived', 'quit', 'outside')),
  recording: boundary.optional(boundary.object({ startedAt: boundary.number })),
  recordingEnded: boundary.optional(boundary.object({
    by: boundary.enumeration('person', 'limit', 'agent', 'device', 'quit'),
    recording: boundary.optional(boundary.object({ path: boundary.string, machine: boundary.optional(boundary.string) })),
    problem: boundary.optional(boundary.string),
    at: boundary.number,
  })),
  driver: boundary.optional(boundary.union(
    boundary.object({ by: boundary.literal('agent'), agent: boundary.string }),
    boundary.object({ by: boundary.literal('person'), agentWaiting: boundary.optional(boundary.string) }),
  )),
});

/** A device tab's state, or undefined for any other tab. */
function panelState(panel: ToolPanel): DevicePanelState | undefined {
  if (panel.type !== 'device') return undefined;
  const state = decodeOptionalBoundary(panel.state.customState, panelStateSchema);
  return state && { ...state };
}

/** Applies `patch` to a device tab's state; a field set to undefined is cleared from the stored state. */
async function setPanelState(panel: ToolPanel, patch: Partial<DevicePanelState>, title?: string): Promise<void> {
  const current = panelManager.getPanel(panel.id) ?? panel;
  const previous = panelState(current);
  if (!previous) return;
  const next: DevicePanelState = { ...previous, ...patch };
  if (next.deviceId) rememberTab(next.deviceId, panel.id);
  // A field set to undefined stays in the update as undefined: that is how the panel store removes it.
  const update: Partial<ToolPanel> = { state: { ...current.state, customState: next } };
  if (title) update.title = title;
  await panelManager.updatePanel(panel.id, update);
}

/** A device tab whose open found the device held by another Pane: in use, naming the device and that Pane. */
function inUseState(services: AppServices, cause: DeviceBusyError): Partial<DevicePanelState> {
  return { phase: 'in-use', deviceId: cause.deviceId, name: cause.deviceName, heldBy: { paneId: cause.holder, paneName: paneNameOf(services, cause.holder) } };
}

/**
 * Device tabs follow their device: live while their Pane holds it, in use, closed or off
 * otherwise, each with who or what stopped it. A recording running in a tab whose device stops ends with it.
 */
async function followDeviceChange(change: DeviceChange): Promise<void> {
  for (const panelId of tabsByDevice.get(change.id) ?? []) {
    const panel = panelManager.getPanel(panelId);
    if (!panel) continue;
    const state = panelState(panel);
    if (!state || state.deviceId !== change.id) continue;
    // A booting tab (Boot, Restart) ends live or with its open's error; a release or shutdown on the way is part of it.
    if (state.phase === 'booting' && change.kind !== 'held') continue;
    if (change.kind === 'held') {
      if (panel.sessionId === change.paneId) await setPanelState(panel, { phase: 'live', heldBy: undefined, stoppedBy: undefined });
      else await setPanelState(panel, { phase: 'in-use', heldBy: { paneId: change.paneId, paneName: appServices ? paneNameOf(appServices, change.paneId) : change.paneId } });
      continue;
    }
    // Taken: the other Pane's tab follows its own lease. The person's Shut down: the tab stays as it is until the device is off.
    if (change.kind === 'released' && (change.reason === 'taken' || change.by === 'person')) continue;
    if (change.kind === 'released' && panel.sessionId === change.paneId) {
      const stoppedBy = change.reason === 'idle' || change.reason === 'archived' ? change.reason : change.by;
      await setPanelState(panel, stoppedBy ? { phase: 'closed', stoppedBy } : { phase: 'closed', stoppedBy: undefined });
    } else if (change.kind === 'released' && state.phase === 'in-use') {
      // The other Pane let go, so this tab's Boot can open the device again.
      await setPanelState(panel, { phase: 'closed', heldBy: undefined, stoppedBy: undefined });
    } else if (change.kind === 'shutdown') {
      fittedFrames.delete(panel.id);
      await setPanelState(panel, { phase: 'off', stoppedBy: change.by });
    } else {
      continue;
    }
    // A device that stopped with no lease ending first (Pane quitting, a crash): its recording ended with it.
    if (change.kind === 'shutdown' && recordings.has(panel.id)) await endRecording(panel, { by: 'device', problem: 'It did not save.', at: Date.now() });
  }
}

/** Ends the tab's recording in main and in its state, saying how it ended. */
async function endRecording(panel: ToolPanel, ended: DeviceRecordingEnd): Promise<void> {
  clearTimeout(recordings.get(panel.id)?.cap);
  recordings.delete(panel.id);
  await setPanelState(panel, { recording: undefined, recordingEnded: ended });
}

/** Stops and saves the recordings `paneId`'s tabs are making on device `id`, before its lease ends. */
async function stopRecordingsOn(services: AppServices, paneId: string, id: string, by: 'agent' | 'device'): Promise<void> {
  for (const panel of devicePanels(paneId)) {
    if (recordings.has(panel.id) && panelState(panel)?.deviceId === id) await finishRecording(services, panel, by).catch(() => undefined);
  }
}

/** An agent's `record stop` on `platform`'s device ended the recording its Pane's tab for that device was making. */
async function agentStoppedRecording(paneId: string, platform: DevicePlatform | undefined, stopped: { exitCode: number; output: string }): Promise<void> {
  for (const panel of devicePanels(paneId)) {
    if (!recordings.has(panel.id) || (platform && panelState(panel)?.platform !== platform)) continue;
    const state = panelState(panel);
    const ended: DeviceRecordingEnd = { by: 'agent', at: Date.now() };
    const file = stopped.exitCode === 0 ? savedRecording(stopped.output) : undefined;
    if (file) ended.recording = state?.machineId ? { path: file, machine: state.machine } : { path: file };
    await endRecording(panel, ended);
  }
}

/** The person's own tab acting for its Pane, as device calls name the caller. */
function ownerOf(services: AppServices, panel: ToolPanel): DeviceCaller {
  return { paneId: panel.sessionId, paneName: paneNameOf(services, panel.sessionId) };
}

/** The MP4 that `record stop --json` saved, from agent-device's output. */
function savedRecording(output: string): string | undefined {
  // The path is a JSON string in agent-device's --json output: decode its escapes (Windows backslashes).
  const quoted = /"(?:path|outPath|output)"\s*:\s*("(?:[^"\\]|\\.)+\.mp4")/.exec(output)?.[1];
  return quoted ? decodeOptionalBoundary(JSON.parse(quoted), boundary.string) : /(\S+\.mp4)/.exec(output)?.[1];
}

/**
 * Stops the tab's recording and records how it ended (`by`) in the tab's state, so every client
 * shows the real cause. Returns the MP4 (beside screenshots on the host, or on the linked Mac),
 * or throws when it did not save.
 */
async function finishRecording(services: AppServices, panel: ToolPanel, by: DeviceRecordingEnd['by']): Promise<DeviceRecording> {
  clearTimeout(recordings.get(panel.id)?.cap);
  recordings.delete(panel.id);
  const state = panelState(panelManager.getPanel(panel.id) ?? panel);
  const ended: DeviceRecordingEnd = { by, at: Date.now() };
  try {
    if (!state) throw new PaneError('ERR_DEVICE_TAB_GONE', 'That device tab is gone.', 'Open the device again.');
    const caller = ownerOf(services, panel);
    if (!state.machineId && !state.deviceId) throw new PaneError('ERR_DEVICE_NOT_OPEN', 'This tab has no device.', 'Open the device again.');
    const stopped = state.machineId ? await remoteDevices(services).act(caller.paneId, ['record', 'stop', '--json']) : await deviceService(services).stopRecording(caller.paneId, state.deviceId ?? '');
    const file = savedRecording(stopped.output);
    if (stopped.exitCode !== 0 || !file) throw new PaneError('ERR_DEVICE_RECORD', `The recording did not save: ${lastLine(stopped.output)}.`, 'Try recording again.');
    const recording: DeviceRecording = { path: file };
    if (state.machineId) recording.machine = state.machine;
    ended.recording = recording;
    return recording;
  } catch (cause) {
    ended.problem = by === 'person' || by === 'limit' ? reasonOf(cause) : 'It did not save.';
    throw cause;
  } finally {
    await setPanelState(panel, { recording: undefined, recordingEnded: ended });
  }
}

/**
 * Whether `devices open` selects the device tab: `default` selects a new tab only, `focus` also
 * reselects one that is already open, and `none` never selects it.
 */
type DeviceTabFocus = 'default' | 'focus' | 'none';

/**
 * The Pane's device tab for `platform`, created in a split beside the caller, as `runpane panels open`
 * does. A new tab is selected unless `focus` is `none`; an open tab stays where it is (so a repeated
 * open never hides the terminal the person is typing in) unless `focus` is `focus`. Selecting brings
 * the tab forward on clients showing this Pane; it never raises the window.
 */
async function ensureDeviceTab(caller: DeviceCaller, platform: DevicePlatform, initial: Partial<DevicePanelState>, focus: DeviceTabFocus): Promise<ToolPanel> {
  const existing = devicePanels(caller.paneId).find(panel => panelState(panel)?.platform === platform);
  const name = platform === 'ios' ? 'iPhone' : 'Android';
  const state: DevicePanelState = { platform, name, machine: localMachineLabel(), phase: 'booting', ...initial };
  if (caller.panelId) state.openedBy = caller.panelId;
  if (existing) {
    await setPanelState(existing, state);
    if (focus === 'focus') await panelManager.setActivePanel(caller.paneId, existing.id, 'split');
    return panelManager.getPanel(existing.id) ?? existing;
  }
  const activate = focus !== 'none';
  return panelManager.createPanel({
    sessionId: caller.paneId,
    type: 'device',
    title: state.name,
    initialState: { customState: state },
    metadata: caller.panelId ? { openPlacement: 'split', openedBy: { source: 'agent', panelId: caller.panelId } } : { openPlacement: 'split' },
    activate,
    announceActivation: activate,
  });
}

/** iOS for a computer without Xcode: the device opens on a linked Mac Pane picks (or the pinned one). */
async function openOnMac(services: AppServices, caller: DeviceCaller, device: string | undefined, focus: DeviceTabFocus) {
  // Only the desktop app keeps connections to saved computers; headless Pane has none to reach a Mac through.
  if (!machines) {
    throw new PaneError('ERR_DEVICE_NEEDS_DESKTOP', 'This computer has no Xcode, and iOS on a linked Mac needs Pane\'s desktop app here; headless Pane does not connect to saved computers. Nothing was opened.', 'Open the Pane desktop app on this computer, or run the agent on the Mac. Android works here now.');
  }
  const panel = await ensureDeviceTab(caller, 'ios', { phase: 'booting' }, focus);
  try {
    const { lease, device: summary } = await remoteDevices(services).open(caller.paneId, caller.paneName, 'ios', device);
    const why = lease.reason === 'pinned'
      ? `Runs on ${lease.macName}, pinned in Settings > Devices. This computer has no Xcode.`
      : `Runs on ${lease.macName}. This computer has no Xcode.`;
    await setPanelState(panel, { deviceId: summary.id, name: summary.name, os: summary.os, machine: lease.macName, machineId: lease.macId, machineReason: { kind: lease.reason, text: why }, phase: 'live', heldBy: undefined, stoppedBy: undefined }, summary.name);
    const marker: DeviceOpenMarker = { kind: 'pane-device', panelId: panel.id, name: summary.name, machine: lease.macName };
    if (summary.os) marker.os = summary.os;
    return {
      ok: true,
      device: summary,
      machine: {
        name: lease.macName,
        reason: lease.reason === 'pinned'
          ? `${lease.macName} is pinned in Settings > Devices to run iOS for this computer, which has no Xcode.`
          : `This computer has no Xcode, so Pane picked ${lease.macName}, the first online Mac with Xcode.`,
      },
      panelId: panel.id,
      paneDevice: marker,
      next: `See it with device_screenshot and drive it with device_act as on this computer. device_run syncs this worktree (uncommitted edits included) to Pane's checkout on ${lease.macName} and runs the command there, such as \`npx expo run:ios\`; pass --background for Metro. Call device_close when done.`,
    };
  } catch (cause) {
    if (cause instanceof PaneError && cause.code === 'ERR_DEVICE_NO_MAC') await setPanelState(panel, { phase: 'no-mac' });
    else if (cause instanceof MacUnavailableError) await setPanelState(panel, { phase: 'mac-offline', macName: cause.macName });
    else if (cause instanceof PaneError && cause.code === 'ERR_DEVICE_BUSY') await setPanelState(panel, { phase: 'in-use' });
    else await setPanelState(panel, { phase: 'error' });
    throw cause;
  }
}

/** The device tab of `paneId` for `platform`, or for the platform it opened last. */
function deviceTabOf(paneId: string, platform: DevicePlatform | undefined): ToolPanel | undefined {
  const wanted = platform ?? lastPlatform.get(paneId);
  return devicePanels(paneId).find(panel => wanted === undefined || panelState(panel)?.platform === wanted);
}

/** The agent in the tab that called a device tool, by its configured name ("Claude Code"). */
function callerAgent(caller: DeviceCaller): string {
  const panel = caller.panelId ? panelManager.getPanel(caller.panelId) : undefined;
  const custom = decodeOptionalBoundary(panel?.state.customState, boundary.object({ agent: boundary.optional(boundary.string), agentType: boundary.optional(boundary.string) }));
  const id = custom?.agent ?? custom?.agentType;
  return id ? agentLabel(id) : 'The agent';
}

/**
 * Who drives each device tab. An agent's device_act, device_run and device_close wait while the
 * person has taken over, for 4 minutes: under runpane's 5-minute act timeout, so the agent hears why.
 */
const drivers = new DeviceDriverGate({
  read: (tabId) => { const panel = panelManager.getPanel(tabId); return panel ? panelState(panel)?.driver : undefined; },
  write: async (tabId, driver) => { const panel = panelManager.getPanel(tabId); if (panel) await setPanelState(panel, { driver }); },
  waitMs: 4 * 60_000,
  pollMs: 500,
  lingerMs: 2_000,
});

/** Runs an agent's device call as the driver of its device tab (see `drivers`). */
function driving<Result>(caller: DeviceCaller, platform: DevicePlatform | undefined, work: () => Promise<Result>): Promise<Result> {
  const tab = deviceTabOf(caller.paneId, platform);
  return tab ? drivers.run(tab.id, callerAgent(caller), paneCommandSignal(), work) : work();
}

/** How the device handlers probe what this machine can run and tell a device's boot; tests pass a stand-in machine. */
export interface DeviceHandlerOptions {
  probeEnvironment?: (findExecutable: (name: string) => string | null) => ProbeEnvironment;
  bootIdentity?: DeviceServiceOptions['bootIdentity'];
}
let deviceOptions: DeviceHandlerOptions = {};

/**
 * The simulators and emulators the agent in `tab` opened that its Pane still holds, with what each
 * uses. A linked Mac's device counts too; its memory is on that Mac, so it is unknown here.
 */
export async function devicesOpenedBy(tab: Pick<ToolPanel, 'id' | 'sessionId'>): Promise<Array<{ name: string; platform: DevicePlatform; memoryMB?: number }>> {
  const held = devicePanels(tab.sessionId).flatMap(panel => {
    const state = panelState(panel);
    if (!state || state.openedBy !== tab.id) return [];
    if (state.machineId) return remote?.leaseOf(tab.sessionId)?.platform === state.platform ? [state] : [];
    return state.deviceId && service?.lifecycle.holderOf(state.deviceId) === tab.sessionId ? [state] : [];
  });
  return Promise.all(held.map(async ({ name, platform, deviceId, machineId }) => {
    const bytes = machineId || !deviceId ? 0 : await deviceMemory(deviceId);
    return bytes > 0 ? { name, platform, memoryMB: bytes / 1024 / 1024 } : { name, platform };
  }));
}

export function registerDeviceHandlers(ipcMain: Pick<IpcMain, 'handle'>, services: AppServices, commandRegistry: PaneCommandRegistry, options: DeviceHandlerOptions = {}): void {
  deviceOptions = options;
  appServices = services;
  const devices = () => deviceService(services);

  commandRegistry.register('runpane:devices:list', async () => {
    deviceCaller(services);
    const local = await devices().list();
    // Without Xcode here, iOS comes from the Mac Pane would pick.
    const onMac = (await devices().probe()).ios.ready ? [] : await remoteDevices(services).list();
    return { ok: true, devices: [...local, ...onMac] };
  });

  commandRegistry.register('runpane:devices:open', async (request: PaneCommandValue) => {
    const caller = deviceCaller(services);
    const { platform, device, noFocus, focus: wantsFocus } = decode(request, openSchema, 'devices open');
    if (noFocus === true && wantsFocus === true) {
      throw new PaneError('ERR_DEVICE_INVALID_REQUEST', 'The devices open request asks for both focus and noFocus. Nothing was opened.', 'Pass one of --focus or --no-focus, or neither.');
    }
    const focus: DeviceTabFocus = noFocus === true ? 'none' : wantsFocus === true ? 'focus' : 'default';
    lastPlatform.set(caller.paneId, platform);
    if (platform === 'ios' && !(await devices().probe()).ios.ready) return openOnMac(services, caller, device, focus);
    const panel = await ensureDeviceTab(caller, platform, { phase: devices().helpersInstalled() ? 'booting' : 'installing' }, focus);
    try {
      const opened = await devices().open(caller, device ? { platform, device } : { platform }, (phase) => { void setPanelState(panel, { phase }); });
      const summary = opened.device;
      // A tab that last showed a Mac's device now shows this machine's: the Mac fields go.
      await setPanelState(panel, { deviceId: summary.id, name: summary.name, os: summary.os, machine: summary.machine, phase: 'live', heldBy: undefined, machineId: undefined, macName: undefined, machineReason: { kind: 'local', text: `Runs on ${summary.machine}.` } }, summary.name);
      const marker: DeviceOpenMarker = { kind: 'pane-device', panelId: panel.id, name: summary.name, machine: summary.machine };
      if (summary.os) marker.os = summary.os;
      return {
        ok: true,
        device: summary,
        machine: { name: localMachineName(), reason: `${localMachineName()} is this machine and can run ${platform === 'ios' ? 'iOS simulators' : 'Android emulators'}.` },
        panelId: panel.id,
        paneDevice: marker,
        next: 'See it with device_screenshot. Drive it with device_act: `open <app id>`, then `snapshot -i` for @refs, then `press @eN --settle`. Build and run your app with device_run. Call device_close when done.',
      };
    } catch (cause) {
      if (cause instanceof DeviceBusyError) {
        await setPanelState(panel, inUseState(services, cause));
      } else {
        await setPanelState(panel, { phase: 'error' });
      }
      throw cause;
    }
  });

  commandRegistry.register('runpane:devices:screenshot', async (request: PaneCommandValue) => {
    const caller = deviceCaller(services);
    const { platform } = decode(request, targetSchema, 'devices screenshot');
    const shot = onMac(caller.paneId, platform) ? await remoteDevices(services).screenshot(caller.paneId) : await devices().screenshot(caller, platform);
    return { ok: true, ...shot, mimeType: 'image/png' };
  });

  commandRegistry.register('runpane:devices:act', async (request: PaneCommandValue) => {
    const caller = deviceCaller(services);
    const { args, platform } = decode(request, actSchema, 'devices act');
    refuseRetarget(args);
    return driving(caller, platform, async () => {
      const result = onMac(caller.paneId, platform) ? await remoteDevices(services).act(caller.paneId, args) : await devices().act(caller, args, platform);
      // The agent's session is the tab's Pane's: its record stop ends the tab's recording too.
      if (args[0] === 'record' && args[1] === 'stop') await agentStoppedRecording(caller.paneId, onMac(caller.paneId, platform) ? 'ios' : platform ?? lastPlatform.get(caller.paneId), result);
      return { ok: true, ...result };
    });
  });

  commandRegistry.register('runpane:devices:run', async (request: PaneCommandValue) => {
    const caller = deviceCaller(services);
    const { command, background, waitMs, platform } = decode(request, runSchema, 'devices run');
    // Waits while the person has taken over this device, like device_act.
    return driving(caller, platform, async () => {
      const session = services.sessionManager.getSession(caller.paneId);
      const macLease = onMac(caller.paneId, platform) ? remote?.leaseOf(caller.paneId) : undefined;
      if (macLease) {
        // Builds for a Mac run in Pane's checkout there, synced from this worktree (uncommitted edits included).
        const ran = await remoteDevices(services).run(caller.paneId, session?.worktreePath ?? process.cwd(), command, { background: background === true, waitMs: waitMs ?? RUN_WAIT_MS });
        const result: DeviceRunResult = { ok: true, synced: ran.synced, machine: macLease.macName };
        if (ran.job) {
          result.cwd = ran.job.cwd;
          result.jobId = ran.job.jobId;
          result.state = ran.job.state;
          result.logTail = ran.job.logTail;
          if (ran.job.exitCode !== undefined) result.exitCode = ran.job.exitCode;
        }
        return result;
      }
      devices().held(caller.paneId, platform);
      if (!command) return { ok: true, synced: false, cwd: session?.worktreePath };
      const { jobId, state, exitCode, logTail } = await devices().run(caller.paneId, command, session?.worktreePath ?? process.cwd(), { background: background === true, waitMs: waitMs ?? RUN_WAIT_MS });
      const result: DeviceRunResult = { ok: true, cwd: session?.worktreePath ?? process.cwd(), machine: localMachineName(), jobId, state, logTail };
      if (exitCode !== undefined) result.exitCode = exitCode;
      return result;
    });
  });

  commandRegistry.register('runpane:devices:close', async (request: PaneCommandValue) => {
    const caller = deviceCaller(services);
    const { platform } = decode(request, targetSchema, 'devices close');
    // Waits while the person has taken over this device, like device_act.
    return driving(caller, platform, async () => {
      // No platform closes every device the Pane holds, here and on a linked Mac.
      const closed: string[] = [];
      let jobsStopped = 0;
      const macLease = remote?.leaseOf(caller.paneId);
      if (macLease && (platform === undefined || platform === macLease.platform)) {
        const macTabs = devicePanels(caller.paneId).filter(panel => panelState(panel)?.machineId);
        // A recording stops, and saves, while the Mac still holds the device.
        for (const panel of macTabs) if (recordings.has(panel.id)) await finishRecording(services, panel, 'agent').catch(() => undefined);
        const onTheMac = await remoteDevices(services).close(caller.paneId);
        closed.push(...onTheMac.closed);
        jobsStopped += onTheMac.jobsStopped;
        for (const panel of macTabs) await setPanelState(panel, { phase: 'closed', stoppedBy: 'agent' });
      }
      if (platform === undefined || !macLease || platform !== macLease.platform) {
        const here = await devices().close(caller, platform);
        closed.push(...here.closed);
        jobsStopped += here.jobsStopped;
      }
      return { ok: true, closed, jobsStopped };
    });
  });

  commandRegistry.register('runpane:devices:usage', async () => {
    if (isRemotePaneCommand()) throw new PaneError('ERR_DEVICE_LOCAL_ONLY', 'Device usage answers only callers on this machine.', 'Run it on that machine.');
    return { ok: true, machines: [await devices().usage()] };
  });

  commandRegistry.register('runpane:devices:free', async (request: PaneCommandValue) => {
    if (isRemotePaneCommand()) throw new PaneError('ERR_DEVICE_LOCAL_ONLY', 'Freeing devices answers only callers on this machine.', 'Run it on that machine.');
    const { mode } = decode(request, freeSchema, 'devices free');
    return { ok: true, machine: localMachineName(), ...(await devices().free(mode)) };
  });

  registerDeviceTabChannels(ipcMain, services, commandRegistry);

  // Both read what they saved, so archiving after a restart still erases Pane's devices and cleans the Mac's checkout.
  services.sessionManager.on('session-deleted', ({ id }: { id: string }) => {
    lastPlatform.delete(id);
    sweepCaptures(id).catch((cause) => console.warn(`[devices] removing ${id}'s screenshots and recordings failed: ${reasonOf(cause)}`));
    devices().paneArchived(id).catch((cause) => console.warn(`[devices] archive cleanup for ${id} failed: ${reasonOf(cause)}`));
    remoteDevices(services).archived(id).catch((cause) => console.warn(`[devices] archive cleanup on the Mac for ${id} failed: ${reasonOf(cause)}`));
  });

  registerMacDeviceHandler(commandRegistry, devices, path.join(getAppDirectory(), 'devices'));

  // After a crash or force quit: devices Pane booted still run, and tabs still show recordings that died with it.
  const leftovers = setTimeout(() => { cleanUpAfterLastRun(services).catch((cause) => console.warn(`[devices] cleaning up after the last run failed: ${reasonOf(cause)}`)); }, LEFTOVER_DELAY_MS);
  leftovers.unref();
}

/** How long after start Pane looks for what its last run left behind, so it never slows the first window. */
const LEFTOVER_DELAY_MS = 5_000;

/** Shuts down the devices Pane booted before it last quit uncleanly, and ends recordings that run nowhere now. */
async function cleanUpAfterLastRun(services: AppServices): Promise<void> {
  for (const session of services.sessionManager.getAllSessions()) {
    for (const panel of devicePanels(session.id)) {
      const state = panelState(panel);
      if (state?.recording && !recordings.has(panel.id)) await setPanelState(panel, { recording: undefined, recordingEnded: { by: 'quit', problem: 'It did not save.', at: Date.now() } });
      if (state?.deviceId) rememberTab(state.deviceId, panel.id);
    }
  }
  const stopped = await deviceService(services).shutDownLeftovers().catch((cause) => {
    console.warn(`[devices] shutting down the devices Pane's last run left running failed: ${reasonOf(cause)}`);
    return [];
  });
  if (stopped.length > 0) console.log(`[devices] shut down ${stopped.length} device(s) Pane booted before it last quit`);
}

type IpcResponse<Data> = { success: true; data: Data } | { success: false; error: string };

async function respond<Data>(work: () => Promise<Data> | Data): Promise<IpcResponse<Data>> {
  try {
    return { success: true, data: await work() };
  } catch (cause) {
    return { success: false, error: cause instanceof PaneError ? paneErrorText(cause) : reasonOf(cause) };
  }
}

/** Deletes the screenshots and recordings of an archived Pane (their names start with its id). */
async function sweepCaptures(paneId: string): Promise<void> {
  for (const kind of ['screenshots', 'recordings']) {
    const folder = path.join(getAppDirectory(), 'devices', kind);
    const names = await readdir(folder).catch(() => []);
    await Promise.all(names.filter(name => name.startsWith(`${paneId}-`)).map(name => rm(path.join(folder, name), { force: true })));
  }
}

/** Android key codes (KeyEvent) for the named keys a person types into an emulator. */
const ANDROID_KEYCODES = new Map([['Enter', 66], ['Backspace', 67], ['Delete', 112], ['Tab', 61], ['Escape', 111], ['ArrowUp', 19], ['ArrowDown', 20], ['ArrowLeft', 21], ['ArrowRight', 22]]);

/** A scroll gathered per emulator until the wheel rests, so one flick is one swipe. */
const SCROLL_SETTLE_MS = 120;
/** Shorter swipes would land as taps. */
const MIN_SWIPE = 0.03;
const pendingScrolls = new Map<string, { x: number; y: number; dx: number; dy: number; timer: NodeJS.Timeout }>();

function scrollEmulator(service: DeviceService, deviceId: string, input: Extract<DeviceInput, { kind: 'scroll' }>): void {
  const pending = pendingScrolls.get(deviceId);
  if (pending) clearTimeout(pending.timer);
  const scroll = { x: pending?.x ?? input.x, y: pending?.y ?? input.y, dx: (pending?.dx ?? 0) + input.dx, dy: (pending?.dy ?? 0) + input.dy };
  pendingScrolls.set(deviceId, { ...scroll, timer: setTimeout(() => {
    pendingScrolls.delete(deviceId);
    // The swipe runs the other way from the pointer, as a finger drags content.
    const to = (from: number, delta: number) => Math.min(1, Math.max(0, from - delta));
    const x2 = to(scroll.x, scroll.dx);
    const y2 = to(scroll.y, scroll.dy);
    if (Math.hypot(x2 - scroll.x, y2 - scroll.y) < MIN_SWIPE) return;
    void service.emulatorCall(deviceId, 'swipe', { x1: scroll.x, y1: scroll.y, x2, y2 }).catch(() => undefined);
  }, SCROLL_SETTLE_MS) });
}

/** Where each emulator's current touch began: a touch becomes a tap, or a swipe when it moved. */
const touchStarts = new Map<string, { x: number; y: number }>();
const TAP_SLOP = 0.02;

async function emulatorInput(service: DeviceService, deviceId: string, input: DeviceInput): Promise<void> {
  if (input.kind === 'button') {
    await service.emulatorCall(deviceId, 'key', { key: input.button });
    return;
  }
  if (input.kind === 'rotate') {
    await service.emulatorCall(deviceId, 'orientation', { orientation: input.orientation });
    return;
  }
  if (input.kind === 'fold') {
    await service.emulatorCall(deviceId, 'fold', input.posture === 'half' ? { hingeAngle: 90 } : { posture: input.posture === 'open' ? 'opened' : 'closed' });
    return;
  }
  if (input.kind === 'key') {
    // A character is typed as text; Enter, Backspace, arrows and the like are Android key codes.
    const keycode = ANDROID_KEYCODES.get(input.key);
    if (keycode !== undefined) await service.emulatorCall(deviceId, 'key', { keycode });
    else if (input.key.length === 1) await service.emulatorCall(deviceId, 'text', { text: input.key });
    return;
  }
  if (input.kind === 'scroll') {
    scrollEmulator(service, deviceId, input);
    return;
  }
  if (input.phase === 'begin') {
    touchStarts.set(deviceId, { x: input.x, y: input.y });
    return;
  }
  if (input.phase !== 'end') return;
  const start = touchStarts.get(deviceId) ?? { x: input.x, y: input.y };
  touchStarts.delete(deviceId);
  if (Math.hypot(input.x - start.x, input.y - start.y) < TAP_SLOP) await service.emulatorCall(deviceId, 'tap', { x: input.x, y: input.y });
  else await service.emulatorCall(deviceId, 'swipe', { x1: start.x, y1: start.y, x2: input.x, y2: input.y });
}

/** The last line of agent-device's output: its error, when a command fails. */
function lastLine(output: string): string {
  return output.trim().split('\n').pop() || 'agent-device failed';
}

function orientationOf(value: string | undefined): DeviceOrientation | undefined {
  return value === 'portrait' || value === 'landscape_left' || value === 'portrait_upside_down' || value === 'landscape_right' ? value : undefined;
}

function withPosture(posture: DevicePosture | undefined): NonNullable<DeviceControls['fold']> {
  return posture ? { posture } : {};
}

/**
 * Each tab's last frame and its scaled copy: a still screen sends the same bytes again (as a new
 * buffer), and comparing bytes costs far less than scaling them.
 */
const fittedFrames = new Map<string, { source: Buffer; maxPx: number; url: string }>();
/** Scales remote viewers' frames outside the main process. */
const frameScaler = new FrameScaler();

/**
 * `frame` as a data URL no larger than `maxPx` on its longest side (scaled off the main thread),
 * or whole when no size is asked, it already fits or it cannot be scaled here. `panelId` keys the
 * copy kept for a frame that repeats.
 */
async function fittedFrame(panelId: string, frame: Buffer, maxPx: number | undefined): Promise<string> {
  if (maxPx === undefined) return imageDataUrl(frame);
  const cached = fittedFrames.get(panelId);
  if (cached && cached.maxPx === maxPx && cached.source.equals(frame)) return cached.url;
  const scaled = await frameScaler.scale(frame, maxPx);
  if (!scaled) return imageDataUrl(frame);
  fittedFrames.set(panelId, { source: frame, maxPx, url: scaled });
  return scaled;
}

/** A frame as a data URL: PNG from an emulator, JPEG from a simulator's stream. */
function imageDataUrl(frame: Buffer): string {
  const png = frame.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return `data:image/${png ? 'png' : 'jpeg'};base64,${frame.toString('base64')}`;
}

/**
 * The person's device tab. `devices:*` are host channels, so a desktop switched to another
 * computer, the browser app and phones reach the device on the Pane they show. They are the UI's
 * own (agents reach runpane commands), so the person can drive any device their tab shows.
 * Settings > Devices is about this computer, so its channels stay local.
 */
function registerDeviceTabChannels(ipcMain: Pick<IpcMain, 'handle'>, services: AppServices, commandRegistry: PaneCommandRegistry): void {
  const devices = () => deviceService(services);
  const panelOf = (panelId: PaneCommandValue) => {
    // The person's tab only: an agent or a teammate drives devices through the guarded device tools.
    if (paneCommandCaller() || teammatePaneCaller()) {
      throw new PaneError('ERR_DEVICE_TAB_ONLY', 'This channel belongs to the person\'s device tab. Nothing ran.', 'Agents use device_screenshot, device_act and the other device tools.');
    }
    const id = decodeOptionalBoundary(panelId, boundary.string);
    const panel = id === undefined ? undefined : panelManager.getPanel(id);
    const state = panel ? panelState(panel) : undefined;
    if (!panel || !state) throw new PaneError('ERR_DEVICE_TAB_GONE', 'That device tab is gone.', 'Close it and open the device again.');
    return { panel, state };
  };
  /** Where the tab's device streams and takes input: this machine's hub, or a linked Mac's through its tunnel. */
  const streamOf = (panel: ToolPanel, state: DevicePanelState & { deviceId: string }) => (state.machineId ? remoteDevices(services).stream(panel.sessionId) : devices().stream(state.deviceId));
  const owner = (panel: ToolPanel): DeviceCaller => ownerOf(services, panel);

  /** The person's touches and buttons, sent from main so the hub token never reaches the renderer. */
  commandRegistry.register('devices:input', (panelId: PaneCommandValue, input: PaneCommandValue) => respond(async () => {
    const { panel, state } = panelOf(panelId);
    if (!state.deviceId || state.phase !== 'live') return false;
    const decoded = decodeBoundary(input, inputSchema);
    if (state.platform === 'android' && !state.machineId) {
      await emulatorInput(devices(), state.deviceId, decoded);
      return true;
    }
    const deviceId = state.deviceId;
    // Asked once per input socket, not per touch, so a drag's moves keep their order.
    const stream = () => streamOf(panel, { ...state, deviceId });
    inputSockets.send(`${state.machineId ?? 'local'}:${deviceId}`, inputMessages(decoded, state.platform), stream);
    return true;
  }));

  /**
   * `pane-media://device/<panelId>?max=<px>`: the device's live MJPEG stream, proxied with the hub
   * token. `max` sizes the stream to the tab (its longest side in device pixels), so the hub
   * encodes no pixels the tab would throw away.
   */
  registerMediaRoute('device', async (request, url) => {
    const { panel, state } = panelOf(url.pathname.slice(1));
    const deviceId = state.deviceId;
    if (!deviceId || state.phase !== 'live') return new Response(null, { status: 404 });
    // A linked Mac's hub is reached through the one-port tunnel; the token stays in main either way.
    const info = await streamOf(panel, { ...state, deviceId });
    const size = state.platform === 'ios' ? streamSize(url.searchParams.get('max')) : undefined;
    // A stream the hub could not size still plays, at the device's native size.
    if (size !== undefined) await sizeStream(info, size).catch((cause) => console.warn(`[devices] sizing the stream of ${deviceId} failed: ${reasonOf(cause)}`));
    const upstream = await fetch(info.streamUrl, { signal: request.signal, headers: { Authorization: `Bearer ${info.token}` } });
    if (!upstream.ok || !upstream.body) return new Response(null, { status: 502 });
    return new Response(frameRates.count(panel.id, upstream.body), { headers: { 'Content-Type': upstream.headers.get('content-type') ?? 'multipart/x-mixed-replace; boundary=frame', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  });

  /**
   * One frame as a data URL: the chat card's thumbnail, and the frame view on phones, in the
   * browser app and on a desktop switched to this computer. Given `maxPx` (the viewer's longest
   * side in device pixels), a larger frame is scaled down to it, so a remote viewer downloads
   * only the pixels it shows.
   */
  commandRegistry.register('devices:frame', (panelId: PaneCommandValue, maxPx: PaneCommandValue) => respond(async () => {
    const { panel, state } = panelOf(panelId);
    if (!state.deviceId) throw new PaneError('ERR_DEVICE_NOT_OPEN', 'This tab has no device yet.', 'Wait for it to boot.');
    const frame = state.machineId ? await remoteDevices(services).frame(panel.sessionId) : await devices().latestFrame(state.deviceId);
    const px = decodeOptionalBoundary(maxPx, boundary.number);
    return fittedFrame(panel.id, frame, px === undefined ? undefined : streamSize(String(px)));
  }));

  /** What the device can do now (turn, fold) and how it is turned and folded, for the tab's controls. */
  commandRegistry.register('devices:controls', (panelId: PaneCommandValue) => respond(async (): Promise<DeviceControls> => {
    const { panel, state } = panelOf(panelId);
    const deviceId = state.deviceId;
    if (!deviceId || state.phase !== 'live') return {};
    if (state.platform === 'android' && !state.machineId) {
      const [fold, orientation] = await Promise.all([
        devices().emulatorCall(deviceId, 'fold').then(async response => decodeOptionalBoundary(await response.json(), emuFoldSchema)),
        devices().emulatorCall(deviceId, 'orientation').then(async response => decodeOptionalBoundary(await response.json(), emuOrientationSchema)),
      ]);
      const controls: DeviceControls = {};
      controls.orientation = orientationOf(orientation?.orientation?.pose ?? undefined) ?? 'portrait';
      if (fold?.fold?.supported) controls.fold = withPosture(fold.fold.posture === 'closed' ? 'closed' : fold.fold.posture === 'half_opened' ? 'half' : fold.fold.posture === 'opened' ? 'open' : undefined);
      return controls;
    }
    // A device that stopped while the tab showed it (outside Pane here; idle, freed or outside on a
    // linked Mac) leaves the tab saying why.
    if (state.machineId) {
      const onMac = await remoteDevices(services).status(panel.sessionId);
      if (onMac && (!onMac.held || onMac.booted === false)) {
        const phase = onMac.booted === false ? 'off' : 'closed';
        await setPanelState(panel, onMac.stoppedBy ? { phase, stoppedBy: onMac.stoppedBy } : { phase });
        if (recordings.has(panel.id)) await endRecording(panel, { by: 'device', problem: 'It did not save.', at: Date.now() });
        return {};
      }
    } else if (await devices().isBooted(deviceId) === false) {
      await setPanelState(panel, { phase: 'off', stoppedBy: 'outside' });
      if (recordings.has(panel.id)) await finishRecording(services, panel, 'device').catch(() => undefined);
      return {};
    }
    const info = await streamOf(panel, { ...state, deviceId });
    const response = await fetch(info.streamUrl.replace(/\/stream\.mjpeg$/, '/config'), { headers: { Authorization: `Bearer ${info.token}` }, signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return {};
    const config = decodeOptionalBoundary(await response.json(), simConfigSchema);
    const controls: DeviceControls = {};
    const turned = orientationOf(config?.orientation);
    if (turned) controls.orientation = turned;
    if (config?.supportsHingeAngle) {
      const pose = config.hingePose;
      controls.fold = withPosture(pose === 'closed' ? 'closed' : pose === 'open' ? 'open' : pose ? 'half' : undefined);
    }
    return controls;
  }));

  /**
   * A full-resolution screenshot for Copy, Save, Mark up and Screenshot to chat, saved as a PNG on
   * the host. Given `image` (a marked-up screenshot as a PNG data URL), it saves that instead.
   */
  commandRegistry.register('devices:capture', (panelId: PaneCommandValue, image: PaneCommandValue, pathOnly: PaneCommandValue) => respond(async (): Promise<DeviceCapture> => {
    const { panel, state } = panelOf(panelId);
    const drawn = decodeOptionalBoundary(image, boundary.string);
    if (drawn !== undefined) {
      const png = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(drawn)?.[1];
      if (!png) throw new PaneError('ERR_DEVICE_INVALID_REQUEST', 'The marked-up screenshot is not a PNG, so nothing was saved.', 'Mark it up again.');
      const folder = path.join(getAppDirectory(), 'devices', 'screenshots');
      await mkdir(folder, { recursive: true });
      const file = path.join(folder, `${panel.sessionId}-${Date.now()}-marked.png`);
      await writeFile(file, Buffer.from(png, 'base64'));
      return { path: file, dataUrl: drawn };
    }
    if (!state.deviceId || state.phase !== 'live') throw new PaneError('ERR_DEVICE_OFF', 'The device is not running, so there is no screen to capture.', 'Boot it from the device tab.');
    const caller = owner(panel);
    const shot = state.machineId ? await remoteDevices(services).screenshot(caller.paneId) : await devices().screenshot(caller, state.platform);
    // A client that only types the path (a phone, for a terminal agent) skips the image's bytes.
    if (pathOnly === true) return { path: shot.path, dataUrl: '' };
    return { path: shot.path, dataUrl: `data:image/png;base64,${(await readFile(shot.path)).toString('base64')}` };
  }));

  /**
   * Types `text` at the prompt of a terminal agent tab in the device tab's Pane, unsent: a
   * screenshot's path, a recording's path or log lines. Newlines stay text inside one bracketed paste.
   */
  commandRegistry.register('devices:stage', (panelId: PaneCommandValue, targetPanelId: PaneCommandValue, text: PaneCommandValue) => respond(() => {
    const { panel } = panelOf(panelId);
    const targetId = decodeOptionalBoundary(targetPanelId, boundary.string);
    const content = decodeOptionalBoundary(text, boundary.string);
    const target = targetId ? panelManager.getPanel(targetId) : undefined;
    if (!target || target.sessionId !== panel.sessionId || target.type !== 'terminal' || content === undefined) {
      throw new PaneError('ERR_DEVICE_STAGE_TARGET', 'That agent tab is gone from this Pane, so nothing was typed.', 'Open the agent tab again, then try once more.');
    }
    if (terminalPanelManager.showsQuestion(target.id)) {
      throw new PaneError('ERR_DEVICE_STAGE_QUESTION', 'The agent in that tab is asking a question or showing a menu, where typed text could pick an answer, so nothing was typed.', 'Answer it first, then try once more.');
    }
    terminalPanelManager.writeToTerminal(target.id, stagedPromptText(content, terminalPanelManager.isBracketedPasteEnabled(target.id)));
    return true;
  }));

  /**
   * Starts a screen recording, or stops it and returns the MP4. A recording belongs to the tab in
   * main, so it keeps going while the tab is not shown, and stops on its own after 10 minutes. The
   * tab's state carries it while it runs and how it ended, so every client shows both.
   */
  commandRegistry.register('devices:record', (panelId: PaneCommandValue, action: PaneCommandValue) => respond(async (): Promise<DeviceRecording | null> => {
    const { panel, state } = panelOf(panelId);
    if (action !== 'start') {
      if (!recordings.has(panel.id)) throw new PaneError('ERR_DEVICE_RECORD', 'This tab is not recording, so nothing was saved.', 'Press Record to start one.');
      return finishRecording(services, panel, 'person');
    }
    if (!state.deviceId || state.phase !== 'live') throw new PaneError('ERR_DEVICE_OFF', 'The device is not running, so there is nothing to record.', 'Boot it from the device tab.');
    // A tab closed while recording leaves its recording running; stop it so this one can start.
    for (const [tabId, running] of recordings) {
      if (panelManager.getPanel(tabId)) continue;
      clearTimeout(running.cap);
      recordings.delete(tabId);
      await (state.machineId ? remoteDevices(services).act(owner(panel).paneId, ['record', 'stop']) : devices().act(owner(panel), ['record', 'stop'], state.platform)).catch(() => undefined);
    }
    const caller = owner(panel);
    // The video starts while `record start` runs, which takes seconds on a busy Mac: the clock
    // counts from the click, so it matches the video's length.
    const startedAt = Date.now();
    const args = ['record', 'start'];
    if (!state.machineId) {
      const folder = path.join(getAppDirectory(), 'devices', 'recordings');
      await mkdir(folder, { recursive: true });
      args.push(path.join(folder, `${caller.paneId}-${Date.now()}.mp4`));
    }
    const started = state.machineId ? await remoteDevices(services).act(caller.paneId, [...args, '--scope', 'device', '--hide-touches']) : await devices().act(caller, [...args, '--scope', 'device', '--hide-touches'], state.platform);
    if (started.exitCode !== 0) throw new PaneError('ERR_DEVICE_RECORD', `The recording did not start: ${lastLine(started.output)}.`, 'Try again; if an agent is recording this device, wait for it to stop.');
    const cap = setTimeout(() => { void finishRecording(services, panel, 'limit').catch((cause) => console.warn(`[devices] stopping a recording at its limit failed: ${reasonOf(cause)}`)); }, RECORDING_LIMIT_MS);
    cap.unref();
    recordings.set(panel.id, { startedAt, cap });
    await setPanelState(panel, { recording: { startedAt }, recordingEnded: undefined });
    return null;
  }));

  /**
   * When the tab's recording started (epoch ms), or null: what tabs read before the tab's state
   * carried the recording. Kept for phones and browser apps from those versions.
   */
  commandRegistry.register('devices:recording', (panelId: PaneCommandValue) => respond(() => {
    const { panel } = panelOf(panelId);
    return recordings.get(panel.id)?.startedAt ?? null;
  }));

  /** The device's app log after `since`, for the tab's Logs view. */
  commandRegistry.register('devices:logs', (panelId: PaneCommandValue, since: PaneCommandValue) => respond(async (): Promise<DeviceLogPage> => {
    const { panel, state } = panelOf(panelId);
    const deviceId = state.deviceId;
    const after = decodeOptionalBoundary(since, boundary.number) ?? 0;
    if (!deviceId || state.phase !== 'live') return { lines: [], next: after, problem: 'The device is not running.' };
    const info = await streamOf(panel, { ...state, deviceId });
    if (state.platform === 'ios') return simulatorLogs(info, deviceId, after);
    // The emulator's serial is the stream path's segment (…/serve-emu/<serial>/stream.mjpeg).
    const serial = /\/serve-emu\/([^/]+)\//.exec(info.streamUrl)?.[1] ?? encodeURIComponent(deviceId);
    return emulatorLogs.page(serial, after, signal => fetch(`${hubUrl(info, '/vendor/serve-emu/api/logcat')}?device=${serial}`, { signal, headers: { Authorization: `Bearer ${info.token}`, Accept: 'text/event-stream' } }));
  }));

  /** Take over (the person drives; the agent's device calls wait) and Hand to agent. */
  commandRegistry.register('devices:driver', (panelId: PaneCommandValue, who: PaneCommandValue) => respond(async () => {
    const { panel } = panelOf(panelId);
    await drivers.set(panel.id, who === 'person' ? { by: 'person' } : undefined);
    return true;
  }));

  /** The frames per second the tab's stream delivers now, for its readout; null when it streams nothing through main. */
  commandRegistry.register('devices:frame-rate', (panelId: PaneCommandValue) => respond(() => {
    const { panel } = panelOf(panelId);
    return frameRates.rate(panel.id) ?? null;
  }));

  commandRegistry.register('devices:visible', (panelId: PaneCommandValue, clientId: PaneCommandValue, visible: PaneCommandValue) => respond(async () => {
    const { panel, state } = panelOf(panelId);
    // A driver saved before Pane restarted is stale: no call is running and no one has taken over.
    await drivers.driver(panel.id);
    if (state.machineId) await remoteDevices(services).visible(panel.sessionId, visible === true);
    else if (state.deviceId && service) service.lifecycle.setVisible(panel.sessionId, state.deviceId, String(clientId), visible === true);
    return true;
  }));

  commandRegistry.register('devices:take-over', (panelId: PaneCommandValue) => respond(async () => {
    const { panel, state } = panelOf(panelId);
    if (!state.deviceId) return false;
    const session = services.sessionManager.getSession(panel.sessionId);
    await devices().takeOver({ paneId: panel.sessionId, paneName: session?.name ?? panel.sessionId }, state.deviceId, state.platform);
    return true;
  }));

  /** Boot (off after idle), Restart and Shut down from the device tab. */
  commandRegistry.register('devices:power', (panelId: PaneCommandValue, action: PaneCommandValue) => respond(async () => {
    const { panel, state } = panelOf(panelId);
    const session = services.sessionManager.getSession(panel.sessionId);
    const caller = { paneId: panel.sessionId, paneName: session?.name ?? panel.sessionId };
    // iOS on a computer without Xcode always runs on a Mac, including Try again after the Mac was offline.
    if (state.machineId || (state.platform === 'ios' && !(await devices().probe()).ios.ready)) {
      // On a linked Mac: Shut down stops a recording while the Mac still holds the device, then the
      // Mac shuts the device down; Boot and Restart open it again.
      if (action === 'shutdown' && recordings.has(panel.id)) await finishRecording(services, panel, 'device').catch(() => undefined);
      if (action !== 'shutdown') await setPanelState(panel, { phase: 'booting' });
      const closedOnMac = await remoteDevices(services).close(caller.paneId, action === 'shutdown' ? { shutdownBy: 'person' } : {}).catch(() => undefined);
      if (action === 'shutdown') {
        // Off only when the Mac says it shut the device down; an older Mac does not say, so the tab trusts the request.
        const off = !closedOnMac?.shutDown || (state.deviceId !== undefined && closedOnMac.shutDown.includes(state.deviceId));
        await setPanelState(panel, { phase: off ? 'off' : 'closed', stoppedBy: 'person' });
        return true;
      }
      // The same open an agent's device_open does, so the tab names the device and Mac again.
      await openOnMac(services, caller, state.machineId ? state.deviceId : undefined, 'default');
      return true;
    }
    if (action === 'shutdown') {
      if (state.deviceId) await devices().shutdownDevice(state.deviceId);
      await setPanelState(panel, { phase: 'off', stoppedBy: 'person' });
      return true;
    }
    // Booting from the first moment, so a restart shows the booting skeleton through its shutdown too.
    await setPanelState(panel, { phase: 'booting' });
    try {
      if (state.deviceId && action === 'restart') await devices().shutdownDevice(state.deviceId);
      const opened = await devices().open(caller, state.deviceId ? { platform: state.platform, device: state.deviceId } : { platform: state.platform });
      await setPanelState(panel, { deviceId: opened.device.id, phase: 'live', heldBy: undefined, stoppedBy: undefined });
    } catch (cause) {
      if (cause instanceof DeviceBusyError) await setPanelState(panel, inUseState(services, cause));
      else await setPanelState(panel, { phase: 'error' });
      throw cause;
    }
    return true;
  }));

  ipcMain.handle('device-settings:get', () => respond(async () => {
    const capabilities = await devices().probe(true);
    const view: DeviceSettingsView = {
      settings: deviceSettings(services),
      capabilities: { ios: capabilities.ios.ready ? { ready: true } : capabilities.ios, android: capabilities.android.ready ? { ready: true } : capabilities.android, simslim: capabilities.simslim !== undefined, npm: capabilities.npm },
      helpersInstalled: devices().helpersInstalled(),
      macs: savedMacs(services),
    };
    return view;
  }));

  ipcMain.handle('device-settings:update', (_event, patch: PaneCommandValue) => respond(async () => {
    const update = decodeBoundary(patch ?? {}, boundary.object({ enabled: boundary.optional(boundary.boolean), iosMachineId: boundary.optional(boundary.nullable(boundary.string)), maxBooted: boundary.optional(boundary.number) }));
    const next: DeviceSettings = { ...deviceSettings(services) };
    if (update.enabled !== undefined) next.enabled = update.enabled;
    if (update.maxBooted !== undefined) next.maxBooted = Math.min(4, Math.max(1, Math.round(update.maxBooted)));
    if (update.iosMachineId === null) delete next.iosMachineId;
    else if (update.iosMachineId !== undefined) next.iosMachineId = update.iosMachineId;
    await services.configManager.updateConfig({ devices: next });
    return next;
  }));
}

/** Pane is quitting: the devices it booted shut down, here and on linked Macs, and the helpers stop. */
export async function disposeDevices(): Promise<void> {
  inputSockets.closeAll();
  emulatorLogs.stopAll();
  frameScaler.close();
  // A recording does not outlive Pane: its tab says so now, not 5 s into the next start.
  for (const panelId of [...recordings.keys()]) {
    const panel = panelManager.getPanel(panelId);
    if (panel) await endRecording(panel, { by: 'quit', problem: 'It did not save.', at: Date.now() }).catch(() => undefined);
    else recordings.delete(panelId);
  }
  // Linked Macs and this machine shut their devices down at the same time, each within its own bound.
  const [closedOnMacs] = await Promise.all([remote?.dispose() ?? Promise.resolve([]), service?.dispose()]);
  for (const paneId of closedOnMacs) {
    for (const panel of devicePanels(paneId)) if (panelState(panel)?.machineId) await setPanelState(panel, { phase: 'off', stoppedBy: 'quit' }).catch(() => undefined);
  }
}
