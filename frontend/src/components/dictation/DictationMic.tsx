/**
 * The dictation mic on desktop, for a chat's message box, an approval's reply
 * boxes and a terminal's hover toolbar. All read one recording from the
 * dictation store. While it listens a box has ✕ and ✓ in the mic's place, and
 * the terminal a red stop key with the elapsed time; both show a spinner while
 * the text is cleaned up, and a way to set it up when this machine has no voice
 * key. A right-click (or a long press) on the mic opens its options.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Check, Mic, Square, X } from 'lucide-react';
import { dictationModeRows, dictationPreview, micState, type DictationPhase, type MicState } from '../../../../shared/voice/dictationMic';
import { useHotkeyStore } from '../../stores/hotkeyStore';
import { dictationTransport, hideDictationSetup, setDictationMode, setDictationSendOnStop, useDictationStore, type DictationProblem } from '../../stores/dictationStore';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { requestOpenSettings } from '../../utils/openSettings';
import { Dropdown, type DropdownItem } from '../ui/Dropdown';
import { Kbd } from '../ui/Kbd';
import { Toggle } from '../ui/Toggle';
import { ComposerTooltip } from '../agentChat/ComposerTooltip';

export interface PanelDictation {
  /** False where no dictation layer runs (the web client): draw nothing. */
  ready: boolean;
  /** This tab's recording; 'idle' while another tab records. */
  phase: DictationPhase;
  mic: MicState;
  heard: string;
  hearing: string;
  startedAt: number;
  /** A message for this tab: why dictation stopped or can't start. */
  problem: DictationProblem | null;
  /** The Dictate key as people read it, or '' when it has none. */
  shortcut: string;
  toggle: () => void;
  /** Send was pressed during this tab's recording, and waits for its words. */
  sending: boolean;
  /** Ends this tab's recording, then sends; false when there is none, so the caller sends now. */
  finishAndSend: () => boolean;
  /** Ends this tab's recording and throws its words away. */
  cancel: () => void;
  /** Runs the problem's action: Settings, the system's settings, or another try. */
  act: () => void;
  dismiss: () => void;
}

/** Dictation as `panelId`'s mic shows it. `blocked`: its box can't take text right now. */
export function usePanelDictation(panelId: string, blocked: boolean): PanelDictation {
  const ready = useDictationStore(state => state.ready);
  const recording = useDictationStore(state => state.phase);
  const recordingPanel = useDictationStore(state => state.panelId);
  const heard = useDictationStore(state => state.heard);
  const hearing = useDictationStore(state => state.hearing);
  const startedAt = useDictationStore(state => state.startedAt);
  const problem = useDictationStore(state => state.problem);
  const host = useDictationStore(state => state.host);
  const toggle = useDictationStore(state => state.toggle);
  const sending = useDictationStore(state => state.sending);
  const finishAndSend = useDictationStore(state => state.finishAndSend);
  const cancel = useDictationStore(state => state.cancel);
  const act = useDictationStore(state => state.act);
  const dismiss = useDictationStore(state => state.dismiss);
  const keys = useHotkeyStore(state => state.hotkeys.get('dictate-hold')?.keys ?? '');
  const mine = recording !== 'idle' && recordingPanel === panelId;
  const phase = mine ? recording : 'idle';
  return {
    ready,
    phase,
    mic: micState({
      phase,
      loaded: host !== null,
      available: !!host?.availableModes.length,
      blocked,
      recordingElsewhere: recording !== 'idle' && !mine,
    }),
    heard: mine ? heard : '',
    hearing: mine ? hearing : '',
    startedAt,
    problem: problem?.panelId === panelId ? problem : null,
    shortcut: keys ? formatKeyDisplay(keys) : '',
    toggle: () => toggle(panelId),
    sending: mine && sending,
    finishAndSend: () => finishAndSend(panelId),
    cancel: () => cancel(panelId),
    act,
    dismiss,
  };
}

function withShortcut(label: string, shortcut: string): string {
  return shortcut ? `${label} (${shortcut})` : label;
}

