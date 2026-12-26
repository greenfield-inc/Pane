import { ArrowDown, ArrowUp, ClipboardPaste, Command, Loader2, Mic, Plus, Square, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  RemotePwaTerminalShortcut,
  RemotePwaVoiceTranscriptionAffordance,
} from '../../../../shared/types/remoteDaemon';
import type {
  VoiceDeepgramTokenResult,
  VoiceStreamingFinalizeRequest,
  VoiceTranscriptionMode,
  VoiceTranscriptionRequest,
  VoiceTranscriptionResult,
} from '../../../../shared/types/voiceTranscription';
import { Dropdown } from '../../components/ui/Dropdown';
import { ComposerTooltip } from '../../components/agentChat/ComposerTooltip';
import { isImeComposing } from '../../utils/ime';
import { useRemoteSessionStore } from '../stores/remoteSessionStore';
import { keepTerminalDraft, terminalDraft } from '../utils/terminalDrafts';
import '../../components/agentChat/agentChat.css';
import { Bone, LoadingStatus, Skeleton, SkeletonSwap } from '../../components/ui/Skeleton';
import { useVoiceDictation } from '../../hooks/useVoiceDictation';

interface RemoteTerminalInputBarProps {
  shortcuts: RemotePwaTerminalShortcut[];
  voiceTranscription: RemotePwaVoiceTranscriptionAffordance;
  shortcutsLoading?: boolean;
  disabled?: boolean;
  /** The saved computer and the tab this box types to, which its unsent text is kept under. */
  computer: string;
  panelId: string;
  onOpenShortcuts?: () => void;
  onResetTerminal: () => void;
  onSendInput: (data: string) => Promise<void>;
  onTranscribeAudio?: (request: VoiceTranscriptionRequest) => Promise<VoiceTranscriptionResult>;
  onCreateStreamingSocket?: () => WebSocket;
  onGetDeepgramToken?: () => Promise<VoiceDeepgramTokenResult>;
  onFinalizeStreamingAudio?: (request: VoiceStreamingFinalizeRequest) => Promise<VoiceTranscriptionResult>;
}

const CONTROL_KEYS = [
  { label: 'Stop', title: 'Stop the command (Ctrl+C)', data: '\x03' },
  { label: 'Esc', title: 'Send Escape', data: '\x1b' },
  { label: 'Tab', title: 'Send Tab', data: '\t' },
  { label: 'Enter', title: 'Send Enter', data: '\r' },
  { label: 'Up', icon: ArrowUp, title: 'Send Up Arrow', data: '\x1b[A' },
  { label: 'Down', icon: ArrowDown, title: 'Send Down Arrow', data: '\x1b[B' },
] as const;

function appendTranscriptDraft(current: string, transcript: string): string {
  const trimmedTranscript = transcript.trim();
  if (!trimmedTranscript) {
    return current;
  }

  if (!current.trim()) {
    return trimmedTranscript;
  }

  return `${current}${/\s$/.test(current) ? '' : ' '}${trimmedTranscript}`;
}

/** The box without the text that left it. */
const textSince = (sent: string | undefined, text: string) => sent !== undefined && text.startsWith(sent) ? text.slice(sent.length) : text;

