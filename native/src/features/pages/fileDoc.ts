import type { AutopilotDocument } from '@shared/types/autopilot';
import { documentFileSize, documentFileType } from '@shared/utils/documentFile';

/** What a file card says under the name: "PDF document · 120 KB". */
export function fileCardLine(path: string, size: number): string {
  return `${documentFileType(path).words} · ${documentFileSize(size)}`;
}

/**
 * A computer from before PDFs had a viewer sends one as text, its bytes as garbage. The phone
 * shows where to update instead.
 */
export function isPdfSentAsText(doc: AutopilotDocument): boolean {
  return doc.kind === 'text' && doc.text.startsWith('%PDF-');
}

/** Why a file over the limit didn't come, and where it opens. */
export function tooBigMessage(size: number, computer: string): string {
  return `At ${documentFileSize(size)} it is more than a computer sends to the phone (8 MB). Open it in Pane on ${computer}.`;
}

/** What handing a file on is called here: iPhone's share sheet opens it in another app or saves it; Android saves a copy to a folder you choose. */
export function handOverTitle(os: string): string {
  return os === 'android' ? 'Save a copy' : 'Share';
}

/** A name safe to save under: no folders, no control characters, never empty. */
export function copyFileName(name: string): string {
  const base = (name.split(/[\\/]/u).pop() ?? '').replace(/[\u0000-\u001f\u007f<>:"|?*]/gu, '').replace(/^\.+/u, '').trim();
  return base.slice(-120) || 'file';
}