/** Minutes and seconds since `startedAt`. */
function elapsed(startedAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The time a recording has run, beside its stop key. It stops counting once `running` is false. */
function DictationTimer({ startedAt, running = true, className }: { startedAt: number; running?: boolean; className: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [running]);
  return <span className={className} data-testid="dictation-timer" aria-label={`Recording, ${Math.max(0, Math.floor((now - startedAt) / 1000))} seconds`}>{elapsed(startedAt, now)}</span>;
}

/**
 * The mic's options, opened by a right-click or a long press on `children`:
 * Live or Recorded, "Send when I stop", and the way to the voice keys.
 */
function DictationOptions({ children, composer, sendsOnStop = true }: { children: ReactElement; composer?: boolean; sendsOnStop?: boolean }) {
  const host = useDictationStore(state => state.host);
  const mode = useDictationStore(state => state.mode);
  const sendOnStop = useDictationStore(state => state.sendOnStop);
  const rows = host ? dictationModeRows(mode, host) : [];
  const items: DropdownItem[] = [
    ...rows.map(row => ({
      id: row.mode,
      label: row.label,
      description: row.detail,
      disabled: !row.available,
      onClick: () => setDictationMode(row.mode),
    })),
    {
      id: 'voice-settings',
      label: 'Voice settings…',
      description: 'Settings › Integrations',
      separatorBefore: rows.length > 0,
      onClick: () => requestOpenSettings({ category: 'integrations' }),
    },
  ];
  return <Dropdown contextMenu className={composer ? 'chat-anchor-dictation' : undefined} menuClassName={composer ? 'composer-menu' : undefined}
    position={composer ? 'top-left' : 'bottom-right'} width="lg" menuLabel="Dictation options" header="Dictation"
    items={items} selectedId={rows.find(row => row.selected)?.mode} selectedMark="check" trigger={children}
    footer={sendsOnStop && <label className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm text-text-secondary">
      <span className="min-w-0">
        <span className="block text-text-primary">Send when I stop</span>
        <span className="block text-xs text-text-tertiary">Skips the review. A plain shell never gets Enter.</span>
      </span>
      <Toggle size="sm" aria-label="Send when I stop" checked={sendOnStop} onChange={setDictationSendOnStop} />
    </label>} />;
}

/** A press on the mic leaves focus where it was, so a terminal or the message box keeps typing. */
function keepFocus(event: { preventDefault(): void }) {
  event.preventDefault();
}

/**
 * The chat composer's mic, left of its Send. With no voice key it reads
 * "Set up dictation" and opens Settings › Integrations; its × hides it on this
 * device until there is a key. A narrow row has the plain mic with an amber dot,
 * and no ×.
 * `onSetupHidden`: it was hidden from the keyboard, so focus needs a new home.
 */
export function ChatDictationMic({ dictation, onSetupHidden }: { dictation: PanelDictation; onSetupHidden: () => void }) {
  const setupHidden = useDictationStore(state => state.setupHidden && !state.host?.availableModes.length);
  if (!dictation.ready || (setupHidden && dictation.phase === 'idle')) return null;
  const { mic } = dictation;
  if (mic.look === 'setup' && dictationTransport().opensSettings) {
    return <span className="chat-dictation-setup">
      <DictationOptions composer>
        <ComposerTooltip content="Dictation needs a Deepgram or fal key. Add one in Settings › Integrations.">
          <button type="button" className="chat-dictation-setup-open" data-testid="chat-mic" aria-label={mic.label} disabled={mic.dimmed}
            onMouseDown={keepFocus} onClick={() => requestOpenSettings({ category: 'integrations' })}>
            <span className="chat-dictation-glyph"><Mic className="chat-chip-icon" aria-hidden /><i className="chat-dictation-dot" aria-hidden /></span>
            <span className="chat-chip-label">{mic.label}</span>
          </button>
        </ComposerTooltip>
      </DictationOptions>
      <ComposerTooltip content="Hide on this device. The mic comes back once you add a voice key in Settings › Integrations.">
        <button type="button" className="chat-dictation-setup-hide" aria-label="Hide Set up dictation"
          onMouseDown={keepFocus} onClick={event => { hideDictationSetup(); if (event.detail === 0) onSetupHidden(); }}>
          <X aria-hidden />
        </button>
      </ComposerTooltip>
    </span>;
  }
  return <DictationControls dictation={dictation} />;
}

/**
 * A box's dictation, left of its Send: the mic, or while it records ✕ (throw the words away) and
 * ✓ (put them in the box, or send them with "Send when I stop" on). Send ends the recording too, and sends the words. With no voice key the
 * mic carries an amber dot, and a press says how to add one.
 */
export function DictationControls({ dictation, sendsOnStop = true }: { dictation: PanelDictation; /** "Send when I stop" applies to this box, so its options list it. */ sendsOnStop?: boolean }) {
  const stopSends = useDictationStore(state => state.sendOnStop) && sendsOnStop;
  if (!dictation.ready) return null;
  const { mic, phase, shortcut } = dictation;
  const finish = stopSends ? 'Stop and send' : 'Put the words in the box';
  if (phase !== 'idle') {
    return <>
      <ComposerTooltip content="Throw the words away">
        <button type="button" className="chat-icon" data-testid="dictation-cancel" aria-label="Throw the words away" onMouseDown={keepFocus} onClick={dictation.cancel}>
          <X className="h-4 w-4" aria-hidden />
        </button>
      </ComposerTooltip>
      {phase === 'listening'
        ? <ComposerTooltip content={withShortcut(finish, shortcut)}>
          <button type="button" className="chat-icon" data-testid="dictation-finish" aria-label={finish} onMouseDown={keepFocus} onClick={dictation.toggle}>
            <Check className="h-4 w-4" aria-hidden />
          </button>
        </ComposerTooltip>
        : <span role="status" aria-label={mic.label} title={mic.label} className="chat-icon"><i className="chat-dictation-spinner" aria-hidden /></span>}
    </>;
  }
  const button = <ComposerTooltip content={withShortcut(mic.label, shortcut)}>
    <button type="button" className="chat-icon chat-dictation-mic" data-testid="dictation-mic" data-look={mic.look} aria-label={mic.label} disabled={mic.dimmed}
      onMouseDown={keepFocus} onClick={dictation.toggle}>
      <span className="chat-dictation-glyph"><Mic className="h-4 w-4" aria-hidden />{mic.look === 'setup' && <i className="chat-dictation-dot" aria-hidden />}</span>
    </button>
  </ComposerTooltip>;
  // The options open a menu and Settings, which a pop-up card's small window has no room or way for.
  return dictationTransport().opensSettings
    ? <DictationOptions composer sendsOnStop={sendsOnStop}>{button}</DictationOptions>
    : button;
}

/** While a box records: a red dot and the time, where its + was. */
export function DictationRecording({ dictation }: { dictation: PanelDictation }) {
  if (dictation.phase === 'idle') return null;
  return <span className="chat-dictation-recording" data-testid="dictation-recording">
    <i className="chat-dictation-live" data-on={dictation.phase === 'listening' || undefined} aria-hidden />
    {dictation.phase === 'starting'
      ? <span className="chat-dictation-time">0:00</span>
      : <DictationTimer startedAt={dictation.startedAt} running={dictation.phase === 'listening'} className="chat-dictation-time" />}
  </span>;
}

/** What an empty message box says while it records, then while the words are read. */
export function dictationPlaceholder(phase: PanelDictation['phase']): string | undefined {
  if (phase === 'idle') return undefined;
  return phase === 'starting' ? 'Starting…' : phase === 'listening' ? 'Listening…' : 'Finishing…';
}

/** The message box while listening: the draft, then the words heard so far, dimmed. It follows the newest words. */
export function ChatDictationPreview({ draft, dictation }: { draft: string; dictation: PanelDictation }) {
  const box = useRef<HTMLDivElement>(null);
  const words = [dictation.heard, dictation.hearing].filter(Boolean).join(' ');
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [words]);
  const shown = dictationPreview(draft, words);
  const kept = shown.slice(0, shown.length - words.length);
  return <div ref={box} className="chat-input chat-dictation-preview" data-testid="chat-dictation-preview" aria-live="off">
    {kept}<span className="chat-dictation-words">{words}</span>
  </div>;
}

