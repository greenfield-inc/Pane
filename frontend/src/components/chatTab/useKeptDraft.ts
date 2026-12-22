import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { AssistantRuntime } from '@assistant-ui/react';
import type { ChatTabViewer } from '../../../../shared/chatTabViewer';
import { useConfigStore, shownHostId } from '../../stores/configStore';
import { useWindowLink } from '../../stores/windowLink';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import { attachAgain, keptDrafts } from './chatDrafts';
import { NOTHING_KEPT, type DraftPlace, type KeptDraftState } from './keptDrafts';

/** The machine whose chats this window shows; undefined while a switch has not read the new one's config. */
let machine: string | undefined;
const followMachine = () => {
  const { config } = useConfigStore.getState();
  machine = config ? shownHostId(config) : undefined;
  useConfigStore.subscribe((state, previous) => { if (state.config && state.config !== previous.config) machine = shownHostId(state.config); });
  useWindowLink.subscribe((state, previous) => { if (state.hostResets !== previous.hostResets) machine = undefined; });
};
followMachine();

/** Chats closed for good on the machine shown take their saved message with them. */
export function chatTabDeleted(panelId: string): void { if (machine) keptDrafts?.tabDeleted(machine, panelId); }
export function chatTabCreated(panelId: string, paneId: string): void { if (machine) keptDrafts?.tabCreated(machine, panelId, paneId); }
export function paneDeletedForGood(paneId: string): void { if (machine) keptDrafts?.paneDeleted(machine, paneId); }

const shownMachine = () => machine;
const subscribeMachine = (changed: () => void) => {
  const config = useConfigStore.subscribe(changed);
  const link = useWindowLink.subscribe(changed);
  return () => { config(); link(); };
};

/** The machine shown as a chat mounts. It keeps it: a switch renames the window's machine while the chats it leaves still show. */
function useDraftMachine(): string | undefined {
  const shown = useSyncExternalStore(subscribeMachine, shownMachine, shownMachine);
  const [kept, setKept] = useState(shown);
  if (kept === undefined && shown !== undefined) setKept(shown);
  return kept;
}

const placeOf = (on: string, panelId: string, paneId: string): DraftPlace => ({
  machine: on, panelId, paneId,
  receipt: operationId => window.electronAPI.chatTab.receipt(panelId, operationId),
  // A host from before this check refuses the call, which leaves the file as it was.
  fileExists: async path =>
    decodeBoundary(await window.electronAPI.invoke('terminal:upload-exists', path), boundary.nullable(boundary.boolean)) ?? undefined,
});

/** Where a desktop chat's unsent message is kept, once the machine it runs on is known. */
export function useDraftPlace(panelId: string | null | undefined, paneId: string): DraftPlace | undefined {
  const on = useDraftMachine();
  return useMemo(() => (on === undefined || !panelId ? undefined : placeOf(on, panelId, paneId)), [on, panelId, paneId]);
}

/** Keeps a message left in a chat that has not been shown yet: Pane may quit before it is. */
export function keepUnshownDraft(viewer: ChatTabViewer, panelId: string, paneId: string): void {
  if (machine) keptDrafts?.show(viewer, placeOf(machine, panelId, paneId));
}

const NEVER = () => () => undefined;

/**
 * The saved draft of the chat at `place`, going into the viewer's empty draft as the chat shows.
 * Without a place nothing is kept: a read-only view, the web client. Called before the panel's own
 * effects, so the box starts with a draft that could be read at once.
 */
export function useKeptDraft(viewer: ChatTabViewer, place: DraftPlace | undefined): KeptDraftState {
  const drafts = place ? keptDrafts : undefined;
  const read = useCallback(() => drafts?.state(viewer) ?? NOTHING_KEPT, [drafts, viewer]);
  const state = useSyncExternalStore(drafts?.subscribe ?? NEVER, read, read);
  useLayoutEffect(() => { if (place) drafts?.show(viewer, place); }, [drafts, viewer, place]);
  return state;
}

/** Puts what `useKeptDraft` read into the box: the text at once, the files as soon as the chat can attach. Nothing is sent. */
export function useDraftFill(kept: KeptDraftState, { viewer, runtime, canAttach, onUnsure }: {
  viewer: ChatTabViewer; runtime: AssistantRuntime; canAttach: boolean;
  onUnsure: (text: string) => void;
}): void {
  const { filled, unsure } = kept;
  useLayoutEffect(() => {
    if (!filled) return;
    runtime.thread.composer.setText(viewer.snapshot().draft);
    if (unsure !== undefined) { onUnsure(unsure); keptDrafts?.unsureSaid(viewer); }
  // oxlint-disable-next-line react/exhaustive-deps -- once for each fill
  }, [filled]);
  useEffect(() => {
    const drafts = keptDrafts;
    if (!drafts || !canAttach || !filled) return undefined;
    let left = false;
    void (async () => {
      for (let saved = drafts.nextFile(viewer); saved; saved = drafts.nextFile(viewer)) {
        const attachment = await drafts.openFile(viewer, saved);
        if (!drafts.isDue(viewer, saved)) continue;
        if (left) { drafts.fileWaits(viewer, saved); return; }
        if (!attachment) { drafts.fileIsMissing(viewer, saved); continue; }
        await attachAgain(runtime.thread.composer, attachment);
        drafts.fileIsBack(viewer, saved);
      }
    })();
    return () => { left = true; };
  // A new fill brings new files; the callbacks only report.
  }, [viewer, runtime, canAttach, filled]);
}
