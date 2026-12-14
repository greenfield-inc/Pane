/** Saving text files that an agent may be changing too: what `file:read` and `file:write` carry for it. */

/**
 * Text Pane kept because it is not in the file. Turning `base` into `content` brings it back, as a
 * three-way merge onto whatever the file says by then.
 */
export interface KeptVersion {
  id: number;
  /**
   * `theirs`: another program changed the same words, and the file has the person's.
   * `mine`: another program saved over the person's words.
   * `unsaved`: a save that never reached the file.
   */
  kind: 'theirs' | 'mine' | 'unsaved';
  base: string;
  content: string;
  /** The editor (`TextWriteRequest.writer`) whose unsaved text this is. */
  writer?: string;
}

export interface TextReadRequest {
  sessionId: string;
  filePath: string;
  /** The editor that will save with `base`. Without it, the reader may be an older Pane, whose next save has none. */
  writer?: string;
}

export interface TextReadResult {
  success: boolean;
  content?: string;
  binary?: boolean;
  error?: string;
  /** This computer checks the file before it writes. An older Pane doesn't say so, and writes without looking. */
  savesSafely?: boolean;
  kept?: KeptVersion[];
  /** The file was deleted or renamed. */
  missing?: boolean;
}

export interface TextWriteRequest {
  sessionId: string;
  filePath: string;
  content: string;
  /** The text the edit started from. Without it (an older Pane), the host uses what it last gave that reader. */
  base?: string;
  /** One open editor, so a save whose answer was lost is recognised when it comes again. */
  writer?: string;
  /** Put a deleted file back. Otherwise saving over one answers `missing`. */
  recreate?: boolean;
  /** Unsaved texts (`KeptVersion.id`) an earlier editor left, which this one shows and now answers for. */
  adopts?: number[];
}

export interface TextWriteResult {
  success: boolean;
  /** The file's text now (LF), when it is not what was sent: another program's changes are merged in. */
  content?: string;
  kept?: KeptVersion[];
  missing?: boolean;
  error?: string;
}
