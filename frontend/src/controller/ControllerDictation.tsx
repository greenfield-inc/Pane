/**
 * Dictation on desktop: the same host dictation the phone and the web client
 * use (useVoiceDictation over this machine's voice:* commands). Live audio
 * goes through the main process to whichever computer holds the Deepgram
 * key: this one, or the one the window shows. A tab's mic,
 * the Dictate key or a controller's R2 starts it. The words go into "the
 * box": the mic's own tab, or for the key and R2 the focused chat composer,
 * search field or answer box, or a terminal agent's input line as a paste
 * with no Enter. Y sends.
 */
import { useEffect, useRef, useState } from 'react';
import { Mic } from 'lucide-react';
import type {
  VoiceStreamingFinalizeRequest,
  VoiceTranscriptionMode,
  VoiceTranscriptionRequest,
  VoiceTranscriptionResult,
} from '../../../shared/types/voiceTranscription';
import { dictationForTerminal, pickDictationMode, type DictationPhase } from '../../../shared/voice/dictationMic';
import { useVoiceDictation } from '../hooks/useVoiceDictation';
import { openDictationStream } from '../utils/dictationStreamSocket';
import { microphoneAdvice, type MicrophoneAccess, type MicrophoneFailure } from '../../../shared/voice/microphoneAccess';
import { DictationProblemButtons } from '../components/dictation/DictationMic';
import { loadDictationHost, loadDictationPreferences, useDictationStore, type DictationProblem, type DictationProblemAction } from '../stores/dictationStore';
import { useConfigStore } from '../stores/configStore';
import { ipcErrorCode, ipcErrorMessage } from '../utils/ipcErrorMessage';
import { requestOpenSettings } from '../utils/openSettings';
import { controllerTargetFor, controllerTargetPresence, focusedControllerTarget, type ControllerTarget } from './controllerTargets';
import { isTerminalInput } from './controllerFocus';
import { isMac, rendererPlatform } from '../utils/platformUtils';

const PROBLEM_SHOWN_MS = 8000;
/** A note in the bar that sends the person to the system's settings and back stays long enough for the trip. */
const SETTINGS_PROBLEM_SHOWN_MS = 60_000;
/** No key is saved, or the voice service refused the saved one (main's dictation stream and the host's voice stream): fixed in Settings › Integrations. */
const VOICE_KEY_CODES: ReadonlySet<string> = new Set(['ERR_VOICE_KEY_MISSING', 'ERR_VOICE_KEY_INVALID', 'ERR_VOICE_KEY_REJECTED']);
/** A terminal agent reads text and Enter arriving together as a paste, so the Enter follows on its own. */
const SEND_AFTER_PASTE_MS = 150;
/** How often a recording checks that its tab is still on screen. */
const TAB_WATCH_MS = 250;
const LEFT_TAB_NOTE = 'Dictation stopped when you left this tab. The words it heard are here, not sent.';
const NO_WORDS_NOTE = 'No words were heard, so nothing was sent.';
const TAB_CLOSED_NOTE = 'Dictation stopped because its tab closed. The words were not kept.';

/** Where the words go, decided when dictation starts so a focus change mid-sentence doesn't move them. */
type DictationTarget = { kind: 'target'; target: ControllerTarget } | { kind: 'field'; field: HTMLInputElement | HTMLTextAreaElement };

function isTextField(element: Element | null): element is HTMLInputElement | HTMLTextAreaElement {
  if (element instanceof HTMLTextAreaElement) return !element.readOnly && !element.disabled && !isTerminalInput(element);
  return element instanceof HTMLInputElement && ['text', 'search', ''].includes(element.type) && !element.readOnly && !element.disabled;
}

function pickTarget(panelId?: string): DictationTarget | null {
  if (panelId) {
    const own = controllerTargetFor(panelId);
    return own ? { kind: 'target', target: own } : null;
  }
  const active = document.activeElement;
  // A text field other than a chat composer (search, an answer box) takes the words itself.
  if (isTextField(active) && !active.hasAttribute('data-chat-composer')) return { kind: 'field', field: active };
  const target = focusedControllerTarget();
  return target ? { kind: 'target', target } : null;
}

