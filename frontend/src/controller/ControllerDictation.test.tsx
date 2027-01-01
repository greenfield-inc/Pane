// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { VoiceTranscriptionResult } from '../../../shared/types/voiceTranscription';
import { useDictationStore, type DictationTransport } from '../stores/dictationStore';
import { usePanelStore } from '../stores/panelStore';
import { DictationLayer } from './ControllerDictation';
import { registerControllerTarget } from './controllerTargets';

const MODE = { label: '', priceLabel: '', latencyLabel: '', recommended: false };

/** A microphone that hears something as soon as it is stopped. */
class FakeRecorder {
  static isTypeSupported = () => true;
  state = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['sound']) });
    this.onstop?.();
  }
}

let root: Root;
const leaveTabs: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [] }) } });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 20));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  leaveTabs.splice(0).forEach(leave => leave());
  document.body.replaceChildren();
  usePanelStore.setState({ panels: {} });
  Reflect.deleteProperty(navigator, 'mediaDevices');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** An agent's tab with its composer, and the words dictated into it. */
function agentTab(panelId: string) {
  const composer = document.body.appendChild(document.createElement('textarea'));
  composer.setAttribute('data-chat-composer', '');
  const words: string[] = [];
  const unregister = registerControllerTarget(composer, { panelId, kind: 'chat', insertText: text => { words.push(text); }, send: () => {}, sendsOnStop: () => false, jumpToBottom: () => {} });
  usePanelStore.getState().addPanel({ id: panelId, sessionId: 'pane', type: 'chat', title: panelId, state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } });
  /** Another tab is shown in its place: a chat tab is only on the page while it is on screen. */
  const leave = () => { unregister(); composer.remove(); };
  leaveTabs.push(leave);
  return { words, focus: () => composer.focus(), leave, close: () => { leave(); usePanelStore.getState().removePanel('pane', panelId); } };
}

const phase = () => useDictationStore.getState().phase;
const pressDictate = () => act(async () => useDictationStore.getState().toggle());

/** Dictation with a recording just stopped in `tab`; `read` hands over its words. */
async function stoppedRecording(tab: ReturnType<typeof agentTab>) {
  let finishReading = (_text: string): void => {};
  const reading = new Promise<VoiceTranscriptionResult>(resolve => {
    finishReading = text => resolve({ mode: 'recorded', provider: 'fal-ai/wizper', text, rawText: text, timings: { asrMs: 0, cleanupMs: 0, totalMs: 0 } });
  });
  const transport: DictationTransport = {
    affordances: async () => ({
      voiceTranscription: {
        availableModes: ['recorded'],
        defaultMode: 'recorded',
        configured: { cleanup: false, recorded: true, streaming: false, fal: true, deepgram: false, openRouter: false },
        modes: { recorded: MODE, streaming: MODE },
      },
    }),
    transcribe: () => reading,
    openStream: () => { throw new Error('Not a live recording'); },
    finalize: () => { throw new Error('Not a live recording'); },
    opensSettings: false,
  };
  await act(async () => root.render(<DictationLayer transport={transport} />));
  tab.focus();
  await pressDictate();
  expect(phase()).toBe('listening');
  await pressDictate();
  await vi.waitFor(() => expect(phase()).toBe('transcribing'));
  return {
    read: async (text: string) => {
      await act(async () => finishReading(text));
      await vi.waitFor(() => expect(phase()).toBe('idle'));
    },
  };
}

it('keeps the words for the agent they were meant for when Dictate is pressed again in another tab', async () => {
  const first = agentTab('first');
  const second = agentTab('second');
  const { read } = await stoppedRecording(first);

  second.focus();
  await pressDictate();
  expect(useDictationStore.getState().problem?.text).toContain('still finishing your last recording');
  await read('Fix the login test');

  expect(first.words).toEqual(['Fix the login test']);
  expect(second.words).toEqual([]);

  await pressDictate();
  expect(useDictationStore.getState()).toMatchObject({ phase: 'listening', panelId: 'second', problem: null });
});

it('keeps the words for a tab that was left while they were being read', async () => {
  const first = agentTab('first');
  const { read } = await stoppedRecording(first);
  first.leave();
  agentTab('second').focus();
  await read('Fix the login test');
  expect(first.words).toEqual(['Fix the login test']);
  expect(useDictationStore.getState().problem).toBeNull();
});

it('says the words were not kept when their tab was closed', async () => {
  const first = agentTab('first');
  const { read } = await stoppedRecording(first);
  first.close();
  await read('Fix the login test');
  expect(first.words).toEqual([]);
  expect(useDictationStore.getState().problem?.text).toContain('its tab closed');
});
