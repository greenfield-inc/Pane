import { createContext, type ReactNode } from 'react';

/**
 * Renders a fenced block of a given language as something other than code. Keyed by the block's language; the content is the block's text.
 */
type ChatBlockRenderers = Readonly<Record<string, (content: string) => ReactNode>>;
/** Custom rendering a host view gives its chat: fenced blocks, and a person's message shown another way (or undefined to keep it). */
export interface ChatRendering {
  blocks?: ChatBlockRenderers;
  userMessage?: (text: string) => ReactNode | undefined;
  /** A queued message's label instead of its raw text (Pane's own lines), or undefined to keep the text. */
  queued?: (text: string) => string | undefined;
  /** The line under a person's message that a trigger sent ("Trigger, scheduled by you on Wednesday"), or undefined. */
  fromTrigger?: (text: string, startedAt?: string) => string | undefined;
  /** The agent's name, for what Pane says about it ("Pane told Claude there's news"). */
  agent?: string;
  /** The Pane the chat's web links open in (LinkPopover, Settings > Links); without one they open in the system browser. */
  paneId?: string;
  /**
   * Someone else's saved conversation: no picture it names is fetched, none is drawn as Pane's or an
   * agent's card, and each step of a group shows its text. The texts listed are too heavy to format
   * (textsToLeavePlain), so they are shown plain.
   */
  saved?: ReadonlySet<string>;
}
export const ChatBlocksContext = createContext<ChatRendering>({});

/**
 * The agent's photo in the chat (T-63 round 5), given by the desktop's chat tab while Profiles is
 * on: beside each reply when the chat is at least 800 px wide.
 * `current` is the profile the tab runs now; `avatar` draws a profile ref's photo.
 */
export interface ChatPhoto {
  current?: string;
  avatar: (ref: string, size: number) => ReactNode;
}
