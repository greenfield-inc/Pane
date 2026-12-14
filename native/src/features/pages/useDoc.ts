import { useQueryClient } from '@tanstack/react-query';

import type { AutopilotDocument } from '@shared/types/autopilot';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { invokeChannel, useDaemon } from '@/daemon';
import { readChannel } from '@/daemon/invoke';
import { useMachineQuery, withMachineClient } from '@/daemon/machines';

/** A file on a computer, as `autopilot:read-doc` is asked for it. */
export interface DocSource {
  path: string;
  /** An approval there that links it: its page then loads the images that approval's Pane holds. */
  approval?: string;
  /** The saved computer that has it, when it isn't the one the phone is on. */
  machine?: RemotePaneConnectionProfile;
}

const READ_DOC = 'autopilot:read-doc';
/** A file can be 8 MB, and another computer answers over a connection made for this one read. */
const FAR_DOC_TIMEOUT_MS = 60_000;
/** A document off the screen leaves the phone's memory sooner than a list does: a swipe through many is many megabytes. */
const DOC_KEPT_MS = 60_000;

function docArgs({ path, approval }: DocSource, bytes = false): unknown[] {
  return [path, { inline: true, ...(bytes ? { bytes: true } : {}), ...(approval ? { approval } : {}) }];
}

/** The computer a document is on. */
export function useDocMachine(source: DocSource): RemotePaneConnectionProfile {
  const { profile } = useDaemon();
  return source.machine ?? profile;
}

/** A document, read for showing: pages, text and pictures whole, another file only named. */
export function useDoc(source: DocSource, enabled = true) {
  return useMachineQuery<AutopilotDocument>(useDocMachine(source), READ_DOC, docArgs(source), { enabled, gcTime: DOC_KEPT_MS, retry: false, timeoutMs: FAR_DOC_TIMEOUT_MS });
}

/** Reads a document for handing on. What the phone already shows is used as it is; another file is read with its bytes. */
export function useReadDocBytes(): (source: DocSource) => Promise<AutopilotDocument> {
  const queryClient = useQueryClient();
  const { client, profile } = useDaemon();
  return async source => {
    const machine = source.machine ?? profile;
    const shown = queryClient.getQueryData<AutopilotDocument>([machine.id, READ_DOC, ...docArgs(source)]);
    if (shown && shown.kind !== 'file' && shown.kind !== 'missing') return shown;
    const args = docArgs(source, true);
    if (machine.id === profile.id) return invokeChannel<AutopilotDocument>(client, READ_DOC, args);
    return withMachineClient(machine, other => readChannel<AutopilotDocument>(other, READ_DOC, args, FAR_DOC_TIMEOUT_MS));
  };
}
