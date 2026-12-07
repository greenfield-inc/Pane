/** Something Pane can share out: a link, or text (a file, a diff, terminal output) under a title. */
export type Shareable = { url: string } | { text: string; title?: string };

/**
 * The most text handed to a share sheet. Android passes shared text between apps in one
 * transaction of about 1 MB, and fails silently past it; this stays well inside.
 */
export const SHARE_TEXT_LIMIT = 100_000;

interface ShareCall {
  content: { url: string } | { message: string; title?: string };
  options: { dialogTitle?: string; subject?: string };
}

/**
 * What `Share.share` takes for `shareable` on `os`, or null when there is nothing to share.
 * Text past the limit keeps its end, which is the latest output or the last lines of a file.
 */
export function shareContent(shareable: Shareable, os: string): ShareCall | null {
  if ('url' in shareable) {
    if (!shareable.url) return null;
    // Android's share intent has no link field: a link goes as the text.
    return { content: os === 'ios' ? { url: shareable.url } : { message: shareable.url }, options: {} };
  }
  if (!shareable.text.trim()) return null;
  const { title } = shareable;
  const message = shareable.text.length > SHARE_TEXT_LIMIT ? `[Earlier text left out]\n${shareable.text.slice(-SHARE_TEXT_LIMIT)}` : shareable.text;
  return { content: title ? { title, message } : { message }, options: title ? { dialogTitle: title, subject: title } : {} };
}
