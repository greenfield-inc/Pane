import type { BrowserInput, BrowserTabView } from '@shared/types/browserStream';
import type { DeviceDriver } from '@shared/types/devices';
import type { BrowserPanelState } from '@shared/types/panels';

/**
 * The phone's side of a browser tab streamed from its host (docs/BROWSER_AGENTS.md): who it is,
 * the lines it shows, when a touch only takes control, and how the keyboard's edits become input.
 */

/** This app launch, as one of the screens watching browser tabs. */
export const VIEWER_ID = `pane-phone-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** Why the stream shows no live frames: the host can't be reached, has no stream, or the tab sleeps or went. */
export type StreamStop = 'unreachable' | 'older' | 'asleep' | 'gone';

/** Whether a failed call means the host has no such channel: an older Pane, which streams nothing. */
export function isOlderHost(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  return code === 'ERR_UNKNOWN_CHANNEL' || code === 'ERR_HOST_OUTDATED' || /ERR_UNKNOWN_CHANNEL|ERR_HOST_OUTDATED|No Pane daemon command registered|runs an older Pane/i.test(error.message);
}

/** The one line a stopped stream shows over its last frame. */
export function stopLine(stop: StreamStop, host: string): string {
  switch (stop) {
    case 'unreachable': return `${host} can't be reached (asleep or offline). The page resumes when it's back.`;
    case 'asleep': return 'This tab is asleep. Tap to wake it.';
    case 'gone': return `This tab closed on ${host}.`;
    case 'older': return `${host} is on an older Pane. Showing your own copy.`;
  }
}

/** What the bar's agent icon says about the page. */
export interface AgentStatus {
  title: string;
  detail: string;
  /** An agent is on the page, or waits for the person to hand it back, and the screen shows no live view of it. */
  dot: boolean;
}

/** The agent's part in a page the phone shows its own copy of; null where no agent has had one. */
export function copyStatus(state: Pick<BrowserPanelState, 'driver' | 'agentUse'> | undefined, host: string): AgentStatus | null {
  const driver = state?.driver;
  if (driver?.by === 'person') return { title: `You’re driving on ${host}`, detail: driver.agentWaiting ? `${driver.agentWaiting} is waiting. Your copy loads on this phone.` : 'Your copy loads on this phone.', dot: driver.agentWaiting !== undefined };
  if (driver) return { title: `${driver.agent} is using this page`, detail: 'Your copy loads on this phone.', dot: true };
  return state?.agentUse ? { title: 'An agent used this page', detail: 'Your copy loads on this phone.', dot: false } : null;
}

/** The same for a page streamed live from `host`. */
export function liveStatus(driver: DeviceDriver | undefined, host: string): AgentStatus {
  if (driver?.by === 'person') return { title: `You’re driving on ${host}`, detail: driver.agentWaiting ? `${driver.agentWaiting} is waiting.` : 'Taps and typing go to its screen.', dot: false };
  return { title: `Watching ${host} live`, detail: driver ? 'You’re seeing its screen. Take over to tap and type in it.' : 'You’re seeing its screen. Taps and typing go to it.', dot: false };
}

/** The button that changes who drives. */
export function driverAction(driver: DeviceDriver, agentName: string | undefined): { title: string; to: 'person' | 'agent' } {
  return driver.by === 'agent' ? { title: 'Take over', to: 'person' } : { title: `Hand to ${driver.agentWaiting ?? agentName ?? 'agent'}`, to: 'agent' };
}

/**
 * What the hidden keyboard field holds when empty: one zero-width space, so Backspace on an empty
 * field still changes the text and is heard.
 */
export const KEYBOARD_EMPTY = '​';

/**
 * The page input for one edit of the keyboard field, from its text `before` to `after`: removed
 * characters as Backspaces and added ones as text, so autocorrect and dictation replacements land
 * too. `next` is what the field holds afterwards. A `secure` (password) field keeps nothing
 * between edits: iOS empties a secure field when typing resumes, which must not read as deletions.
 */
export function keyboardEdit(before: string, after: string, secure = false): { input: BrowserInput[]; next: string } {
  const was = [...before.replaceAll(KEYBOARD_EMPTY, '')];
  const now = [...after.replaceAll(KEYBOARD_EMPTY, '')];
  const next = secure ? KEYBOARD_EMPTY : KEYBOARD_EMPTY + now.join('');
  // The marker itself went: Backspace in an empty field.
  if (was.length === 0 && now.length === 0) {
    return { input: after.includes(KEYBOARD_EMPTY) ? [] : [{ kind: 'key', key: 'Backspace', modifiers: 0 }], next };
  }
  let same = 0;
  while (same < was.length && same < now.length && was[same] === now[same]) same += 1;
  const input: BrowserInput[] = [];
  for (let index = same; index < was.length; index += 1) input.push({ kind: 'key', key: 'Backspace', modifiers: 0 });
  const added = now.slice(same).join('');
  if (added) input.push({ kind: 'text', text: added });
  return { input, next };
}
