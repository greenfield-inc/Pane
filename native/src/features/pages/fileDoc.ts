import type { AutopilotDocument } from '@shared/types/autopilot';
import { documentFileSize, documentFileType } from '@shared/utils/documentFile';
import { mediaFileWords } from '@shared/utils/mediaFile';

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

/**
 * A page, text or picture over the computer's limit. It answers "missing" for one in these words, though the file is
 * still there (`readDocument`; the desktop's machineDoc.ts tells them apart the same way).
 */
export function isTooLargeToSend(doc: AutopilotDocument | undefined): boolean {
  return doc?.kind === 'missing' && /is larger than \d+ MiB; open it in Pane instead\.$/u.test(doc.message);
}

/** Why a file over the limit didn't come, and where it opens. */
export function tooBigMessage(size: number, computer: string): string {
  return `At ${documentFileSize(size)} it is more than a computer sends to the phone (8 MB). Open it in Pane on ${computer}.`;
}

/** What handing a file on is called here: iPhone's share sheet opens it in another app or saves it; Android saves a copy to a folder you choose. */
export function handOverTitle(os: string): string {
  return os === 'android' ? 'Save a copy' : 'Share';
}

/** A file as it is handed on, or the one line that says why it can't be. */
export type DocCopy = { data: string; encoding: 'base64' | 'utf8'; mime: string } | { problem: string };

export function docCopy(doc: AutopilotDocument, computer: string): DocCopy {
  const { mime } = documentFileType(doc.path);
  switch (doc.kind) {
    case 'html':
      return doc.html === undefined ? { problem: `${computer}’s Pane is too old to send this page to the phone. Update it, or open the page in Pane there.` } : { data: doc.html, encoding: 'utf8', mime: 'text/html' };
    case 'text':
      return { data: doc.text, encoding: 'utf8', mime: 'text/plain' };
    case 'image': {
      const [, type, base64, data] = /^data:([^;,]+)[^,]*?(;base64)?,([\s\S]*)$/u.exec(doc.dataUrl) ?? [];
      if (!type) return { problem: 'This picture can’t be read.' };
      return base64 ? { data, encoding: 'base64', mime: type } : { data: decodeURIComponent(data), encoding: 'utf8', mime: type };
    }
    case 'media':
      return { problem: `It is ${mediaFileWords(doc.mediaKind)}. Play it in Pane on ${computer}.` };
    case 'missing':
      return { problem: doc.message };
    default:
      return doc.data === undefined ? { problem: tooBigMessage(doc.size, computer) } : { data: doc.data, encoding: 'base64', mime };
  }
}

/** A name safe to save under: no folders, no control characters, never empty. */
export function copyFileName(name: string): string {
  const base = (name.split(/[\\/]/u).pop() ?? '').replace(/[\u0000-\u001f\u007f<>:"|?*]/gu, '').replace(/^\.+/u, '').trim();
  return base.slice(-120) || 'file';
}
