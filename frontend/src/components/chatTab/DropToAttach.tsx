import { Paperclip } from 'lucide-react';

/**
 * The card shown while files are dragged over somewhere that takes them: a chat (its own palette)
 * or New Session's page (Pane's theme). It never takes the drop itself (`pointer-events: none`).
 */
export function DropToAttach({ detail, surface }: { detail: string; surface: 'chat' | 'page' }) {
  if (surface === 'chat') {
    return <div className="chat-drop" aria-hidden>
      <div className="chat-drop-card">
        <Paperclip className="chat-drop-icon" />
        <p className="chat-drop-title">Drop to attach</p>
        <p className="chat-drop-detail">{detail}</p>
      </div>
    </div>;
  }
  return <div data-testid="create-new-drop" aria-hidden className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-interactive bg-bg-primary/90 p-4 backdrop-blur-[2px]">
    <div className="flex max-w-[22rem] flex-col items-center gap-1.5 text-center">
      <Paperclip className="h-7 w-7 text-interactive" />
      <p className="text-base font-semibold text-text-primary">Drop to attach</p>
      <p className="text-[13px] text-text-secondary">{detail}</p>
    </div>
  </div>;
}
