import type { Attachment as ComposerAttachment, CreateAttachment, ThreadComposerRuntime } from '@assistant-ui/react';
import type { ChatTabClient } from '../../../../shared/types/chatTab';
import { chatTabViewer, type ChatTabViewer } from '../../../../shared/chatTabViewer';
import { openKeptDrafts, textSince, type SentMessage } from './keptDrafts';
import { draftPicks } from './useComposerMenu';

/**
 * The attachments of each chat's unsent draft, kept with its viewer as the draft text is: the
 * composer is rebuilt when the tab or its Pane is shown again, and they go back into it then.
 */
export const draftAttachments = new WeakMap<ChatTabViewer, readonly ComposerAttachment[]>();
/**
 * The message on its way to the host, as it left the box. The composer gives up its attachments as
 * it sends; they go back into the box if the host refuses. Whatever else is in the box came later.
 */
export const sentMessages = new WeakMap<ChatTabViewer, SentMessage>();

/** Unsent messages kept on this computer through a restart, by the desktop and the web app; undefined where nothing can be kept. */
export const keptDrafts = openKeptDrafts({
  attachments: viewer => draftAttachments.get(viewer) ?? [],
  sent: viewer => sentMessages.get(viewer),
  setAttachments: (viewer, attachments) => { sentMessages.delete(viewer); draftAttachments.set(viewer, attachments); },
  marks: draftPicks.read,
  setMarks: draftPicks.write,
});

/** The composer each shown chat has now, so another tab (the device tab's Screenshot to chat) can add to its draft. */
export const shownComposers = new Map<ChatTabViewer, ThreadComposerRuntime>();

/**
 * Adds `file` to a chat's unsent draft, never sending it: straight into its composer when the chat
 * is shown, else into its saved draft, which goes back into the composer when the chat shows.
 */
export async function addDraftAttachment(client: ChatTabClient, panelId: string, file: File): Promise<void> {
  const viewer = chatTabViewer(client, panelId);
  const composer = shownComposers.get(viewer);
  if (composer) return composer.addAttachment(file);
  const pending: ComposerAttachment = { id: crypto.randomUUID(), type: file.type.startsWith('image/') ? 'image' : 'file', name: file.name, contentType: file.type, file, status: { type: 'requires-action', reason: 'composer-send' } };
  draftAttachments.set(viewer, [...(draftAttachments.get(viewer) ?? []), pending]);
  keptDrafts?.changed(viewer);
}

/**
 * The host refused a chat's message: the attachments it left the box with go back, beside its text.
 * Into the composer the chat has now: it may have been left, and shown again, since the send.
 */
export async function returnSentAttachments(viewer: ChatTabViewer): Promise<void> {
  const returned = sentMessages.get(viewer)?.attachments ?? [];
  sentMessages.delete(viewer);
  const composer = shownComposers.get(viewer);
  if (!composer) {
    draftAttachments.set(viewer, [...returned, ...draftAttachments.get(viewer) ?? []]);
    keptDrafts?.changed(viewer);
    return;
  }
  for (const attachment of returned) {
    await attachAgain(composer, attachment.type === 'image' && attachment.file ? attachment.file : { ...attachment, content: attachment.content ?? [] });
  }
}

/** The host took a chat's message: it leaves the box, and anything added since stays. Returns the text that stays. */
export function clearSentMessage(viewer: ChatTabViewer): string {
  const { draft } = viewer.snapshot();
  const rest = textSince(sentMessages.get(viewer)?.text ?? draft, draft);
  sentMessages.delete(viewer);
  viewer.setDraft(rest);
  return rest;
}

/** Adds an attachment back, without waiting for a file to copy again: on once its chip shows. */
export async function attachAgain(composer: ThreadComposerRuntime, attachment: File | CreateAttachment): Promise<void> {
  const count = composer.getState().attachments.length;
  let stopWatching = () => {};
  const shown = new Promise<void>(resolve => {
    stopWatching = composer.subscribe(() => { if (composer.getState().attachments.length > count) resolve(); });
  });
  await Promise.race([composer.addAttachment(attachment).catch(() => undefined), shown]);
  stopWatching();
}