/** Adds the words to a React-controlled field the way typing would, so its onChange runs. */
function appendToField(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  const current = field.value.trimEnd();
  const next = current ? `${current} ${text}` : text;
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, next);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

const VOICE_SETTINGS: DictationProblemAction = { kind: 'voice-settings', label: 'Open Settings' };
const TRY_AGAIN: DictationProblemAction = { kind: 'retry', label: 'Try again' };
const SETTINGS_DID_NOT_OPEN = 'Pane could not open your system settings. Open them yourself, then try again.';

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return window.electronAPI.invoke(channel, ...args);
}

const STATUSES: readonly MicrophoneAccess['status'][] = ['granted', 'denied', 'restricted', 'not-determined', 'unknown'];

/**
 * What this computer's OS allows Pane to do with the microphone. With `ask`, macOS shows its
 * prompt first when the person has never been asked. A read that fails counts as unknown.
 */
async function microphoneAccess(ask: boolean): Promise<MicrophoneAccess> {
  const read = await invoke<Partial<MicrophoneAccess> | null | undefined>('microphone:access', ask).catch(() => null);
  const platform = read?.platform;
  return {
    platform: platform === 'darwin' || platform === 'win32' || platform === 'linux' ? platform : rendererPlatform(),
    status: STATUSES.find(status => status === read?.status) ?? 'unknown',
  };
}

/** The note for a microphone that did not open: what to change, and the settings page that changes it. */
async function microphoneProblem(failure: MicrophoneFailure, panelId: string | null): Promise<DictationProblem> {
  const { text, page, label } = microphoneAdvice(failure, await microphoneAccess(false));
  return { text, action: page && label ? { kind: 'system-settings', label, page } : null, panelId };
}

export interface ControllerDictation {
  /** Into `panelId`'s box when a tab's mic starts it; into whatever has focus otherwise. */
  start(panelId?: string): void;
  stop(): void;
  toggle(panelId?: string): void;
  listening: boolean;
  finishing: boolean;
  preview: string;
  /** The tab the words go to; null for a plain text field. */
  panelId: string | null;
  problem: DictationProblem | null;
  /** Runs the problem's action: Settings, the system's settings, or another try. */
  act(): void;
  dismiss(): void;
}

