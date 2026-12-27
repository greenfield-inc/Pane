import type { NotifyItem } from '../../../../shared/types/notify';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { mediaFileWords } from '../../../../shared/utils/mediaFile';
import { downloadBytes, isPdfSentAsText, outdatedPdfLine } from '../documents/documentFiles';
import { notifyApi, notifyReadsFilesHere, type NotifyMachineRead } from '../../stores/notifyStore';
import { hostItemId } from './summaryPage';

/** A document linked from an item, read from the machine that holds it. */
export type MachineDoc =
  | { kind: 'text'; text: string }
  | { kind: 'html'; html: string }
  /** An image file (a to-do's screenshot, say), as a `data:image/…` URL. */
  | { kind: 'image'; dataUrl: string }
  /** An audio or video file: it plays only on the machine that holds it, which streams it rather than sending it. */
  | { kind: 'media'; mediaKind: 'audio' | 'video' }
  /** A PDF: `data` is the whole file in base64, absent when it is over what a machine sends (8 MiB). */
  | { kind: 'pdf'; size: number; data?: string }
  /** Any other file that isn't text (an archive, a Word document): a card, and its bytes only when asked for ({@link readMachineFileBytes}). */
  | { kind: 'file'; size: number }
  /** A PDF from a machine whose Pane is too old to send one: it read the file as text, which is never shown. */
  | { kind: 'outdated-pdf' }
  | { kind: 'missing' }
  /** Over the holding machine's limit for sending a file (2 MiB of text, 16 MiB for a page): it's there, just not sent. */
  | { kind: 'too-large' }
  | { kind: 'unreachable' };

/** A read that has not answered by then has failed: no spinner stays up. */
const READ_TIMEOUT_MS = 10_000;

/**
 * The read every machine already serves the phone: a file its waiting items link, as an
 * `LinkedDocument`. Asked with `inline`, an html page comes as its text, since its file URL
 * means nothing here.
 */
const READ_DOC_CHANNEL = 'autopilot:read-doc';

/** The item's file links. */
export function machineFileLinks(item: NotifyItem): Array<{ path: string; label: string }> {
  return (item.links ?? []).flatMap((link) => ('path' in link ? [{ path: link.path, label: link.label }] : []));
}

const textSchema = boundary.object({ kind: boundary.literal('text'), text: boundary.string });
const htmlSchema = boundary.object({ kind: boundary.literal('html'), html: boundary.string });
const imageSchema = boundary.object({ kind: boundary.literal('image'), dataUrl: boundary.string });
const mediaSchema = boundary.object({ kind: boundary.literal('media'), mediaKind: boundary.enumeration('audio', 'video') });
const pdfSchema = boundary.object({ kind: boundary.literal('pdf'), size: boundary.number, data: boundary.optional(boundary.string) });
const fileSchema = boundary.object({ kind: boundary.literal('file'), size: boundary.number, data: boundary.optional(boundary.string) });
const missingSchema = boundary.object({ kind: boundary.literal('missing'), message: boundary.optional(boundary.string) });

function decodeDoc(answer: Awaited<ReturnType<NotifyMachineRead>>['data']): MachineDoc {
  const text = decodeOptionalBoundary(answer, textSchema);
  if (text) return isPdfSentAsText(text.text) ? { kind: 'outdated-pdf' } : { kind: 'text', text: text.text };
  const page = decodeOptionalBoundary(answer, htmlSchema);
  if (page) return { kind: 'html', html: page.html };
  const image = decodeOptionalBoundary(answer, imageSchema);
  // Only an image's own data URL: it is shown through <img>, never navigated to.
  if (image) return /^data:image\/[a-z0-9.+-]+;base64,/iu.test(image.dataUrl) ? { kind: 'image', dataUrl: image.dataUrl } : { kind: 'unreachable' };
  const media = decodeOptionalBoundary(answer, mediaSchema);
  if (media) return { kind: 'media', mediaKind: media.mediaKind };
  const pdf = decodeOptionalBoundary(answer, pdfSchema);
  if (pdf) return pdf.data === undefined ? { kind: 'pdf', size: pdf.size } : { kind: 'pdf', size: pdf.size, data: pdf.data };
  const file = decodeOptionalBoundary(answer, fileSchema);
  if (file) return { kind: 'file', size: file.size };
  const missing = decodeOptionalBoundary(answer, missingSchema);
  if (!missing) return { kind: 'unreachable' };
  // `readDocument` refuses a file over its limit (2 MiB for text, more for a page) with this wording; the file itself is still there.
  return /is larger than \d+ MiB; open it in Pane instead\.$/u.test(missing.message ?? '') ? { kind: 'too-large' } : { kind: 'missing' };
}

