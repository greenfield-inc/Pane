import { forgetTerminalDrafts, stopKeepingTerminalDrafts } from './terminalDrafts';

/** Tells this browser's other tabs of the web app: one still open to the computer would write its text again. */
const others = 'BroadcastChannel' in globalThis ? new BroadcastChannel('pane-remote-forget-typed') : undefined;

/** The chats' part is loaded with the chats, so it is asked for only when it is needed. */
async function forgetChats(computer: string, keepNoMore: boolean): Promise<void> {
  const { keptDrafts } = await import('../../components/chatTab/chatDrafts');
  await keptDrafts?.machineForgotten(computer, keepNoMore);
}

if (others) {
  others.onmessage = ({ data }: MessageEvent<string>) => {
    stopKeepingTerminalDrafts(data);
    void forgetChats(data, true);
  };
}

/**
 * Deletes everything typed to a computer and not sent, when it is removed here or signed out of: this may
 * be a shared browser. Another tab still open to it keeps what it shows, and saves nothing more until it is loaded again.
 */
export async function forgetTyped(computer: string): Promise<void> {
  forgetTerminalDrafts(computer);
  others?.postMessage(computer);
  await forgetChats(computer, false);
}
