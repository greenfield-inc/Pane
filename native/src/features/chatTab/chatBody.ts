import type { ChatTabViewerState } from '@shared/chatTabViewer';

/**
 * What the area between a chat's header and its message box shows. There is always something:
 * - `messages`: its rows.
 * - `problem`: nothing said yet, under the banner that says what is wrong with the agent.
 * - `not-running`: this phone only watches, and nobody has opened the chat on the computer.
 * - `stopped`: the chat was closed there and kept no messages.
 * - `loading`: the first read, or the agent's start and the replay of its history.
 * - `failed`: a read failed, and there are no messages to show.
 * - `empty`: the conversation has nothing in it.
 */
export type ChatBody = 'messages' | 'problem' | 'not-running' | 'stopped' | 'loading' | 'failed' | 'empty';

export function chatBody({ view, transcript, error }: Pick<ChatTabViewerState, 'view' | 'transcript' | 'error'>, rows: number, readOnly: boolean): ChatBody {
  if (transcript && (rows > 0 || transcript.start > 0)) return 'messages';
  if (view?.problem) return 'problem';
  // Before `starting`: a drop while the agent starts can leave that state behind, and a failed read needs its Try again.
  if (error && (!transcript || view?.status === 'starting')) return 'failed';
  if (view?.status === 'starting') return 'loading';
  if (transcript) return 'empty';
  // The computer starts no agent for a phone that only watches.
  if (readOnly && (view?.status === 'idle' || view?.status === 'stopped')) return 'not-running';
  return view?.status === 'stopped' ? 'stopped' : 'loading';
}
