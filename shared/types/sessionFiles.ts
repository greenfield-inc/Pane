/** Read again on `notify:shared-changed` (approvals), `todos:changed` and `orchestration-sessions:changed`. */
export const SESSION_FILES_CHANNEL = 'orchestration-sessions:files';

/** `page`: an HTML file or a web page. `mockup`: a screenshot, a mock-up or a design. `other`: any other file, such as Markdown or a PDF. */
export type SessionFileKind = 'page' | 'mockup' | 'pr' | 'other';

/** A file or page Pane recorded for a Session: exactly one of `path` and `url` is set. */
export interface SessionFile {
  label: string;
  kind: SessionFileKind;
  /** On `machine`. Pass it unchanged to `autopilot:read-doc`, which serves only the exact path it was recorded with. */
  path?: string;
  url?: string;
  /** Who added it, not who wrote it, which Pane doesn't know: "you", an agent's or Pane's name, or "Pane". Absent when only the Session's status file names it. */
  addedBy?: string;
  /** Epoch ms. Absent when only the Session's status file names it. */
  addedAt?: number;
  /** The name of the machine it was added on. */
  machine: string;
  /** The file is on another machine: the computer that answered can neither read it nor open it. */
  elsewhere?: true;
  /** The Pane `runpane:panels:open` opens it in as a tab. Absent when none of the Session's open Panes can. */
  paneId?: string;
  /** An approval here that links this path: passed to `autopilot:read-doc` as `approval`, the page loads the images that approval's Pane holds. */
  approval?: string;
}

export interface SessionFilesResult {
  /** Newest first; those with no `addedAt` come last. */
  files: SessionFile[];
}

/** Takes a listed file's `path` and SessionFilePreviewOptions. Ask the machine the file is on: `elsewhere` entries have no preview here. */
export const SESSION_FILE_PREVIEW_CHANNEL = 'autopilot:doc-preview';

export interface SessionFilePreviewOptions {
  /** The entry's `approval`, as for `autopilot:read-doc`. */
  approval?: string;
  /** Draw a page for a dark screen. */
  dark?: boolean;
}

/**
 * `image`: a PNG or JPEG data URL of at most 200 KB that covers a 171 × 128 point tile at 3x; crop it from the top.
 * `none`: draw an icon. `busy`: the computer ran out of time, so asking again may give a picture.
 */
export type SessionFilePreview = { kind: 'image'; dataUrl: string } | { kind: 'none'; busy?: true };
