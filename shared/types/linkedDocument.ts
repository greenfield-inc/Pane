/** A linked file as a screen reads it (`autopilot:read-doc`, a channel name kept for older phones and machines): an HTML page loads from its file, audio and video play, a PDF opens in a viewer, text shows as text, and any other file gets a card. */
export type LinkedDocument =
  /** `html` is the page itself, only when asked for inline (the phone, which can't load the computer's file URL). */
  | { kind: 'html'; url: string; path: string; html?: string }
  | { kind: 'text'; text: string; path: string }
  /** An image file, as a data URL. */
  | { kind: 'image'; path: string; dataUrl: string }
  /**
   * An audio or video file, never read as text. `url` streams it with byte ranges (`pane-media://doc/…`) and comes
   * only to this computer's desktop: asked for inline (the phone, another machine), there is none, since that
   * screen can't reach this computer's stream.
   */
  | { kind: 'media'; path: string; mediaKind: 'audio' | 'video'; size: number; url?: string }
  /**
   * A PDF, never read as text. `url` streams it (`pane-media://doc/…`) to this computer's desktop only. Asked for
   * inline, `data` is the file in base64 when it is 8 MiB or less (`DOCUMENT_BYTES_LIMIT`); a larger one has neither.
   */
  | { kind: 'pdf'; path: string; size: number; url?: string; data?: string }
  /**
   * Any other file that isn't text (an archive, a Word document, an unknown type): a card, never its bytes as text.
   * `data` is the file in base64, only when asked for inline with `bytes` and only when it is 8 MiB or less.
   */
  | { kind: 'file'; path: string; size: number; data?: string }
  | { kind: 'missing'; path: string; message: string };
