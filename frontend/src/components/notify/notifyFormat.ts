import type { NotifyAnswer, NotifyItem, NotifyUi } from '../../../../shared/types/notify';
import { originLine } from '../../../../shared/approvalReceipts';
import { approvalListedAt, type ApprovalTimes } from '../../../../shared/approvalOrder';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { THIS_COMPUTER } from '../../utils/machineList';

export const NOTIFY_KIND_LABEL = {
  options: 'Needs a choice',
  approve: 'Needs approval',
  ask: 'Needs an answer',
  secret: 'Asking for a secret',
  info: 'Update',
} satisfies Record<NotifyUi, string>;

/** Blue asks for a choice, answer or secret, amber for approval, green for an update. */
export const NOTIFY_KIND_DOT = {
  options: 'bg-status-info',
  approve: 'bg-status-warning',
  ask: 'bg-status-info',
  secret: 'bg-status-info',
  info: 'bg-status-success',
} satisfies Record<NotifyUi, string>;

/** A machine as the picker names it. */
export interface MachineName {
  id: string;
  name: string;
}

/**
 * The machine an item shows (J26). Another machine goes by its saved name, or the name its item
 * carries. This computer goes by its picker name or none, never the hostname its items carry.
 */
export function machineLabel(item: NotifyItem, machines: readonly MachineName[] = []): string | undefined {
  if (item.machineId === LOCAL_MACHINE_ID) {
    const name = machines.find((machine) => machine.id === LOCAL_MACHINE_ID)?.name;
    return name && name !== THIS_COMPUTER ? name : undefined;
  }
  return machines.find((machine) => machine.id === item.machineId)?.name ?? item.machine;
}

/** The items with `machine` holding what they show, so every surface below reads it as it is. */
export function withMachineLabels(items: readonly NotifyItem[], machines: readonly MachineName[]): NotifyItem[] {
  return items.map((item) => {
    const machine = machineLabel(item, machines);
    if (machine === item.machine) return item;
    if (machine) return { ...item, machine };
    const unlabelled = { ...item };
    delete unlabelled.machine;
    return unlabelled;
  });
}

/** The origin line with the machine as it shows: no label stays no label. */
export function originOf(item: NotifyItem, machines: readonly MachineName[] = []): string {
  return originLine(item, machineLabel(item, machines) ?? '');
}
/** A secret card's destination line: "Saves as Pane secret stripe/STRIPE_KEY · replaces the saved value". */
export function secretSavesAs(item: NotifyItem): string {
  const target = item.secret;
  if (!target) return '';
  return `Saves as Pane secret ${target.project}/${target.name}${target.replaces ? ' · replaces the saved value' : ''}`;
}

export const SECRET_KEPT_OUT = 'Kept out of chat. Any agent on your machines can use it with runpane secrets exec.';