/**
 * Reads a linked file from the item's machine (a to-do's attachment passes its to-do's). An
 * approval passes its id: the holding machine then serves only that approval's links, with the
 * files its scope allows beside the page. Never rejects: a failed read is a state.
 */
export async function readMachineDoc(item: Pick<NotifyItem, 'machineId'> & Partial<Pick<NotifyItem, 'id'>>, path: string): Promise<MachineDoc> {
  // The desktop reads through its machine connections; the web app straight from its host.
  const read = notifyApi()?.read;
  if (!read) return { kind: 'unreachable' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ kind: 'unreachable' }>((resolve) => {
    timer = setTimeout(() => resolve({ kind: 'unreachable' }), READ_TIMEOUT_MS);
  });
  try {
    // The holding machine knows the approval by its own id, without this screen's machine prefix.
    const options = item.id ? { inline: true, approval: hostItemId({ id: item.id, machineId: item.machineId }) } : { inline: true };
    const reading = read(item.machineId ?? 'local', READ_DOC_CHANNEL, [path, options]).then((result) => decodeDoc(result.data));
    return await Promise.race([reading, timeout]);
  } catch {
    return { kind: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A linked file's bytes in base64, for Download and Share: read only when the person asks. Resolves to
 * `undefined` when the machine sent none (the file is over its 8 MiB limit); rejects when it couldn't be read.
 */
export async function readMachineFileBytes(item: Pick<NotifyItem, 'machineId'>, path: string): Promise<string | undefined> {
  const read = notifyApi()?.read;
  if (!read) throw new Error('This screen has no connection to read the file through.');
  const result = await read(item.machineId ?? 'local', READ_DOC_CHANNEL, [path, { inline: true, bytes: true }]);
  const file = decodeOptionalBoundary(result.data, fileSchema) ?? decodeOptionalBoundary(result.data, pdfSchema);
  if (!file) throw new Error('The machine did not send the file.');
  return file.data;
}

/** Ask the approval's own machine for the original file, even when the preview is HTML. */
export async function downloadApprovalFile(item: NotifyItem, path: string): Promise<string | undefined> {
  const result = await notifyApi()?.read?.(item.machineId ?? 'local', READ_DOC_CHANNEL, [path, { download: true, approval: hostItemId(item) }]);
  return downloadBytes(decodeBoundary(result?.data, boundary.json));
}

/** The one line a document that didn't load shows. */
export function machineDocFailure(doc: MachineDoc, label: string, machine: string): string | undefined {
  if (doc.kind === 'missing') return `${label} isn't on ${machine} anymore`;
  if (doc.kind === 'too-large') return `${label} is too big to show from another machine: open it on ${machine}`;
  if (doc.kind === 'unreachable') return `Couldn't reach ${machine}`;
  if (doc.kind === 'media') return `${label} is ${mediaFileWords(doc.mediaKind)}: play it on ${machine}`;
  if (doc.kind === 'outdated-pdf') return outdatedPdfLine(label, machine);
  return undefined;
}

/**
 * Where a linked file is read from: this computer's document viewer when the approval and the app
 * are both here, otherwise the machine that holds the approval, over the Pane-to-Pane connection.
 * That machine serves only files its own approvals link, read-only and under the same size limit.
 */
export function linkedFileReadsHere(item: Pick<NotifyItem, 'machineId'>, activeMachineId: string): boolean {
  if (!notifyReadsFilesHere()) return false;
  return (item.machineId ?? LOCAL_MACHINE_ID) === LOCAL_MACHINE_ID && activeMachineId === LOCAL_MACHINE_ID;
}
