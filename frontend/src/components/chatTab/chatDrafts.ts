import type { Attachment as ComposerAttachment, ThreadComposerRuntime } from '@assistant-ui/react';
import type { ChatTabClient } from '../../../../shared/types/chatTab';
import { chatTabViewer, type ChatTabViewer } from '../../../../shared/chatTabViewer';
import { restorePicks, type PickedReferences } from './useComposerMenu';

/**
 * The attachments of each chat's unsent draft, kept with its viewer as the draft text is: the
 * composer is rebuilt when the tab or its Pane is shown again, and they go back into it then.
 */
export const draftAttachments = new WeakMap<ChatTabViewer, readonly ComposerAttachment[]>();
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
}

/**
 * Adds `attachments` to `composer` in their order: one already copied to the chat's machine comes
 * back as it was; an image (or a file still copying) is added again from the file itself. Each goes
 * on once the one before shows, without waiting for a file to copy again; one the chat now refuses
 * says why through the composer's own add error.
 */
export async function addAttachmentsInOrder(composer: ThreadComposerRuntime, attachments: readonly ComposerAttachment[]): Promise<void> {
  for (const { id, type, name, contentType, content, file } of attachments) {
    const restored = content ? { id, type, name, contentType, content } : file;
    if (!restored) continue;
    const count = composer.getState().attachments.length;
    let stopWatching = () => {};
    const shown = new Promise<void>(resolve => {
      stopWatching = composer.subscribe(() => { if (composer.getState().attachments.length > count) resolve(); });
    });
    await Promise.race([composer.addAttachment(restored).catch(() => undefined), shown]);
    stopWatching();
  }
}

/** What a send took from the box besides its text, kept until the host answers, by operation ID (T-209). */
export interface UnsentParts { attachments: readonly ComposerAttachment[]; picks: PickedReferences }
export const unsentParts = new Map<string, UnsentParts>();

/**
 * A message the host refused back in its chat's draft (T-209): its text ahead of anything typed since,
 * its picked references with it, and its attachments ahead of any added since. It goes to the composer
 * the chat shows now, whichever mount sent it, or into the saved draft when the chat isn't shown.
 */
export async function restoreDraft(viewer: ChatTabViewer, refused: { text: string; parts?: UnsentParts }): Promise<void> {
  const typed = viewer.snapshot().draft;
  const text = !typed.trim() ? refused.text : !refused.text.trim() ? typed : `${refused.text}\n${typed}`;
  if (refused.parts) restorePicks(viewer, refused.parts.picks, text);
  viewer.setDraft(text);
  const attachments = refused.parts?.attachments ?? [];
  const composer = shownComposers.get(viewer);
  if (!composer) {
    if (attachments.length) draftAttachments.set(viewer, [...attachments, ...(draftAttachments.get(viewer) ?? [])]);
    return;
  }
  composer.setText(text);
  if (!attachments.length) return;
  const since = composer.getState().attachments;
  await composer.clearAttachments();
  await addAttachmentsInOrder(composer, [...attachments, ...since]);
}
