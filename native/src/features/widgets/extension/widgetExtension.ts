import { SESSION_LIST_SUMMARY } from '@shared/types/orchestrationSession';

import { unwrap } from '@/daemon/invoke';
import { refusedWhenReadOnly } from '@/daemon/readOnlyAnswers';
import type { SavedStateFiles } from '@/daemon/machineFiles';
import { machineSnapshotFrom, type MachineRead } from '@/features/allMachines/machineSnapshotRead';

import { parseHistory, refreshWidgets, widgetClock, type WidgetProfile } from '../widgetRefresh';

/**
 * The iPhone widget extension's refresh, as the part of it that is rules. The extension
 * (native/targets/widgets/Refresh.swift) has no React Native: it runs this file, bundled into
 * one script (scripts/build-widget-script.mjs), in JavaScriptCore. Swift does what needs the
 * system (the keychain, the network, the files); everything that decides what a widget shows
 * is the app's own code, called from here, so the app and the extension can't disagree.
 */

/** A saved computer as the app hands it to the extension. Its address and token stay in Swift. */
/**
 * The version of the contract between this script and Swift (Refresh.swift): the globals
 * entry.ts sets, and the shapes of `ExtensionInput` and `ExtensionOutput`. The app hands the
 * extension its current script over the air, and the extension runs it only when this number is
 * the one it was compiled for. Raise it with any change Swift would have to follow, which is
 * then a native change (`pnpm --filter @pane/native run build:widget-script --native`).
 */
export const WIDGET_SCRIPT_API = 1;

export interface ExtensionComputer extends WidgetProfile {
  /** The phone is paired Read only with it (the token says so). */
  readOnly: boolean;
}

/** A computer's reply to one read: the HTTP status and the body as text. */
export interface ExtensionAnswer {
  status: number;
  body: string;
}

export interface ExtensionInput {
  computers: readonly ExtensionComputer[];
  /** By computer id, then channel. A read with no reply (offline, timed out) is absent. */
  answers: Readonly<Record<string, Readonly<Record<string, ExtensionAnswer | undefined>> | undefined>>;
  /** Each computer's last answer, as the app or an earlier run saved it: file name to text. */
  files: Readonly<Record<string, string>>;
  /** When the phone last opened each Pane, by computer id, as the app saved it. */
  onPhone?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Epoch ms. */
  now: number;
}

export interface ExtensionOutput {
  /** The widgets' snapshot (widgetSnapshot.ts) as JSON. */
  snapshot: string;
  /** Files to write, and with null to delete. */
  files: Record<string, string | null>;
}

export interface ExtensionRead {
  channel: string;
  args: unknown[];
}

const HISTORY = 'mobile:status-history';

interface InvokeEnvelope {
  ok?: unknown;
  result?: unknown;
  error?: { message?: unknown } | null;
}

/** The reads one refresh sends a computer: the six behind its lists (which Sessions work among them, for Working), and its status history. */
export function widgetReads(readOnly: boolean): ExtensionRead[] {
  const reads: ExtensionRead[] = [
    { channel: 'sessions:get-all-with-projects', args: [] },
    { channel: 'runpane:workspace:state', args: [{}] },
    { channel: 'permission:getPending', args: [] },
    { channel: 'notify:remote-snapshot', args: [] },
    { channel: 'orchestration-sessions:list', args: [SESSION_LIST_SUMMARY] },
    { channel: 'orchestration-sessions:activity-list', args: [] },
    { channel: HISTORY, args: [] },
  ];
  return reads.filter(read => !(readOnly && refusedWhenReadOnly(read.channel)));
}

/**
 * What a computer's `/invoke` reply holds, read as the app's client reads it
 * (shared/remoteClient/remoteDaemonClient.ts `invokeRequest`): the result when the computer says
 * ok, otherwise an error carrying the computer's own message, which names a read it doesn't have.
 */
export function readAnswer<T>(answer: ExtensionAnswer | undefined, channel: string): T {
  if (!answer) throw new Error('The computer did not answer');
  let payload: InvokeEnvelope | null = null;
  try {
    const parsed: unknown = JSON.parse(answer.body);
    // SAFETY: only read through InvokeEnvelope's optional fields, each checked before use.
    if (typeof parsed === 'object' && parsed !== null) payload = parsed as InvokeEnvelope;
  } catch {
    // Not an invoke envelope (a proxy's error page, say).
  }
  if (answer.status === 401 || answer.status === 403) throw new Error('The computer refused this phone');
  if (answer.status >= 200 && answer.status < 300 && payload?.ok === true) return unwrap<T>(payload.result, channel);
  const message = payload?.ok === false && typeof payload.error?.message === 'string' ? payload.error.message : `Remote request failed with ${answer.status}`;
  throw new Error(message);
}

/**
 * One refresh from the replies Swift collected: the same `refreshWidgets` the app runs, with the
 * replies standing in for its network reads and a table standing in for its files.
 */
export async function refreshFromAnswers(input: ExtensionInput): Promise<ExtensionOutput> {
  const saved = new Map(Object.entries(input.files));
  const changed: Record<string, string | null> = {};
  const files: SavedStateFiles = {
    read: name => saved.get(name) ?? null,
    write: (name, text) => {
      saved.set(name, text);
      changed[name] = text;
    },
    remove: name => {
      if (saved.delete(name)) changed[name] = null;
    },
    list: () => [...saved.keys()],
  };
  let snapshot = '';
  await refreshWidgets<ExtensionComputer>({
    profiles: input.computers,
    read: async (computer, previous) => {
      const answers = input.answers[computer.id] ?? {};
      const read: MachineRead = async <T,>(channel: string) => readAnswer<T>(answers[channel], channel);
      const [lists, history] = await Promise.all([
        machineSnapshotFrom(read, computer.readOnly, previous),
        read<unknown>(HISTORY).then(parseHistory, () => null),
      ]);
      return { snapshot: lists, history };
    },
    files,
    onPhone: input.onPhone,
    now: () => input.now,
    clock: widgetClock,
    write: async json => {
      snapshot = json;
    },
  });
  return { snapshot, files: changed };
}