/** A lease end as people read it: "14:05" today, "Thu 14:05" within a week, else "Nov 28, 14:05". */
export function leaseEndLabel(at: number, now: number): string {
  const end = new Date(at);
  const time = end.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (end.toDateString() === new Date(now).toDateString()) return time;
  if (at - now < 6 * 86_400_000) return `${end.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
  return `${end.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

/** The asking machine's name when a lease card comes from another machine; undefined when it is this computer's. */
export function leaseRemoteMachine(item: NotifyItem): string | undefined {
  if (item.machineId === undefined || item.machineId === LOCAL_MACHINE_ID) return undefined;
  return item.machine ?? item.lease?.machine;
}

/** A lease card's summary line: "On: this computer, devbox · Ends Thu 14:05 · 1Password will ask once". */
export function leaseSummary(item: NotifyItem, now: number): string {
  const remote = leaseRemoteMachine(item);
  const lengthMs = item.lease?.lengthMs;
  return [
    `On: ${['this computer', remote].filter(Boolean).join(', ')}`,
    lengthMs ? `${item.lease?.renews ? 'Extends to' : 'Ends'} ${leaseEndLabel(now + lengthMs, now)}` : null,
    '1Password will ask once',
  ].filter(Boolean).join(' · ');
}

/** Who asked: "notify-remote · Claude", plus the machine while two machines' questions show. */
export function askedBy(item: NotifyItem): string {
  return [item.source.name, item.source.agent, machineLabel(item)].filter(Boolean).join(' · ');
}

/** On a question whose machine is out of reach; the card stays answerable for when it returns. */
export function unreachableText(item: NotifyItem): string {
  return `Not sent: can't reach ${item.machine ?? 'the host'}. Try again when it reconnects.`;
}

/** "now", "4m", "2h" or "3d" since the epoch-ms time. */
export function relativeAge(since: number, now: number): string {
  const minutes = Math.floor((now - since) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

const MAC_MODIFIERS = new Map<string, string>([
  ['control', '⌃'], ['ctrl', '⌃'], ['shift', '⇧'], ['alt', '⌥'],
  ['option', '⌥'], ['altgr', '⌥'], ['command', '⌘'], ['cmd', '⌘'],
  ['commandorcontrol', '⌘'], ['cmdorctrl', '⌘'], ['super', '⌘'], ['meta', '⌘'],
]);

const OTHER_MODIFIERS = new Map<string, string>([
  ['control', 'Ctrl'], ['ctrl', 'Ctrl'], ['commandorcontrol', 'Ctrl'], ['cmdorctrl', 'Ctrl'],
  ['shift', 'Shift'], ['alt', 'Alt'], ['option', 'Alt'], ['altgr', 'AltGr'],
  ['command', 'Super'], ['cmd', 'Super'], ['super', 'Super'], ['meta', 'Super'],
]);

/**
 * An Electron accelerator as people read it: `⌃⇧Space` on macOS,
 * `Ctrl+Shift+Space` on Windows and Linux.
 */
export function shortcutLabel(accelerator: string, mac: boolean): string {
  const parts = accelerator.split('+').filter(Boolean);
  const modifiers = mac ? MAC_MODIFIERS : OTHER_MODIFIERS;
  const labels = parts.map((part) => modifiers.get(part.toLowerCase()) ?? part);
  return mac ? labels.join('') : labels.join('+');
}

const NAMED_KEYS = new Map<string, string>([
  ['Space', 'Space'], ['Enter', 'Enter'], ['Tab', 'Tab'], ['Backspace', 'Backspace'],
  ['Delete', 'Delete'], ['ArrowUp', 'Up'], ['ArrowDown', 'Down'], ['ArrowLeft', 'Left'],
  ['ArrowRight', 'Right'], ['Home', 'Home'], ['End', 'End'], ['PageUp', 'PageUp'],
  ['PageDown', 'PageDown'], ['Insert', 'Insert'], ['Minus', '-'], ['Equal', '='],
  ['BracketLeft', '['], ['BracketRight', ']'], ['Backslash', '\\'], ['Semicolon', ';'],
  ['Quote', "'"], ['Comma', ','], ['Period', '.'], ['Slash', '/'],
  ['Backquote', '`'],
]);

export interface KeyChord {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/**
 * The Electron accelerator a key press spells, or null until the press has at
 * least one modifier and one ordinary key. A global shortcut needs both.
 */
export function acceleratorFromKeys(chord: KeyChord, mac: boolean): string | null {
  let key: string | undefined;
  if (/^Key[A-Z]$/.test(chord.code)) key = chord.code.slice(3);
  else if (/^Digit\d$/.test(chord.code)) key = chord.code.slice(5);
  else if (/^F\d{1,2}$/.test(chord.code)) key = chord.code;
  else key = NAMED_KEYS.get(chord.code);
  if (!key) return null;
  const modifiers = [
    chord.ctrlKey && 'Control',
    chord.altKey && 'Alt',
    chord.shiftKey && 'Shift',
    chord.metaKey && (mac ? 'Command' : 'Super'),
  ].filter((modifier): modifier is string => Boolean(modifier));
  if (modifiers.length === 0) return null;
  return [...modifiers, key].join('+');
}


/**
 * What a card sends (the reply contract, P1): a pick alone is the answer; anything typed is a reply
 * the asker's agent reads as an answer or a question. A permission prompt and a choice-only chat
 * question take only their options, so their note stays a note.
 */
export function cardAnswer(item: NotifyItem, pick: { choice: string } | { approved: boolean } | null, typed: string): NotifyAnswer | null {
  const text = typed.trim();
  const legacy = item.agentPrompt !== undefined || item.optionsOnly === true;
  if (!text || legacy) {
    if (!pick) return null;
    if ('approved' in pick) return text ? { approved: pick.approved, note: text } : { approved: pick.approved };
    return text ? { choice: pick.choice, note: text } : { choice: pick.choice };
  }
  const picked = !pick ? '' : 'approved' in pick ? (pick.approved ? 'Approve' : 'Deny') : pick.choice;
  return { picks: picked ? [picked] : [], text };
}

/** How an approval's age reads: its short label, and the full times for a hover. */
export interface ApprovalAge {
  /** "3d" for one never changed; "updated 5m" or "reopened 2h" once it was; when it ended once done. */
  text: string;
  /** "Asked Dec 6, 2026, 4:10 PM", plus "· Updated Dec 7, 2026, 6:40 PM" once it changed. */
  title: string;
}

const fullTime = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * An approval's age (T-196). A waiting one counts from its latest version, the same time the
 * lists sort by (`approvalListedAt`): a `notify --update` or the person reopening it. Changed ones
 * say so, and the hover keeps when it was first asked. A done one counts from when it ended.
 */
export function approvalAge(item: ApprovalTimes, now: number): ApprovalAge {
  const asked = `Asked ${fullTime(item.createdAt)}`;
  if (item.resolvedAt !== undefined) return { text: relativeAge(item.resolvedAt, now), title: `${asked} · Ended ${fullTime(item.resolvedAt)}` };
  const latest = approvalListedAt(item);
  if (latest <= item.createdAt) return { text: relativeAge(item.createdAt, now), title: asked };
  const verb = item.reopened?.at === latest ? 'reopened' : 'updated';
  const age = relativeAge(latest, now);
  return {
    text: `${verb} ${age === 'now' ? 'just now' : age}`,
    title: `${asked} · ${verb === 'reopened' ? 'Reopened' : 'Updated'} ${fullTime(latest)}`,
  };
}