/**
 * The buttons after a problem's text, the same wherever it shows: its way out first (Settings, the
 * system's own settings, then Try again once that page was opened), and Dismiss after it.
 */
export function DictationProblemButtons({ problem, onAct, onDismiss, actionClassName, dismissClassName }: { problem: DictationProblem; onAct: () => void; onDismiss: () => void; actionClassName?: string; dismissClassName?: string }) {
  return <>
    {problem.action && <button type="button" className={actionClassName} data-testid="dictation-problem-action" onMouseDown={keepFocus} onClick={onAct}>{problem.action.label}</button>}
    <button type="button" className={dismissClassName} onMouseDown={keepFocus} onClick={onDismiss}>Dismiss</button>
  </>;
}

/** Whether `dictation` has words to show in its tab's box. */
export function hasDictationWords(dictation: PanelDictation): boolean {
  return dictation.phase !== 'idle' && (dictation.heard.length > 0 || dictation.hearing.length > 0);
}

/** Why dictation stopped or can't start, on one line above a chat tab's message box. */
export function ChatDictationNote({ dictation }: { dictation: PanelDictation }) {
  const { problem } = dictation;
  if (!problem) return null;
  return <div role="status" className="chat-dictation-note" data-testid="chat-dictation-note">
    <span className="chat-dictation-note-text">{problem.text}</span>
    <DictationProblemButtons problem={problem} onAct={dictation.act} onDismiss={dictation.dismiss} />
  </div>;
}

