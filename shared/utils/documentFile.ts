/**
 * A linked file that is neither a page, text, an image nor something to play: a PDF gets a viewer,
 * and any other file that isn't text gets a card (its name, type and size, and a way to take it
 * elsewhere). Neither is ever shown as text.
 */

import { formatBytes } from './formatBytes';

/** The most a computer sends of a PDF or another file to a screen that can't read its disk (the phone, another machine): 8 MiB, as for an image. */
export const DOCUMENT_BYTES_LIMIT = 8 * 1024 * 1024;

/** [what a card calls the type, its MIME type], by extension. */
const TYPES = new Map<string, [words: string, mime: string]>([
  ['pdf', ['PDF document', 'application/pdf']],
  ['zip', ['Zip archive', 'application/zip']],
  ['gz', ['Gzip archive', 'application/gzip']],
  ['tgz', ['Gzip archive', 'application/gzip']],
  ['tar', ['Tar archive', 'application/x-tar']],
  ['7z', ['7-Zip archive', 'application/x-7z-compressed']],
  ['doc', ['Word document', 'application/msword']],
  ['docx', ['Word document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']],
  ['xls', ['Excel spreadsheet', 'application/vnd.ms-excel']],
  ['xlsx', ['Excel spreadsheet', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']],
  ['ppt', ['PowerPoint presentation', 'application/vnd.ms-powerpoint']],
  ['pptx', ['PowerPoint presentation', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']],
  ['pages', ['Pages document', 'application/vnd.apple.pages']],
  ['numbers', ['Numbers spreadsheet', 'application/vnd.apple.numbers']],
  ['key', ['Keynote presentation', 'application/vnd.apple.keynote']],
  ['epub', ['EPUB book', 'application/epub+zip']],
  ['sqlite', ['SQLite database', 'application/vnd.sqlite3']],
  ['db', ['Database', 'application/octet-stream']],
  ['dmg', ['Disk image', 'application/x-apple-diskimage']],
  ['apk', ['Android app', 'application/vnd.android.package-archive']],
  ['psd', ['Photoshop image', 'image/vnd.adobe.photoshop']],
  ['heic', ['HEIC image', 'image/heic']],
  ['tiff', ['TIFF image', 'image/tiff']],
  ['tif', ['TIFF image', 'image/tiff']],
]);

/** Extensions of common types that get no card, being text, an image or something to play. */
const OTHER_EXTENSIONS = new Map([
  ['text/plain', 'txt'], ['text/markdown', 'md'], ['text/csv', 'csv'], ['text/html', 'html'], ['application/json', 'json'], ['text/xml', 'xml'], ['application/xml', 'xml'],
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp'], ['image/svg+xml', 'svg'],
  ['video/mp4', 'mp4'], ['video/quicktime', 'mov'], ['audio/mpeg', 'mp3'], ['audio/mp4', 'm4a'],
]);

/** The extension for a MIME type, or undefined when it names no one kind of file. */
export function extensionForType(mime: string): string | undefined {
  if (mime === 'application/octet-stream') return undefined;
  return OTHER_EXTENSIONS.get(mime) ?? [...TYPES].find(([, [, type]]) => type === mime)?.[0];
}

/** A file's size on a card: "640 bytes", "120 KB", "14 MB". */
export function documentFileSize(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? '1 byte' : `${Math.max(0, Math.round(bytes))} bytes`;
  return formatBytes(bytes);
}

/** The file's name, from a path in either separator. */
export function documentFileName(filePath: string): string {
  return filePath.split(/[\\/]/u).pop() ?? '';
}

function extensionOf(filePath: string): string {
  const name = documentFileName(filePath);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function isPdfFile(filePath: string): boolean {
  return extensionOf(filePath) === 'pdf';
}

/** A file's type as a card words it, and the MIME type it is handed on as. */
export interface DocumentFileType { words: string; mime: string }

/** What a file card calls the file's type ("PDF document", "Zip archive", "BIN file", "File") and the MIME type it is handed on as. */
export function documentFileType(filePath: string): DocumentFileType {
  const extension = extensionOf(filePath);
  const known = TYPES.get(extension);
  if (known) return { words: known[0], mime: known[1] };
  return { words: /^[a-z0-9]{1,8}$/u.test(extension) ? `${extension.toUpperCase()} file` : 'File', mime: 'application/octet-stream' };
}

/**
 * True when a file's first bytes (8 KiB is enough) aren't text: a NUL or another control byte, or
 * bytes that aren't UTF-8. `hasMoreBytes` says the sample stops short of the file's end, so a
 * character cut off at the sample's end doesn't count against it.
 */
export function looksBinary(sample: Uint8Array, hasMoreBytes: boolean): boolean {
  if (sample.some(byte => byte === 0 || byte < 7 || (byte > 13 && byte < 32 && byte !== 27))) return true;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: hasMoreBytes });
    return false;
  } catch {
    return true;
  }
}