export function RemoteTerminalInputBar({
  shortcuts,
  voiceTranscription,
  shortcutsLoading = false,
  disabled = false,
  computer,
  panelId,
  onOpenShortcuts,
  onResetTerminal,
  onSendInput,
  onTranscribeAudio,
  onCreateStreamingSocket,
  onGetDeepgramToken,
  onFinalizeStreamingAudio,
}: RemoteTerminalInputBarProps) {
  const [draft, setDraft] = useState(() => terminalDraft(computer, panelId));
  /** The text on its way to the computer: a box opened meanwhile must not offer it again. */
  const [leaving, setLeaving] = useState<string>();
  useEffect(() => keepTerminalDraft(computer, panelId, textSince(leaving, draft)), [computer, panelId, leaving, draft]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [clipboardError, setClipboardError] = useState<string | null>(null);

  const enabledShortcuts = useMemo(
    () => shortcuts.filter(shortcut => shortcut.enabled !== false && shortcut.text.trim()),
    [shortcuts],
  );
  const availableVoiceModes = voiceTranscription.availableModes;
  const selectedVoiceMode: VoiceTranscriptionMode = availableVoiceModes.includes(voiceTranscription.defaultMode)
    ? voiceTranscription.defaultMode
    : availableVoiceModes[0] ?? voiceTranscription.defaultMode;
  const canUseSelectedVoiceMode = availableVoiceModes.includes(selectedVoiceMode);

  const appendTranscript = (text: string) => {
    setDraft(current => appendTranscriptDraft(current, text));
  };

  const voice = useVoiceDictation({
    mode: selectedVoiceMode,
    onTranscript: appendTranscript,
    onTranscribeAudio,
    onCreateStreamingSocket,
    onGetDeepgramToken,
    onFinalizeStreamingAudio,
  });
  const liveTranscriptPreview = [
    voice.streamingTranscript,
    voice.interimTranscript,
  ].filter(Boolean).join(' ').trim();
  const isVoiceBusy = voice.isRecording || voice.isTranscribing;
  const isVoicePreviewActive = Boolean(liveTranscriptPreview) && (voice.isRecording || voice.isTranscribing);
  const displayedDraft = isVoicePreviewActive
    ? appendTranscriptDraft(draft, liveTranscriptPreview)
    : draft;

  const sendInput = (data: string) => {
    if (disabled || !data) return;
    void onSendInput(data).catch(error => setClipboardError(error instanceof Error ? error.message : 'Input delivery failed. Check the panel before retrying.'));
  };

  const sendDraft = async () => {
    if (isVoiceBusy || disabled || sending.current || !draft.trim()) return;
    sending.current = true; setPending(true);
    const submitted = draft;
    setLeaving(submitted);
    try {
      // An agent reads text and Enter arriving together as a paste and keeps the Enter as a newline,
      // so the Enter is a write of its own: the client sends a bare Enter alone, after the text.
      await Promise.all([onSendInput(submitted), onSendInput('\r')]);
      // What was typed after it, while it was on its way, stays.
      setDraft(current => textSince(submitted, current));
    } catch (error) {
      setClipboardError(error instanceof Error ? error.message : 'Delivery unknown. Check the original panel before resubmitting.');
      // It may not have arrived. This box has it still; one opened since doesn't, so it finds it kept.
      // After a sign-out nothing is kept again.
      if (!mounted.current && useRemoteSessionStore.getState().hostId === computer) keepTerminalDraft(computer, panelId, submitted + terminalDraft(computer, panelId));
    } finally { sending.current = false; setPending(false); setLeaving(undefined); }
  };

  const insertText = (text: string) => {
    if (!text) return;
    setDraft(current => `${current}${text}`);
    setClipboardError(null);
    voice.clearError();
  };

  const pasteClipboard = async () => {
    try {
      const text = await navigator.clipboard?.readText?.();
      if (!text) {
        setClipboardError('Clipboard is empty or unavailable.');
        return;
      }
      insertText(text);
    } catch {
      setClipboardError('Browser clipboard access is blocked. Paste into the input instead.');
    }
  };

  const shortcutsMenu = (
    <Dropdown width="auto" position="bottom-left" items={[]} formLabel="Terminal Shortcuts"
      className="chat-anchor" menuClassName="composer-menu chat-popover terminal-shortcuts"
      onOpenChange={open => { if (open) onOpenShortcuts?.(); }}
      trigger={<ComposerTooltip content="Insert a terminal shortcut">
        <button type="button" disabled={disabled} className="chat-chip chat-plus">
          <Plus size={18} aria-hidden /><span>Shortcuts</span>
        </button>
      </ComposerTooltip>}
      footer={({ close }) => <>
        <div className="flex items-center gap-2 border-b border-border-primary pl-3">
          <Command size={15} className="text-text-tertiary" aria-hidden />
          <span className="flex-1 text-sm font-medium">Terminal Shortcuts</span>
          <button type="button" onClick={close} className="flex h-11 w-11 items-center justify-center rounded-lg text-text-secondary hover:bg-surface-hover" aria-label="Close shortcuts">
            <X size={16} aria-hidden />
          </button>
        </div>
        <SkeletonSwap loading={shortcutsLoading} skeleton={<>
          <LoadingStatus label="Loading host shortcuts" />
          <Skeleton className="p-1.5">
            {[40, 55, 35].map(width => (
              <div key={width} className="flex items-start gap-3 px-2.5 py-2">
                <Bone className="mt-0.5 h-5 w-6" />
                <span className="flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5"><Bone className="h-3.5" style={{ width: `${width}%` }} /><Bone className="h-3 w-2/3" /></span>
              </div>
            ))}
          </Skeleton>
        </>}>
          {enabledShortcuts.length > 0 ? enabledShortcuts.map(shortcut => (
            <button key={shortcut.id} type="button" disabled={disabled}
              onClick={() => { insertText(shortcut.text); close(); }}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-surface-hover focus-visible:bg-surface-hover">
              <kbd className="min-w-6 rounded border border-border-primary px-1.5 py-0.5 text-center text-xs uppercase text-text-secondary">
                {shortcut.key}
              </kbd>
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{shortcut.label || `Shortcut ${shortcut.key.toUpperCase()}`}</span>
                <span className="line-clamp-2 break-words font-mono text-xs text-text-tertiary">{shortcut.text}</span>
              </span>
            </button>
          )) : <p className="px-3 py-4 text-sm text-text-tertiary">No enabled terminal shortcuts on this host.</p>}
        </SkeletonSwap>
      </>} />
  );

  const voiceLabel = voice.isRecording ? 'Stop voice recording' : voice.isTranscribing ? 'Transcribing…' : 'Start voice recording';
  const keyStyle = 'flex h-11 touch-manipulation items-center justify-center rounded-lg text-xs font-medium text-text-secondary hover:bg-surface-hover active:bg-bg-active';
  return (
    <div className="agent-chat shrink-0 border-t border-border-primary px-3 pt-3 pb-[env(safe-area-inset-bottom)] md:hidden">
      <div className="chat-composer">
        <div className="flex">
          <textarea
            value={displayedDraft}
            onChange={event => { if (!isVoicePreviewActive) setDraft(event.target.value); }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !isImeComposing(event)) {
                event.preventDefault();
                if (!event.repeat) void sendDraft();
              }
            }}
            // While the connection is away the box keeps its focus and takes typing; Send waits.
            rows={2}
            readOnly={isVoicePreviewActive}
            aria-label="Command or prompt"
            placeholder="Type command or prompt..."
            className="chat-input terminal-draft"
          />
        </div>
        <div className="chat-composer-actions" data-layout="phone">
          {shortcutsMenu}
          <ComposerTooltip showOnTap content="Paste from clipboard">
            <button type="button" className="chat-icon" aria-label="Paste clipboard into input" disabled={disabled} onClick={() => void pasteClipboard()}>
              <ClipboardPaste size={17} aria-hidden />
            </button>
          </ComposerTooltip>
          <div className="chat-composer-end">
            <ComposerTooltip showOnTap={!canUseSelectedVoiceMode} content={!canUseSelectedVoiceMode && !isVoiceBusy ? 'Voice input is unavailable on this host' : voiceLabel}>
              <button type="button" className={voice.isRecording ? 'chat-send chat-stop' : 'chat-icon'}
                aria-label={voiceLabel} aria-busy={voice.isTranscribing || undefined}
                onClick={() => void voice.toggle()} disabled={!voice.isRecording && (disabled || voice.isTranscribing || !canUseSelectedVoiceMode)}>
                {voice.isTranscribing ? <Loader2 size={17} className="chat-spin" aria-hidden />
                  : voice.isRecording ? <Square size={14} fill="currentColor" aria-hidden /> : <Mic size={18} aria-hidden />}
              </button>
            </ComposerTooltip>
            <ComposerTooltip content="Send input · Enter">
              <button type="button" className="chat-send" aria-label="Send input" aria-busy={pending || undefined}
                onClick={sendDraft} disabled={disabled || pending || isVoiceBusy || !draft.trim()}>
                <ArrowUp size={17} strokeWidth={2.25} aria-hidden />
              </button>
            </ComposerTooltip>
          </div>
        </div>
      </div>
      <div role="group" aria-label="Terminal keys" className="chat-terminal-keys -mx-2 mt-1 grid grid-cols-7">
        {CONTROL_KEYS.map(control => (
          <ComposerTooltip key={control.label} showOnTap content={control.title}>
            <button type="button" aria-label={control.label} className={keyStyle} disabled={disabled} onClick={() => sendInput(control.data)}>
              {'icon' in control ? <control.icon size={16} aria-hidden /> : control.label}
            </button>
          </ComposerTooltip>
        ))}
        <ComposerTooltip showOnTap content="Clear terminal scrollback">
          <button type="button" className={keyStyle} disabled={disabled} onClick={onResetTerminal}>Reset</button>
        </ComposerTooltip>
      </div>
      {(clipboardError || voice.error) && (
        <div role="alert" className="space-y-1 break-words pb-2 text-xs text-status-error">
          {clipboardError && <p>{clipboardError}</p>}
          {voice.error && <p>{voice.error}</p>}
        </div>
      )}
    </div>
  );
}