// The terminal toolbar's own button and chip (TerminalPanel.tsx): a 24px target around a 16px chip.
const TOOLBAR_BUTTON = 'group/toolbar-button relative flex h-6 w-6 items-center justify-center rounded text-text-tertiary hover:text-text-secondary transition-colors disabled:opacity-50';
const TOOLBAR_CHIP = 'flex h-4 w-4 items-center justify-center rounded bg-surface-secondary/60 group-hover/toolbar-button:bg-surface-tertiary/80 transition-colors';

/**
 * The terminal toolbar's mic, left of Upload. A terminal has no message box:
 * the finished words are pasted at the prompt with no Enter, and with no
 * voice key a press says why on the terminal's bottom line.
 */
export function TerminalDictationMic({ dictation, onPressed }: { dictation: PanelDictation; onPressed: () => void }) {
  if (!dictation.ready) return null;
  const { mic, shortcut } = dictation;
  const press = () => {
    dictation.toggle();
    onPressed();
  };
  if (mic.look === 'busy') {
    return <span role="status" aria-label={mic.label} title={mic.label} className={TOOLBAR_BUTTON} data-testid="terminal-mic" data-look="busy">
      <span className={TOOLBAR_CHIP}><i className="h-2.5 w-2.5 animate-spin rounded-full border border-current border-t-transparent" aria-hidden /></span>
    </span>;
  }
  if (mic.look === 'stop') {
    return <>
      <button type="button" className={`needs-full-access ${TOOLBAR_BUTTON}`} data-testid="terminal-mic" data-look="stop" aria-label={mic.label} title={withShortcut('Stop', shortcut)}
        onMouseDown={keepFocus} onClick={press}>
        <span className="flex h-4 w-4 items-center justify-center rounded bg-status-error text-text-on-status-error"><Square className="h-2 w-2 fill-current" aria-hidden /></span>
      </button>
      <DictationTimer startedAt={dictation.startedAt} className="mr-1 text-[11px] font-semibold tabular-nums text-status-error" />
    </>;
  }
  return <DictationOptions>
    <button type="button" className={`needs-full-access ${TOOLBAR_BUTTON}`} data-testid="terminal-mic" data-look={mic.look} aria-label={mic.label} title={mic.look === 'setup' ? mic.label : withShortcut(mic.label, shortcut)} disabled={mic.dimmed}
      onMouseDown={keepFocus} onClick={press}>
      <span className={TOOLBAR_CHIP}><Mic className="h-3 w-3" aria-hidden /></span>
      {mic.look === 'setup' && <i className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-status-warning" aria-hidden />}
    </button>
  </DictationOptions>;
}

/**
 * The terminal's bottom line while dictating: the words heard so far, then
 * "Finishing…" while they are cleaned up, or why dictation stopped. It lies
 * over the terminal's last row and never resizes it.
 */
export function TerminalDictationLine({ dictation }: { dictation: PanelDictation }) {
  const { phase, problem, heard, hearing, shortcut } = dictation;
  if (problem && phase === 'idle') {
    // In a narrow terminal the buttons drop under the text instead of squeezing it into a strip.
    return <div role="status" data-testid="terminal-dictation-line" className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-surface-secondary px-3 py-2 text-xs text-text-secondary">
      <span className="min-w-0 flex-1 basis-64">{problem.text}</span>
      <DictationProblemButtons problem={problem} onAct={dictation.act} onDismiss={dictation.dismiss} actionClassName="shrink-0 font-semibold text-text-primary" dismissClassName="shrink-0 font-semibold text-text-primary" />
    </div>;
  }
  if (phase === 'idle') return null;
  const listening = phase === 'listening';
  return <div role="status" data-testid="terminal-dictation-line" className="flex items-center gap-2 bg-surface-secondary px-3 py-2 text-xs text-text-secondary">
    {listening && <i className="h-2 w-2 shrink-0 rounded-full bg-status-error" aria-hidden />}
    <NewestWords words={`${heard} ${hearing}`}>
      {!listening && <span>{phase === 'starting' ? 'Starting…' : 'Finishing…'} </span>}
      {listening && !heard && !hearing && <span>Listening…</span>}
      <span className={listening ? 'text-text-primary' : 'text-text-tertiary'}>{heard}</span>
      {hearing && <span className="text-text-tertiary">{heard ? ' ' : ''}{hearing}</span>}
    </NewestWords>
    {listening && shortcut && <Kbd size="xs" variant="muted" className="shrink-0">{shortcut}</Kbd>}
  </div>;
}

/** One line of words that starts at the left and, once it is full, keeps the newest in view. */
function NewestWords({ words, children }: { words: string; children: ReactNode }) {
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (line.current) line.current.scrollLeft = line.current.scrollWidth;
  }, [words]);
  return <span ref={line} className="min-w-0 flex-1 overflow-hidden whitespace-nowrap">{children}</span>;
}