export function useControllerDictation(): ControllerDictation {
  const affordance = useDictationStore(state => state.host);
  const chosenMode = useDictationStore(state => state.mode);
  const [problem, setProblem] = useState<DictationProblem | null>(null);
  const target = useRef<DictationTarget | null>(null);
  const [panelId, setPanelId] = useState<string | null>(null);
  /** A start waiting for the voice keys to be read: the tab whose mic asked, or none for the key or R2. */
  const wantStart = useRef<{ panelId?: string } | null>(null);
  /** Recording is opening (microphone, key, socket); a release now is kept until it has opened. */
  const starting = useRef(false);
  const [opening, setOpening] = useState(false);
  const [startedAt, setStartedAt] = useState(0);
  const releasedWhileStarting = useRef(false);
  const [stopOnceOpen, setStopOnceOpen] = useState(false);
  /** "Send when I stop": the tab whose text is sent once this recording has ended cleanly. */
  const sendWhenDone = useRef<ControllerTarget | null>(null);
  /** Send was pressed during this recording: the text goes when it ends, whatever "Send when I stop" says. */
  const sendAsked = useRef(false);
  const [sending, setSending] = useState(false);
  const askToSend = (asked: boolean) => {
    sendAsked.current = asked;
    setSending(asked);
  };
  /** The recording was stopped because its tab went out of view: its words wait in the box, unsent. */
  const leftTab = useRef(false);
  const mode: VoiceTranscriptionMode = (affordance && pickDictationMode(chosenMode, affordance)) ?? 'streaming';

  const voice = useVoiceDictation({
    mode,
    onTranscript: text => {
      const into = target.current;
      if (!text.trim() || !into) return;
      if (into.kind === 'field') {
        appendToField(into.field, text.trim());
        return;
      }
      // The tab as it is registered now: it is the tab that matters, not the registration made at the start.
      const box = controllerTargetFor(into.target.panelId);
      // The tab closed while the text was on its way: there is no box left to put it in.
      if (!box) {
        setProblem({ text: TAB_CLOSED_NOTE, action: null, panelId: null });
        return;
      }
      // A terminal reads a line break in a paste as Enter, so its words arrive as one line.
      const words = box.kind === 'terminal' ? dictationForTerminal(text) : text.trim();
      if (!words) return;
      box.insertText(words);
      if ((sendAsked.current || useDictationStore.getState().sendOnStop) && !leftTab.current && box.sendsOnStop()) sendWhenDone.current = box;
    },
    onTranscribeAudio: (request: VoiceTranscriptionRequest) => invoke<VoiceTranscriptionResult>('voice:transcribe', request),
    onCreateStreamingSocket: () => openDictationStream(window.electronAPI.dictationStream),
    onFinalizeStreamingAudio: (request: VoiceStreamingFinalizeRequest) => invoke<VoiceTranscriptionResult>('voice:finalize-streaming', request),
  });
  const voiceRef = useRef(voice);
  useEffect(() => { voiceRef.current = voice; });

  const phase: DictationPhase = voice.isRecording ? 'listening' : opening ? 'starting' : voice.isTranscribing ? 'transcribing' : 'idle';

  useEffect(() => {
    loadDictationPreferences().catch(reason => console.warn('[dictation] could not read the saved options', reason));
    // The mic shows "Set up dictation" from the start. A key saved in Settings changes Pane's config,
    // and one saved from another window or a phone is found when this window is next used.
    const read = () => { void loadDictationHost(); };
    read();
    window.addEventListener('focus', read);
    const stopWatchingConfig = useConfigStore.subscribe((state, before) => { if (state.config !== before.config) read(); });
    return () => {
      window.removeEventListener('focus', read);
      stopWatchingConfig();
    };
  }, []);

  useEffect(() => {
    if (!voice.error) return;
    const panel = targetPanelId(target.current);
    // Only getUserMedia's own refusal is about the microphone. A voice service's error may say
    // "permissions" too, and it is fixed with a key, not in the system's privacy settings.
    if (voice.microphoneFailure) {
      let current = true;
      void microphoneProblem(voice.microphoneFailure, panel).then(found => { if (current) setProblem(found); });
      return () => { current = false; };
    }
    // The computer's own sentence, without the wrapper its reply travels in. A refused key is fixed in
    // Settings: an error with a code says so by its code. Only one without a code (a provider's own
    // words, passed on as they came) is read for a mention of the key.
    const code = ipcErrorCode(new Error(voice.error));
    const text = ipcErrorMessage(voice.error, 'Dictation failed, and Pane did not say why. Try again.');
    const aboutTheKey = code ? VOICE_KEY_CODES.has(code) : /\bkeys?\b|unauthori[sz]ed|\b40[13]\b/i.test(text);
    setProblem({ text, action: aboutTheKey ? VOICE_SETTINGS : null, panelId: panel });
  }, [voice.error, voice.microphoneFailure]);

  // The bar at the bottom of the window belongs to no tab, and a pad has no pointer for Dismiss:
  // its note clears itself after a while, a longer one when it sends the person to the system's
  // settings and back. A note above a tab's box stays until dismissed or the next attempt.
  useEffect(() => {
    if (!problem || problem.panelId) return;
    const toSettings = problem.action?.kind === 'system-settings' || problem.action?.kind === 'retry';
    const timer = window.setTimeout(() => setProblem(null), toSettings ? SETTINGS_PROBLEM_SHOWN_MS : PROBLEM_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [problem]);

  // The recording has ended: with Send pressed meanwhile or "Send when I stop" on, its text goes now, unless something went wrong.
  useEffect(() => {
    if (phase !== 'idle') return;
    const send = sendWhenDone.current;
    sendWhenDone.current = null;
    const asked = sendAsked.current;
    askToSend(false);
    if (asked && !send && !voice.error) setProblem(shown => shown ?? { text: NO_WORDS_NOTE, action: null, panelId: targetPanelId(target.current) });
    // Only into the tab the words went to, and only while it is the one on screen.
    if (!send || voice.error || controllerTargetPresence(send.panelId) !== 'shown') return;
    if (send.kind === 'chat') {
      send.send();
      return;
    }
    const timer = window.setTimeout(() => {
      if (controllerTargetPresence(send.panelId) === 'shown') send.send();
    }, SEND_AFTER_PASTE_MS);
    return () => window.clearTimeout(timer);
  }, [phase, voice.error]);

  // A recording belongs to the tab it started in. Once that tab is behind another one or closed, its stop
  // key and timer are out of reach, so the recording stops there: the words so far go into its box, unsent.
  useEffect(() => {
    if (phase === 'idle' || (phase === 'transcribing' && !sending)) return;
    const timer = window.setInterval(() => {
      const into = target.current;
      if (into?.kind !== 'target' || leftTab.current) return;
      const presence = controllerTargetPresence(into.target.panelId);
      if (presence === 'shown') return;
      leftTab.current = true;
      askToSend(false);
      if (presence === 'hidden') setProblem({ text: LEFT_TAB_NOTE, action: null, panelId: into.target.panelId });
      actions.current.stop();
    }, TAB_WATCH_MS);
    return () => window.clearInterval(timer);
  }, [phase, sending]);

  const begin = (forPanel?: string) => {
    target.current = pickTarget(forPanel);
    if (!target.current) {
      setProblem({ text: 'Focus a chat, a terminal agent or a text box first, then try again.', action: null, panelId: null });
      return;
    }
    setProblem(null);
    setPanelId(targetPanelId(target.current));
    sendWhenDone.current = null;
    askToSend(false);
    leftTab.current = false;
    starting.current = true;
    setOpening(true);
    releasedWhileStarting.current = false;
    // macOS asks once, in its own prompt, before the first recording; the recording starts on the answer.
    const allowed = isMac() ? microphoneAccess(true) : Promise.resolve();
    void allowed.then(() => voiceRef.current.start()).finally(() => {
      starting.current = false;
      setOpening(false);
      setStartedAt(Date.now());
      if (releasedWhileStarting.current) setStopOnceOpen(true);
    });
  };

  // R2 came up (or the window lost focus) while the microphone was opening: stop it now it is open.
  useEffect(() => {
    if (!stopOnceOpen) return;
    setStopOnceOpen(false);
    releasedWhileStarting.current = false;
    if (voice.isRecording) void voice.stop();
  }, [stopOnceOpen, voice]);

  // Once the voice keys are known, a start that was waiting for them goes ahead.
  useEffect(() => {
    const waiting = wantStart.current;
    if (!affordance || !waiting) return;
    wantStart.current = null;
    if (affordance.availableModes.length === 0) {
      setProblem({
        text: 'Dictation needs a Deepgram or fal key. Add one in Settings › Integrations.',
        action: VOICE_SETTINGS,
        panelId: waiting.panelId ?? targetPanelId(pickTarget()),
      });
      return;
    }
    begin(waiting.panelId);
  }, [affordance]);

  const start = (forPanel?: string) => {
    if (voiceRef.current.isRecording || starting.current) return;
    // A missing key is read again, so a key added since the last attempt is found.
    if (!affordance || affordance.availableModes.length === 0) {
      wantStart.current = { panelId: forPanel };
      void loadDictationHost();
      return;
    }
    begin(forPanel);
  };

  const stop = () => {
    wantStart.current = null;
    if (starting.current) releasedWhileStarting.current = true;
    else if (voiceRef.current.isRecording) void voiceRef.current.stop();
  };

  const toggle = (forPanel?: string) => (voiceRef.current.isRecording || starting.current ? stop() : start(forPanel));
  const finishAndSend = (forPanel: string) => {
    // The words have already joined the box when phase is idle: an ordinary send takes them.
    if (phase === 'idle' || targetPanelId(target.current) !== forPanel) return false;
    if (!leftTab.current) askToSend(true);
    stop();
    return true;
  };
  const dismiss = () => { setProblem(null); voice.clearError(); };
  const act = () => {
    const shown = problem;
    const action = shown?.action;
    if (!shown || !action) return;
    if (action.kind === 'voice-settings') {
      dismiss();
      requestOpenSettings({ category: 'integrations' });
      return;
    }
    if (action.kind === 'retry') {
      start(shown.panelId ?? undefined);
      return;
    }
    // The person is on their way to the system's settings: when they come back, the note offers another try.
    const after = (next: Partial<DictationProblem>) => setProblem(now => (now === shown ? { ...shown, ...next } : now));
    invoke<{ success?: boolean; error?: string } | null | undefined>('microphone:open-settings', action.page).then(
      opened => after(opened?.success === false ? { text: opened.error ?? SETTINGS_DID_NOT_OPEN, action: TRY_AGAIN } : { action: TRY_AGAIN }),
      reason => after({ text: ipcErrorMessage(reason, SETTINGS_DID_NOT_OPEN), action: TRY_AGAIN }),
    );
  };
  const actions = useRef({ toggle, dismiss, stop, act, finishAndSend });
  useEffect(() => { actions.current = { toggle, dismiss, stop, act, finishAndSend }; });

  // The mics read the recording from the store.
  useEffect(() => {
    useDictationStore.setState({
      ready: true,
      toggle: forPanel => actions.current.toggle(forPanel),
      finishAndSend: forPanel => actions.current.finishAndSend(forPanel),
      act: () => actions.current.act(),
      dismiss: () => actions.current.dismiss(),
    });
    return () => useDictationStore.setState({ ready: false, phase: 'idle', panelId: null, heard: '', hearing: '', problem: null, sending: false });
  }, []);
  useEffect(() => {
    useDictationStore.setState({
      phase,
      panelId: phase === 'idle' ? null : panelId,
      heard: voice.streamingTranscript,
      hearing: voice.interimTranscript,
      startedAt,
      problem,
      sending,
    });
  }, [phase, panelId, voice.streamingTranscript, voice.interimTranscript, startedAt, problem, sending]);

  return {
    start,
    stop,
    toggle,
    listening: voice.isRecording,
    finishing: voice.isTranscribing,
    preview: [voice.streamingTranscript, voice.interimTranscript].filter(Boolean).join(' ').trim(),
    panelId: phase === 'idle' ? null : panelId,
    problem,
    act,
    dismiss,
  };
}

function targetPanelId(target: DictationTarget | null): string | null {
  return target?.kind === 'target' ? target.target.panelId : null;
}

/**
 * The bar at the bottom of the window while dictating into a plain text field, and a short note
 * when dictation has no box to write into. A chat or terminal tab shows both in its own place.
 */
export function ListeningBar({ dictation }: { dictation: ControllerDictation }) {
  const { preview } = dictation;
  const problem = dictation.problem?.panelId ? null : dictation.problem;
  const listening = dictation.listening && !dictation.panelId;
  const finishing = dictation.finishing && !dictation.panelId;
  if (!listening && !finishing && !problem) return null;
  return (
    <div role="status" data-testid="controller-listening-bar"
      className="fixed bottom-4 left-1/2 z-modal flex max-w-[min(40rem,calc(100%-2rem))] -translate-x-1/2 items-center gap-3 rounded-lg border border-border-primary bg-surface-primary px-4 py-2 text-sm text-text-primary shadow-lg">
      {problem ? (
        <>
          <span className="text-text-secondary">{problem.text}</span>
          <DictationProblemButtons problem={problem} onAct={dictation.act} onDismiss={dictation.dismiss} actionClassName="shrink-0 underline" dismissClassName="shrink-0 text-text-tertiary" />
        </>
      ) : (
        <>
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-selected">
            <Mic className={`h-4 w-4 ${listening ? 'animate-pulse text-status-error' : 'text-text-secondary'}`} aria-hidden />
          </span>
          <span className="min-w-0 truncate">{preview || (listening ? 'Listening… stop to put the words in the box' : 'Finishing…')}</span>
        </>
      )}
    </div>
  );
}
