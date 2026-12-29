import { forgetTerminalDrafts, stopKeepingTerminalDrafts } from './terminalDrafts';
import { forgetUnsavedFiles } from './unsavedFiles';

/** A saved computer: chats and terminals are kept by its ID, files by its address. Without the address, files stay. */
interface Computer { id: string; baseUrl?: string }

/** Tells this browser's other tabs of the web app: one still open to the computer would write its text again. */
const others = 'BroadcastChannel' in globalThis ? new BroadcastChannel('pane-remote-forget-typed') : undefined;

/** The chats' part is loaded with the chats, so it is asked for only when it is needed. */
async function forgetChats(id: string, keepNoMore: boolean): Promise<void> {
  const { keptDrafts } = await import('../../components/chatTab/chatDrafts');
  await keptDrafts?.machineForgotten(id, keepNoMore);
}

if (others) {
  others.onmessage = ({ data }: MessageEvent<Computer>) => {
    stopKeepingTerminalDrafts(data.id);
    if (data.baseUrl) forgetUnsavedFiles(data.baseUrl, true);
    void forgetChats(data.id, true);
  };
}

/**
 * Deletes what this browser keeps of everything typed to a computer and not sent or saved, when it is removed here or
 * signed out of: this may be a shared browser. Another tab still open to it keeps what it shows, and saves nothing more
 * until it is loaded again.
 */
export async function forgetTyped({ id, baseUrl }: Computer): Promise<void> {
  forgetTerminalDrafts(id);
  if (baseUrl) forgetUnsavedFiles(baseUrl, false);
  others?.postMessage({ id, baseUrl } satisfies Computer);
  await forgetChats(id, false);
}
