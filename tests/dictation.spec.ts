import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import type { NotifyCommand } from '../shared/types/notify';
import { installElectronApiMock, gotoApp } from './electronApiMock';
import { notifyFixture } from './fixtures/notifySnapshot';

// The dictation mic on desktop: in a terminal's hover toolbar, with its words on the terminal's
// bottom line, and on a chat tab's composer row, with its words in the message box. Both are
// started by the mic, the Dictate key (Ctrl+K Ctrl+V here) or Search.

/** What the mock's invoke answers: a channel's reply, whatever its shape. */
type MockReply = object | string | number | boolean | null | undefined;

interface VoiceStub {
  /** Sends a live transcript from the voice service: settled words, or words it may still change. */
  say(transcript: string, final: boolean): void;
  /** The voice service hangs up. */
  drop(): void;
  /** How many live connections were opened. */
  opened(): number;
  /** How many frames (audio and control) the window sent to the main process. */
  frames(): number;
  /** The streams the window asked the main process to close, in order. */
  closedStreams(): string[];
  /** Every microphone stream getUserMedia handed out. */
  microphones: MediaStream[];
  /** How many of them still capture: a track of theirs has not been stopped. */
  microphonesLive(): number;
  /** How many times the window asked for a Deepgram token; live dictation on a computer needs none. */
  tokensAsked(): number;
  /** The microphone from now on: it opens, or getUserMedia refuses it the way a blocked, missing or busy one does. */
  microphone: Microphone;
  /** The system settings pages Pane was asked to open, in order. */
  settingsOpened: string[];
  /** What opening a system settings page does from now on: it opens, the OS refuses, or the call itself fails. */
  settings: 'opens' | 'refused' | 'fails';
  /** What becomes of a recorded clip from now on. */
  transcribe: 'works' | 'fails';
  /** Hands over a `held` recording's words; there once the window has asked for them. */
  finish?: () => void;
  /** What was asked of this computer's microphone, in order: "access:<ask>" for a read of what the OS allows, "open" for getUserMedia. */
  asked: string[];
}

type Microphone = 'open' | 'denied' | 'missing' | 'busy';

declare global {
  interface Window { __voice: VoiceStub }
}

const now = new Date(0).toISOString();
const project = { id: 77, name: 'Dictation fixture', path: '/tmp/dictation-fixture', active: true, created_at: now, updated_at: now };
const session = {
  id: 'dictation-pane', name: 'dictation-pane', worktreePath: '/tmp/dictation-fixture/pane', prompt: '', status: 'stopped', createdAt: now, lastActivity: now,
  output: [], jsonMessages: [], isRunning: false, permissionMode: 'ignore', projectId: project.id, displayOrder: 0,
  isFavorite: false, toolType: 'none', archived: false,
};
const terminal = (id: string, title: string, position: number, customState: Record<string, boolean> = {}) => ({
  id, sessionId: session.id, type: 'terminal', title,
  state: { isActive: position === 1, hasBeenViewed: true, customState: { isInitialized: true, ...customState } },
  metadata: { createdAt: now, lastActiveAt: now, position, permanent: position === 0 },
});
// The first terminal is the Pane's bottom dock; the tabs come after it: one running an agent, one a plain shell.
const panels = [
  terminal('dictation-dock', 'Terminal', 0),
  terminal('dictation-agent', 'Agent', 1, { isCliPanel: true, isCliReady: true }),
  terminal('dictation-shell', 'Shell', 2),
];

/** What the host's cleanup pass makes of the words spoken in these tests. */
const CLEANED = 'Run the tests again and show me only the failures.';

/**
 * This machine's voice setup: which modes it has keys for, a microphone that opens (or refuses),
 * and a live voice service the test speaks through.
 */
async function installVoice(page: Page, { modes, microphone = 'open', text = CLEANED, platform = 'win32', held = false }: { modes: string[]; microphone?: Microphone; text?: string; platform?: 'win32' | 'darwin'; held?: boolean }): Promise<void> {
  await page.addInitScript(({ availableModes, mic, cleaned, os, hold }: { availableModes: string[]; mic: Microphone; cleaned: string; os: 'win32' | 'darwin'; hold: boolean }) => {
    // The renderer reads the OS from navigator.platform (frontend/src/utils/platformUtils.ts).
    Object.defineProperty(navigator, 'platform', { configurable: true, get: () => (os === 'darwin' ? 'MacIntel' : 'Win32') });
    // SAFETY: installElectronApiMock defined window.electronAPI just before, with an invoke function.
    const api = (window as typeof window & { electronAPI: { invoke(channel: string, ...args: unknown[]): Promise<MockReply> } }).electronAPI;
    const invoke = api.invoke.bind(api);
    let tokensAsked = 0;
    api.invoke = (channel, ...args) => {
      if (channel === 'remote:pwa-affordances') return Promise.resolve({ voiceTranscription: { availableModes, defaultMode: availableModes[0] ?? 'streaming' } });
      if (channel === 'voice:deepgram-token') {
        tokensAsked += 1;
        return Promise.resolve({ accessToken: 'test-token', expiresIn: 30, expiresAt: Date.now() + 30_000 });
      }
      // The host's cleanup pass: capitals and a full stop.
      if (channel === 'voice:finalize-streaming') {
        const words = { mode: 'streaming', provider: 'deepgram/nova-3', text: cleaned, rawText: 'run the tests again and show me only the failures' };
        return hold ? new Promise(resolve => { window.__voice.finish = () => resolve(words); }) : Promise.resolve(words);
      }
      if (channel === 'voice:transcribe') return window.__voice.transcribe === 'fails'
        ? Promise.reject(new Error("Error invoking remote method 'voice:transcribe': Error: The voice service is unavailable."))
        : Promise.resolve({ mode: 'recorded', provider: 'fal', text: cleaned, rawText: cleaned });
      // This computer's privacy settings refuse the microphone while it is 'denied'.
      if (channel === 'microphone:access') {
        window.__voice.asked.push(`access:${String(args[0])}`);
        return Promise.resolve({ platform: os, status: window.__voice.microphone === 'denied' ? 'denied' : 'granted' });
      }
      if (channel === 'microphone:open-settings') {
        window.__voice.settingsOpened.push(String(args[0]));
        if (window.__voice.settings === 'fails') return Promise.reject(new Error("Error invoking remote method 'microphone:open-settings': Error: the settings app is missing"));
        if (window.__voice.settings === 'refused') return Promise.resolve({ success: false, error: 'Pane could not open your system settings (no handler for ms-settings). Open them yourself, then try again.' });
        return Promise.resolve({ success: true });
      }
      return invoke(channel, ...args);
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        window.__voice.asked.push('open');
        // Chromium's own errors for each case.
        if (window.__voice.microphone === 'denied') throw new DOMException('Permission denied', 'NotAllowedError');
        if (window.__voice.microphone === 'missing') throw new DOMException('Requested device not found', 'NotFoundError');
        if (window.__voice.microphone === 'busy') throw new DOMException('Could not start audio source', 'NotReadableError');
        const context = new AudioContext();
        const oscillator = context.createOscillator();
        const destination = context.createMediaStreamDestination();
        oscillator.connect(destination);
        oscillator.start();
        window.__voice.microphones.push(destination.stream);
        return destination.stream;
      },
    });
    // The live voice service, reached through this window's stream to the main process (preload's dictationStream).
    let live: string | null = null;
    let opened = 0;
    let frames = 0;
    const closedStreams: string[] = [];
    const heard = new Set<(streamId: string, text: string) => void>();
    const hungUp = new Set<(streamId: string) => void>();
    // SAFETY: installElectronApiMock defined window.electronAPI; this adds the stream it does not have.
    (api as typeof api & { dictationStream: object }).dictationStream = {
      open: async () => {
        opened += 1;
        live = `dictation-${opened}`;
        return live;
      },
      send: () => { frames += 1; },
      close: (streamId: string) => {
        closedStreams.push(streamId);
        if (live === streamId) live = null;
      },
      onMessage: (callback: (streamId: string, text: string) => void) => { heard.add(callback); return () => heard.delete(callback); },
      onClosed: (callback: (streamId: string) => void) => { hungUp.add(callback); return () => hungUp.delete(callback); },
    };
    window.__voice = {
      say: (transcript, final) => {
        const streamId = live;
        if (streamId) heard.forEach(listener => listener(streamId, JSON.stringify({ type: 'Results', is_final: final, channel: { alternatives: [{ transcript }] } })));
      },
      drop: () => {
        const streamId = live;
        live = null;
        if (streamId) hungUp.forEach(listener => listener(streamId));
      },
      opened: () => opened,
      frames: () => frames,
      closedStreams: () => closedStreams,
      microphones: [],
      microphonesLive: () => window.__voice.microphones.filter(stream => stream.getTracks().some(track => track.readyState === 'live')).length,
      tokensAsked: () => tokensAsked,
      microphone: mic,
      settingsOpened: [],
      settings: 'opens',
      transcribe: 'works',
      asked: [],
    };
  }, { availableModes: modes, mic: microphone, cleaned: text, os: platform, hold: held });
}

async function openTerminal(page: Page, voice: Parameters<typeof installVoice>[1], preferences: Record<string, string> = {}): Promise<void> {
  await installElectronApiMock(page, {
    initialProjects: [project], initialSessions: [session], initialPanels: panels, activeProjectId: project.id,
    initialTerminalStates: Object.fromEntries(panels.map(panel => [panel.id, { scrollbackBuffer: '$ pnpm test\r\n212 passed, 3 failed\r\n$ ' }])),
    // The mock answers an unknown preference 'true', so the two dictation options are spelled out.
    initialPreferences: { controller_cheat_sheet_seen: 'true', dictation_mode: '', dictation_send_on_stop: 'false', ...preferences },
  });
  await installVoice(page, voice);
  await gotoApp(page);
  await page.getByRole('button', { name: 'Expand project Dictation fixture', exact: true }).click();
  await page.getByRole('button', { name: session.name, exact: true }).click();
  await expect(page.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
}

/** The agent tab's terminal, its mic and its bottom line. */
function agentTab(page: Page) {
  const tab = page.getByRole('tabpanel').filter({ has: page.locator('.xterm-screen') }).first();
  return { screen: tab.locator('.xterm-screen').first(), mic: tab.getByTestId('terminal-mic'), line: tab.getByTestId('terminal-dictation-line'), timer: tab.getByTestId('dictation-timer') };
}

/** What was written to a tab's terminal (the agent's unless named), in order. */
const terminalInputs = (page: Page, panelId = 'dictation-agent') => page.evaluate(id => {
  // SAFETY: installElectronApiMock puts the mock's hooks on window, and getInvokeCalls returns each call's args.
  const mock = (window as typeof window & { __paneTestElectronMock: { getInvokeCalls(channel: string): Array<{ args: unknown[] }> } }).__paneTestElectronMock;
  return mock.getInvokeCalls('terminal:input').filter(call => call.args[0] === id).map(call => String(call.args[1]));
}, panelId);

/** Ctrl+K Ctrl+V with Ctrl held down across both, as a terminal needs: there, letting go of Ctrl after K clears the screen instead. */
async function dictateKey(page: Page): Promise<void> {
  await page.keyboard.down('Control');
  await page.keyboard.press('k');
  await page.keyboard.press('v');
  await page.keyboard.up('Control');
}

test.describe('the terminal\'s mic', () => {
  test('sits in the hover toolbar, records, shows the words on the bottom line and pastes them at the prompt with no Enter', async ({ page }, testInfo) => {
    await openTerminal(page, { modes: ['streaming'] });
    const { screen, mic, line, timer } = agentTab(page);
    await screen.hover();
    await expect(mic).toHaveAccessibleName('Dictate');
    await expect(mic).toHaveAttribute('title', 'Dictate (Ctrl+K Ctrl+V)');
    await page.screenshot({ path: testInfo.outputPath('terminal-1-idle.png') });

    await mic.click();
    await expect(mic).toHaveAccessibleName('Stop dictation');
    await expect(timer).toHaveText(/^0:0\d$/);
    await expect(line).toContainText('Listening…');
    await page.evaluate(() => { window.__voice.say('run the tests again and show me', true); window.__voice.say('only the failures', false); });
    await expect(line).toContainText('run the tests again and show me only the failures');
    await expect(line).toContainText('Ctrl+K Ctrl+V');
    // The stop key stays in view with the pointer away from the terminal.
    await page.mouse.move(5, 5);
    await expect(mic).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('terminal-2-listening.png') });
    // Nothing is typed into the terminal while the words can still change.
    expect(await terminalInputs(page)).toEqual([]);

    await page.evaluate(() => window.__voice.say('only the failures', true));
    await mic.click();
    await expect(line).toContainText('Finishing…');
    await expect(mic).toHaveAccessibleName('Finishing dictation');
    await page.screenshot({ path: testInfo.outputPath('terminal-3-transcribing.png') });
    await expect.poll(() => terminalInputs(page)).toEqual(['Run the tests again and show me only the failures.']);
    await expect(line).toHaveCount(0);
    await screen.hover();
    await expect(mic).toHaveAccessibleName('Dictate');
    await page.screenshot({ path: testInfo.outputPath('terminal-4-text-at-the-prompt.png') });
  });

  test('words for an agent whose Pane has left the screen still reach its input line, as one line with no Enter', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'], text: 'Run the tests again.\nShow me only the failures.\n', held: true });
    const { screen, mic, line } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(line).toContainText('Listening…');
    await page.evaluate(() => window.__voice.say('run the tests again show me only the failures', true));
    await mic.click();
    await page.waitForFunction(() => Boolean(window.__voice.finish));
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await expect(page.locator('.xterm-screen')).toHaveCount(0);

    await page.evaluate(() => window.__voice.finish?.());
    await expect.poll(() => terminalInputs(page)).toEqual(['Run the tests again. Show me only the failures.']);
  });

  test('with no voice key shows an amber dot, and a press says which key to add and where', async ({ page }, testInfo) => {
    await openTerminal(page, { modes: [] });
    const { screen, mic, line } = agentTab(page);
    await screen.hover();
    await expect(mic).toHaveAccessibleName('Set up dictation');
    await expect(mic).toHaveAttribute('data-look', 'setup');
    await mic.click();
    await expect(line).toContainText('Dictation needs a Deepgram or fal key. Add one in Settings › Integrations.');
    await expect(line.getByRole('button', { name: 'Open Settings' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('terminal-5-no-key.png') });
    expect(await page.evaluate(() => window.__voice.opened())).toBe(0);
    await line.getByRole('button', { name: 'Dismiss' }).click();
    await expect(line).toHaveCount(0);

    // A key saved in Settings changes Pane's config; the mic notices without the window losing focus.
    await page.evaluate(async () => {
      // SAFETY: installElectronApiMock defined window.electronAPI, with an invoke function and a config API.
      const api = (window as typeof window & { electronAPI: { invoke(channel: string, ...args: unknown[]): Promise<MockReply> } }).electronAPI;
      const invoke = api.invoke.bind(api);
      api.invoke = (channel, ...args) => channel === 'remote:pwa-affordances'
        ? Promise.resolve({ voiceTranscription: { availableModes: ['recorded'], defaultMode: 'recorded' } })
        : invoke(channel, ...args);
      window.dispatchEvent(new CustomEvent('pane:open-settings', { detail: { category: 'integrations' } }));
    });
    await page.getByRole('radio', { name: /Batch recorded/ }).click();
    await page.getByRole('button', { name: 'Apply Voice Settings' }).click();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await screen.hover();
    await expect(mic).toHaveAccessibleName('Dictate');
  });

  test('a microphone the system blocks: says which toggle, opens the system\'s microphone settings, then offers another try', async ({ page }, testInfo) => {
    await openTerminal(page, { modes: ['streaming'], microphone: 'denied' });
    const { screen, mic, line } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(line).toContainText('Windows is blocking the microphone. Turn on "Microphone access" and "Let desktop apps access your microphone" in Settings › Privacy & security › Microphone, then try again.');
    await expect(mic).toHaveAccessibleName('Dictate');
    const action = line.getByTestId('dictation-problem-action');
    await expect(action).toHaveText('Open microphone settings');
    // The way out comes first; Dismiss is the second choice.
    await expect(line.getByRole('button')).toHaveText(['Open microphone settings', 'Dismiss']);
    await page.screenshot({ path: testInfo.outputPath('terminal-6-no-permission.png') });

    await action.click();
    expect(await page.evaluate(() => window.__voice.settingsOpened)).toEqual(['privacy']);
    await expect(action).toHaveText('Try again');
    await expect(line).toContainText('Windows is blocking the microphone.');
    await page.screenshot({ path: testInfo.outputPath('terminal-6b-try-again.png') });

    // Still blocked: the same note comes back, with the way to the settings again.
    await action.click();
    await expect(action).toHaveText('Open microphone settings');

    // The person turned the toggle on: the next try records.
    await page.evaluate(() => { window.__voice.microphone = 'open'; });
    await action.click();
    await expect(action).toHaveText('Try again');
    await action.click();
    await expect(mic).toHaveAccessibleName('Stop dictation');
    await expect(line).toContainText('Listening…');
    await mic.click();
  });

  test('after a blocked microphone is allowed, a press on the mic itself records', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'], microphone: 'denied' });
    const { screen, mic, line } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(line.getByTestId('dictation-problem-action')).toHaveText('Open microphone settings');
    await page.evaluate(() => { window.__voice.microphone = 'open'; });
    await screen.hover();
    await mic.click();
    await expect(mic).toHaveAccessibleName('Stop dictation');
    await mic.click();
  });

  for (const [microphone, sentence] of [
    ['missing', 'No microphone was found. Plug one in, or turn it on in your sound settings, then try again.'],
    ['busy', 'The microphone did not start. Another app may be holding it: close that app, or choose another input in your sound settings, then try again.'],
  ] as const) {
    test(`a ${microphone} microphone is not called blocked: it says so and opens the sound settings`, async ({ page }, testInfo) => {
      await openTerminal(page, { modes: ['streaming'], microphone });
      const { screen, mic, line } = agentTab(page);
      await screen.hover();
      await mic.click();
      await expect(line).toContainText(sentence);
      await expect(line).not.toContainText('blocking');
      const action = line.getByTestId('dictation-problem-action');
      await expect(action).toHaveText('Open sound settings');
      await page.screenshot({ path: testInfo.outputPath(`terminal-6-${microphone}.png`) });
      await action.click();
      expect(await page.evaluate(() => window.__voice.settingsOpened)).toEqual(['sound']);
      await expect(action).toHaveText('Try again');
      await line.getByRole('button', { name: 'Dismiss' }).click();
      await expect(line).toHaveCount(0);
    });
  }

  test('on macOS, asks the system for the microphone before the recording opens it, and a refusal leads to Privacy & Security', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'], microphone: 'denied', platform: 'darwin' });
    const { screen, mic, line } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(line).toContainText('macOS is blocking the microphone for Pane. Turn Pane on in System Settings › Privacy & Security › Microphone, then try again.');
    // The ask (true: show the system prompt if the person was never asked) comes first, then the recording, then a plain read for the note.
    expect(await page.evaluate(() => window.__voice.asked)).toEqual(['access:true', 'open', 'access:false']);
    const action = line.getByTestId('dictation-problem-action');
    await expect(action).toHaveText('Open Privacy & Security');
    await action.click();
    expect(await page.evaluate(() => window.__voice.settingsOpened)).toEqual(['privacy']);
    await expect(action).toHaveText('Try again');
  });

  test('on Windows the recording starts without asking the system first', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'] });
    const { screen, mic } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(mic).toHaveAccessibleName('Stop dictation');
    expect(await page.evaluate(() => window.__voice.asked)).toEqual(['open']);
    await mic.click();
  });

  for (const [settings, sentence] of [
    ['refused', 'Pane could not open your system settings (no handler for ms-settings). Open them yourself, then try again.'],
    ['fails', 'the settings app is missing'],
  ] as const) {
    test(`when the system settings page ${settings === 'refused' ? 'is refused by the OS' : 'cannot be asked for'}, the note says why and offers another try`, async ({ page }) => {
      await openTerminal(page, { modes: ['streaming'], microphone: 'denied' });
      await page.evaluate(how => { window.__voice.settings = how; }, settings);
      const { screen, mic, line } = agentTab(page);
      await screen.hover();
      await mic.click();
      await line.getByRole('button', { name: 'Open microphone settings' }).click();
      await expect(line).toContainText(sentence);
      await expect(line).not.toContainText('Error invoking remote method');
      await expect(line.getByRole('button')).toHaveText(['Try again', 'Dismiss']);
    });
  }

  test('a blocked microphone gets the same note in Recorded mode', async ({ page }) => {
    await openTerminal(page, { modes: ['recorded'], microphone: 'denied' });
    const { screen, mic, line } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(line).toContainText('Windows is blocking the microphone.');
    await expect(line.getByTestId('dictation-problem-action')).toHaveText('Open microphone settings');
  });

  test('in a narrow terminal the note\'s buttons drop under its text', async ({ page }, testInfo) => {
    await openTerminal(page, { modes: ['streaming'], microphone: 'denied' });
    await page.setViewportSize({ width: 760, height: 720 });
    const { screen, mic, line } = agentTab(page);
    await screen.hover();
    await mic.click();
    const action = line.getByTestId('dictation-problem-action');
    await expect(action).toBeVisible();
    const text = await line.locator('span').first().boundingBox();
    const button = await action.boundingBox();
    const whole = await line.boundingBox();
    if (!text || !button || !whole) throw new Error('The note is not drawn');
    await page.screenshot({ path: testInfo.outputPath('terminal-6d-narrow.png') });
    test.skip(whole.width > 420, `The terminal is ${Math.round(whole.width)}px wide at this window size: too wide for the note to wrap.`);
    expect(button.y).toBeGreaterThanOrEqual(text.y + text.height - 1);
    expect(text.width).toBeGreaterThan(whole.width * 0.8);
  });

  test('a refused key is known by its error code, whatever its sentence says', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'] });
    await page.evaluate(() => {
      // SAFETY: installVoice gave window.electronAPI its dictation stream.
      const stream = (window as typeof window & { electronAPI: { dictationStream: { open(): Promise<string> } } }).electronAPI.dictationStream;
      let refusals = 0;
      stream.open = () => {
        refusals += 1;
        // First a coded refusal that names neither the key nor a status; then a coded error that is not about the key but mentions one.
        return Promise.reject(new Error(refusals === 1
          ? "Error invoking remote method 'dictation-stream:open': Error [ERR_VOICE_KEY_REJECTED]: Deepgram said no."
          : "Error invoking remote method 'dictation-stream:open': Error [ERR_REMOTE_OFFLINE]: The host is offline, so its key could not be used."));
      };
    });
    const { screen, mic, line } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(line).toContainText('Deepgram said no.');
    await expect(line.getByRole('button')).toHaveText(['Open Settings', 'Dismiss']);
    await screen.hover();
    await mic.click();
    await expect(line).toContainText('The host is offline');
    await expect(line.getByRole('button')).toHaveText(['Dismiss']);
  });

  test('a voice service that refuses the key for "permissions" is not called a blocked microphone', async ({ page }, testInfo) => {
    await openTerminal(page, { modes: ['streaming'] });
    await page.evaluate(() => {
      // SAFETY: installVoice gave window.electronAPI its dictation stream.
      const stream = (window as typeof window & { electronAPI: { dictationStream: { open(): Promise<string> } } }).electronAPI.dictationStream;
      // What Electron hands back when a voice stream passes on a refusal that speaks of permissions (main/src/ipc/dictationStream.ts).
      stream.open = () => Promise.reject(new Error("Error invoking remote method 'dictation-stream:open': Error [ERR_VOICE_KEY_REJECTED]: Deepgram rejected the key saved on this computer (HTTP 403: Insufficient permissions.). Fix it in Pane on this computer: Settings › Integrations › Voice transcription. Nothing was recorded."));
    });
    const { screen, mic, line } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(line).toContainText('Deepgram rejected the key saved on this computer (HTTP 403: Insufficient permissions.).');
    await expect(line).toContainText('Nothing was recorded.');
    await expect(line).not.toContainText('microphone');
    await expect(line.getByTestId('dictation-problem-action')).toHaveText('Open Settings');
    expect(await page.evaluate(() => window.__voice.settingsOpened)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('terminal-6c-key-refused.png') });
  });

  test('a live start that fails releases the microphone, and the stream when it had opened', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'] });
    const { screen, mic, line } = agentTab(page);
    // The stream does not open (a refused key, no answer, the shown computer offline): the microphone had opened first.
    await page.evaluate(() => {
      // SAFETY: installVoice gave window.electronAPI its dictation stream.
      const stream = (window as typeof window & { electronAPI: { dictationStream: { open(): Promise<string> } } }).electronAPI.dictationStream;
      const open = stream.open.bind(stream);
      let refused = false;
      stream.open = () => {
        if (refused) return open();
        refused = true;
        return Promise.reject(new Error("Error invoking remote method 'dictation-stream:open': Error [ERR_VOICE_UPSTREAM]: Deepgram did not answer within 8 seconds, so live dictation did not start. Nothing was recorded."));
      };
    });
    await screen.hover();
    await mic.click();
    await expect(line).toContainText('Deepgram did not answer');
    expect(await page.evaluate(() => [window.__voice.microphones.length, window.__voice.microphonesLive(), window.__voice.closedStreams()])).toEqual([1, 0, []]);

    // The stream opens, then the recorder will not start: the stream is closed in the main process too.
    await page.evaluate(() => {
      const Recorder = window.MediaRecorder;
      window.MediaRecorder = new Proxy(Recorder, {
        construct: () => {
          window.MediaRecorder = Recorder;
          throw new DOMException('The recorder could not start', 'NotSupportedError');
        },
      });
    });
    await screen.hover();
    await mic.click();
    await expect(line).toContainText('The recorder could not start');
    expect(await page.evaluate(() => [window.__voice.microphones.length, window.__voice.microphonesLive(), window.__voice.closedStreams()])).toEqual([2, 0, ['dictation-1']]);

    // And the next start records as usual.
    await screen.hover();
    await mic.click();
    await expect(mic).toHaveAccessibleName('Stop dictation');
    expect(await page.evaluate(() => window.__voice.microphonesLive())).toBe(1);
  });

  test('live dictation streams through the computer: the window sends its audio to the main process and asks for no token', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'] });
    const { screen, mic } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(mic).toHaveAccessibleName('Stop dictation');
    // The recorder hands over a chunk of audio every quarter second.
    await expect.poll(() => page.evaluate(() => window.__voice.frames())).toBeGreaterThan(0);
    await page.evaluate(() => window.__voice.say('run the tests again and show me only the failures', true));
    await mic.click();
    await expect.poll(() => terminalInputs(page)).toEqual(['Run the tests again and show me only the failures.']);
    expect(await page.evaluate(() => [window.__voice.opened(), window.__voice.tokensAsked()])).toEqual([1, 0]);
  });

  test('keeps the words heard when the voice connection drops, and says so', async ({ page }, testInfo) => {
    await openTerminal(page, { modes: ['streaming'] });
    const { screen, mic, line } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(mic).toHaveAccessibleName('Stop dictation');
    await page.evaluate(() => { window.__voice.say('run the tests again', true); window.__voice.drop(); });
    await expect(line).toContainText('The voice connection dropped. Kept what was heard.');
    await expect.poll(() => terminalInputs(page)).toEqual(['Run the tests again and show me only the failures.']);
    await page.screenshot({ path: testInfo.outputPath('terminal-7-error.png') });
  });

  test('a refused key is said in the service\'s own words, with the way to Settings, and Dismiss leaves typing in the terminal', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'] });
    await page.evaluate(() => {
      // SAFETY: installVoice gave window.electronAPI its dictation stream.
      const stream = (window as typeof window & { electronAPI: { dictationStream: { open(): Promise<string> } } }).electronAPI.dictationStream;
      // What Electron hands back when the computer's voice service refuses the key, in words without a code.
      stream.open = () => Promise.reject(new Error("Error invoking remote method 'dictation-stream:open': Error: Deepgram refused the key (401)."));
    });
    const { screen, mic, line } = agentTab(page);
    await screen.click();
    await screen.hover();
    await mic.click();
    await expect(line).toContainText('Deepgram refused the key (401).');
    await expect(line).not.toContainText('Error invoking remote method');
    await expect(line.getByRole('button', { name: 'Open Settings' })).toBeVisible();
    await line.getByRole('button', { name: 'Dismiss' }).click();
    await expect(line).toHaveCount(0);
    await page.keyboard.type('ls');
    await expect.poll(async () => (await terminalInputs(page)).join('')).toBe('ls');
  });

  test('the Dictate key starts and stops it from inside the terminal', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'] });
    const { screen, mic, line } = agentTab(page);
    await screen.click();
    await dictateKey(page);
    await expect(mic).toHaveAccessibleName('Stop dictation');
    await page.evaluate(() => window.__voice.say('run the tests again', true));
    await expect(line).toContainText('run the tests again');
    await dictateKey(page);
    await expect.poll(() => terminalInputs(page)).toEqual(['Run the tests again and show me only the failures.']);
  });

  test('Search lists Dictate with its key, and running it from there records into the terminal', async ({ page }, testInfo) => {
    await openTerminal(page, { modes: ['streaming'] });
    const { screen, mic } = agentTab(page);
    await screen.click();
    await page.keyboard.press('Control+Shift+p');
    const search = page.getByRole('combobox', { name: 'Search', exact: true });
    await search.fill('dictate');
    const command = page.getByRole('option', { name: /Dictate \(start or stop\)/ });
    await expect(command).toContainText('Ctrl+K Ctrl+V');
    await page.screenshot({ path: testInfo.outputPath('search-dictate.png') });
    await command.click();
    await expect(mic).toHaveAccessibleName('Stop dictation');
    await mic.click();
  });

  test('"Send when I stop" follows the text with Enter', async ({ page }, testInfo) => {
    await openTerminal(page, { modes: ['streaming'] });
    const { screen, mic } = agentTab(page);
    await screen.hover();
    await mic.click({ button: 'right' });
    const options = page.getByRole('menu', { name: 'Dictation options' });
    await expect(options.getByRole('menuitemradio', { name: /Live/ })).toHaveAttribute('aria-checked', 'true');
    await expect(options.getByRole('menuitemradio', { name: /Recorded/ })).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath('options.png') });
    await page.getByRole('switch', { name: 'Send when I stop' }).click();
    await page.keyboard.press('Escape');

    await screen.hover();
    await mic.click();
    await expect(mic).toHaveAccessibleName('Stop dictation');
    await page.evaluate(() => window.__voice.say('run the tests again', true));
    await mic.click();
    await expect.poll(() => terminalInputs(page)).toEqual(['Run the tests again and show me only the failures.', '\r']);
  });

  test('pastes a transcript with line breaks as one line, so a shell never runs its second line', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'], text: 'git status\nrm -rf build\r\n\r\nthen push' });
    const { screen, mic } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(mic).toHaveAccessibleName('Stop dictation');
    await page.evaluate(() => window.__voice.say('git status', true));
    await mic.click();
    await expect.poll(() => terminalInputs(page)).toEqual(['git status rm -rf build then push']);
  });

  test('"Send when I stop" never presses Enter in a plain shell', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'] }, { dictation_send_on_stop: 'true' });
    await page.getByRole('tab', { name: 'Shell' }).click();
    const { screen, mic, line } = agentTab(page);
    await screen.hover();
    await mic.click();
    await expect(mic).toHaveAccessibleName('Stop dictation');
    await page.evaluate(() => window.__voice.say('run the tests again', true));
    await mic.click();
    await expect.poll(() => terminalInputs(page, 'dictation-shell')).toEqual([CLEANED]);
    await expect(line).toHaveCount(0);
    // Long enough for the Enter that follows a paste into an agent's terminal.
    await page.waitForTimeout(500);
    expect(await terminalInputs(page, 'dictation-shell')).toEqual([CLEANED]);
  });

  test('stops when its tab goes behind another: the words wait at its prompt, unsent, with a line saying why', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming'] }, { dictation_send_on_stop: 'true' });
    const agent = agentTab(page);
    await agent.screen.hover();
    await agent.mic.click();
    await expect(agent.mic).toHaveAccessibleName('Stop dictation');
    await page.evaluate(() => window.__voice.say('run the tests again', true));

    await page.getByRole('tab', { name: 'Shell' }).click();
    // The words went to the tab that was recording, with no Enter although "Send when I stop" is on.
    await expect.poll(() => terminalInputs(page)).toEqual([CLEANED]);
    // The tab now in view can record at once, and nothing reached it.
    const shell = agentTab(page);
    await shell.screen.hover();
    await expect(shell.mic).toHaveAccessibleName('Dictate');
    await expect(shell.mic).toBeEnabled();
    await expect(shell.line).toHaveCount(0);
    await expect(page.getByTestId('controller-listening-bar')).toHaveCount(0);
    expect(await terminalInputs(page, 'dictation-shell')).toEqual([]);

    await page.getByRole('tab', { name: 'Agent' }).click();
    await expect(agentTab(page).line).toContainText('Dictation stopped when you left this tab. The words it heard are here, not sent.');
    await page.waitForTimeout(500);
    expect(await terminalInputs(page)).toEqual([CLEANED]);
  });

  test('after the options menu closes, typing goes to the terminal again', async ({ page }) => {
    await openTerminal(page, { modes: ['streaming', 'recorded'] });
    const { screen, mic } = agentTab(page);
    await screen.click();
    await screen.hover();
    await mic.click({ button: 'right' });
    const options = page.getByRole('menu', { name: 'Dictation options' });
    await expect(options).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(options).toHaveCount(0);
    await page.keyboard.type('ls');
    await expect.poll(async () => (await terminalInputs(page)).join('')).toBe('ls');

    await screen.hover();
    await mic.click({ button: 'right' });
    await options.getByRole('menuitemradio', { name: /Recorded/ }).click();
    await expect(options).toHaveCount(0);
    await page.keyboard.type(' -a');
    await expect.poll(async () => (await terminalInputs(page)).join('')).toBe('ls -a');
    // Space went to the shell; it did not press the mic.
    await expect(mic).toHaveAccessibleName('Dictate');
  });
});

// The chat tab's composer, in a column of its own (tests/fixtures/chat-tab-composer.tsx) with the
// recording set to one state.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');

async function openComposer(page: Page, query: string): Promise<void> {
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto(`/chat-tab-composer.html?theme=dark&labels=opus&mode=acceptEdits&conversation=1&${query}`);
  await expect(page.getByRole('button', { name: /^((Send|Queue) message|Stop agent turn)$/ })).toBeVisible();
}

const calls = (page: Page) => page.evaluate(() => window.qaCalls);
/** The box's mic, whichever look it has. While it records, ✕ and ✓ stand in its place. */
const chatMic = (page: Page) => page.getByTestId(/^(chat|dictation)-mic$/);
const keep = (page: Page) => page.getByRole('button', { name: 'Put the words in the box' });

test.describe('the chat composer\'s mic', () => {
  test('sits under the text, left of send, and starts dictation into this chat', async ({ page }, testInfo) => {
    await openComposer(page, 'width=640&dictation=key');
    const mic = chatMic(page);
    await expect(mic).toHaveAccessibleName('Dictate');
    const input = await page.getByRole('textbox', { name: /^Message / }).boundingBox();
    const send = await page.getByRole('button', { name: 'Send message' }).boundingBox();
    const micBox = await mic.boundingBox();
    if (!input || !send || !micBox) throw new Error('The composer row is missing a control');
    expect(micBox.y).toBeGreaterThanOrEqual(input.y + input.height);
    expect(micBox.x + micBox.width).toBeLessThanOrEqual(send.x);
    await page.locator('.chat-composer').screenshot({ path: testInfo.outputPath('chat-1-idle.png') });
    await mic.click();
    expect(await calls(page)).toEqual(['dictate:composer']);
  });

  test('shows the words heard so far dimmed in the box after the draft, with ✕, ✓ and the time', async ({ page }, testInfo) => {
    await openComposer(page, 'width=640&dictation=key');
    const input = page.getByRole('textbox', { name: /^Message / });
    await input.fill('Before you push:');
    await page.evaluate(() => window.qaDictation('listening'));
    const preview = page.getByTestId('chat-dictation-preview');
    await expect(preview).toHaveText('Before you push: run the tests again and show me only the failures');
    await expect(chatMic(page)).toHaveCount(0);
    await expect(keep(page)).toBeVisible();
    await expect(page.getByTestId('dictation-timer')).toHaveText(/^0:0[7-9]$/);
    // The draft is untouched and can't be edited until the words land.
    await expect(input).toHaveValue('Before you push:');
    await expect(input).toHaveAttribute('readonly', '');
    await page.locator('.chat-composer').screenshot({ path: testInfo.outputPath('chat-2-listening.png') });

    // Esc ends the recording.
    await input.focus();
    await page.keyboard.press('Escape');
    expect(await calls(page)).toEqual(['dictate:composer']);

    await page.evaluate(() => window.qaDictation('finishing'));
    await expect(page.getByRole('status', { name: 'Finishing dictation' })).toBeVisible();
    await expect(preview).toBeVisible();
    await page.locator('.chat-composer').screenshot({ path: testInfo.outputPath('chat-3-transcribing.png') });

    await page.evaluate(() => window.qaDictation('key'));
    await expect(preview).toHaveCount(0);
    await expect(input).not.toHaveAttribute('readonly', '');
  });

  test('with no voice key is the plain mic with an amber dot, and opens Settings › Integrations', async ({ page }, testInfo) => {
    await openComposer(page, 'width=760&dictation=no-key');
    const setup = page.getByRole('button', { name: 'Set up dictation', exact: true });
    await expect(setup).toBeVisible();
    await expect(setup).toHaveText('');
    await expect(setup.locator('.chat-dictation-dot')).toBeVisible();
    await setup.hover();
    await expect(page.getByRole('tooltip')).toHaveText('Dictation needs a Deepgram or fal key. Add one in Settings › Integrations.');
    await page.locator('.chat-composer').screenshot({ path: testInfo.outputPath('chat-5-no-key.png') });
    const opened = page.evaluate(() => new Promise<string>(resolve => {
      // SAFETY: requestOpenSettings dispatches this event with the settings target as its detail.
      window.addEventListener('pane:open-settings', event => resolve(JSON.stringify((event as CustomEvent<object>).detail)), { once: true });
    }));
    await setup.click();
    expect(await opened).toBe('{"category":"integrations"}');
    expect(await calls(page)).toEqual([]);
  });

  test('says why dictation stopped on a line above the box, until dismissed', async ({ page }, testInfo) => {
    await openComposer(page, 'width=640&dictation=error');
    const note = page.getByTestId('chat-dictation-note');
    await expect(note).toContainText('The voice connection dropped. Kept what was heard.');
    const composer = await page.locator('.chat-composer').boundingBox();
    const noteBox = await note.boundingBox();
    if (!composer || !noteBox) throw new Error('The note or the composer is missing');
    expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(composer.y + 1);
    await page.locator('.chat-composer-footer').screenshot({ path: testInfo.outputPath('chat-4-error.png') });
    await page.evaluate(() => window.qaDictation('no-permission'));
    await expect(note).toContainText('Windows is blocking the microphone. Turn on "Microphone access" and "Let desktop apps access your microphone" in Settings › Privacy & security › Microphone, then try again.');
    await expect(note.getByRole('button')).toHaveText(['Open microphone settings', 'Dismiss']);
    await page.locator('.chat-composer-footer').screenshot({ path: testInfo.outputPath('chat-6-no-permission.png') });
    await note.getByRole('button', { name: 'Open microphone settings' }).click();
    expect(await calls(page)).toEqual(['act']);
    await page.evaluate(() => window.qaDictation('try-again'));
    await expect(note.getByRole('button')).toHaveText(['Try again', 'Dismiss']);
    await page.locator('.chat-composer-footer').screenshot({ path: testInfo.outputPath('chat-6b-try-again.png') });
    await note.getByRole('button', { name: 'Dismiss' }).click();
    await expect(note).toHaveCount(0);
  });

  for (const width of [340, 640]) {
    test(`the blocked-microphone note and its buttons stay inside a ${width}px column`, async ({ page }, testInfo) => {
      await openComposer(page, `width=${width}&dictation=no-permission`);
      const note = page.getByTestId('chat-dictation-note');
      const column = await page.locator('.chat-composer').boundingBox();
      if (!column) throw new Error('No composer');
      for (const button of await note.getByRole('button').all()) {
        const box = await button.boundingBox();
        if (!box) throw new Error('A button of the note is not drawn');
        expect(box.x).toBeGreaterThanOrEqual(column.x);
        expect(box.x + box.width).toBeLessThanOrEqual(column.x + column.width + 0.5);
      }
      await page.locator('.chat-composer-footer').screenshot({ path: testInfo.outputPath(`chat-6-no-permission-${width}.png`) });
    });
  }

  test('is dimmed and takes no press while another tab records or the voice setup is still loading', async ({ page }) => {
    await openComposer(page, 'width=640&dictation=elsewhere');
    await expect(chatMic(page)).toBeDisabled();
    await page.evaluate(() => window.qaDictation('loading'));
    await expect(chatMic(page)).toBeDisabled();
  });

  test('Hide in its options takes the mic with no voice key away on this device, and the mic comes back once there is a voice key', async ({ page }) => {
    await openComposer(page, 'width=760&dictation=no-key');
    await chatMic(page).click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Hide on this device/ }).click();
    await expect(chatMic(page)).toHaveCount(0);
    // Focus goes to the box, not to nothing.
    await expect(page.getByRole('textbox', { name: /^Message / })).toBeFocused();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
    await expect(chatMic(page)).toHaveCount(0);
    await page.evaluate(() => window.qaDictation('key'));
    await expect(chatMic(page)).toHaveAccessibleName('Dictate');
  });

  for (const [width, size] of [[320, 44], [390, 44], [520, 30], [760, 30]]) {
    test(`with no voice key a ${width}px column has the plain mic with a dot, which opens setup`, async ({ page }) => {
      await openComposer(page, `width=${width}&dictation=no-key`);
      const mic = chatMic(page);
      await expect(mic).toHaveAccessibleName('Set up dictation');
      await expect(mic.locator('.chat-dictation-dot')).toBeVisible();
      const box = await mic.boundingBox();
      expect([box?.width, box?.height]).toEqual([size, size]);
      const opened = page.evaluate(() => new Promise<boolean>(resolve => window.addEventListener('pane:open-settings', () => resolve(true), { once: true })));
      await mic.click();
      expect(await opened).toBe(true);
    });
  }

  test('draws no mic where no dictation layer runs', async ({ page }) => {
    await openComposer(page, 'width=640');
    await expect(chatMic(page)).toHaveCount(0);
  });

  for (const state of ['key', 'no-key', 'listening', 'finishing']) for (const width of [300, 360, 440, 520, 640]) {
    test(`the row stays inside a ${width}px column and nothing overlaps (${state})`, async ({ page }) => {
      await openComposer(page, `width=${width}&dictation=${state}`);
      const composer = await page.locator('.chat-composer').boundingBox();
      if (!composer) throw new Error('No composer');
      const controls = await page.locator('.chat-composer-actions').evaluate(row => [...row.querySelectorAll('button, [role=img], [role=status], [data-testid=dictation-timer]')].flatMap(element => {
        const rect = element.getBoundingClientRect();
        return rect.width && rect.height ? [{ name: element.getAttribute('aria-label') ?? element.textContent ?? '', x: rect.x, width: rect.width }] : [];
      }));
      expect(controls.map(control => control.name)).toContain('Send message');
      for (const control of controls) {
        expect(control.x, `${control.name} starts inside`).toBeGreaterThanOrEqual(composer.x);
        expect(control.x + control.width, `${control.name} ends inside`).toBeLessThanOrEqual(composer.x + composer.width + 0.5);
      }
      for (const [index, a] of controls.entries()) for (const b of controls.slice(index + 1)) {
        expect(a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5, `${a.name} and ${b.name} do not overlap`).toBe(true);
      }
    });
  }
});

/** The chat tab's composer with the desktop's own dictation layer over it: the mic records for real. */
async function openRecordingComposer(page: Page, preferences: Record<string, string> = {}, { microphone = 'open', modes = ['streaming'], query = '' }: { microphone?: Microphone; modes?: string[]; query?: string } = {}): Promise<void> {
  await installElectronApiMock(page, { initialPreferences: { dictation_mode: '', dictation_send_on_stop: 'false', controller_cheat_sheet_seen: 'true', ...preferences } });
  await installVoice(page, { modes, microphone });
  await openComposer(page, `width=640&dictation=real${query}`);
}

/** One pixel, pasted into the message box as a screenshot would be. */
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function pasteImage(page: Page): Promise<void> {
  await page.getByRole('textbox', { name: /^Message / }).evaluate((input, data) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([Uint8Array.from(atob(data), character => character.charCodeAt(0))], 'screenshot.png', { type: 'image/png' }));
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, PIXEL);
  await expect(page.locator('.chat-attachment')).toContainText('screenshot.png');
}

const sentTexts = (page: Page) => page.evaluate(() => window.qaSent.map(request => request.text));

test.describe('recording into a chat', () => {
  test('puts the cleaned-up words after the draft and leaves them to review', async ({ page }) => {
    await openRecordingComposer(page);
    const input = page.getByRole('textbox', { name: /^Message / });
    const mic = chatMic(page);
    await input.fill('Before you push:');
    await mic.click();
    await expect(keep(page)).toBeVisible();
    await page.evaluate(() => window.__voice.say('run the tests again', true));
    await expect(page.getByTestId('chat-dictation-preview')).toHaveText('Before you push: run the tests again');
    await keep(page).click();
    await expect(input).toHaveValue('Before you push: ' + CLEANED);
    await expect(mic).toHaveAccessibleName('Dictate');
    expect(await sentTexts(page)).toEqual([]);
    // Typing carries on in the box: the mic never took focus.
    await page.keyboard.type(' Thanks.');
    await expect(input).toHaveValue('Before you push: ' + CLEANED + ' Thanks.');
  });

  test('"Send when I stop" sends the message as soon as the words are in', async ({ page }) => {
    await openRecordingComposer(page, { dictation_send_on_stop: 'true' });
    const mic = chatMic(page);
    await mic.click();
    const stop = page.getByRole('button', { name: 'Stop and send' });
    await expect(stop).toBeVisible();
    await page.evaluate(() => window.__voice.say('run the tests again', true));
    await stop.click();
    await expect.poll(() => sentTexts(page)).toEqual([CLEANED]);
    await expect(page.getByRole('textbox', { name: /^Message / })).toHaveValue('');
  });

  test('a blocked microphone leads to the system\'s settings and back: the note offers Try again, and it records', async ({ page }) => {
    await openRecordingComposer(page, {}, { microphone: 'denied' });
    const input = page.getByRole('textbox', { name: /^Message / });
    const mic = chatMic(page);
    const note = page.getByTestId('chat-dictation-note');
    await input.fill('Before you push:');
    await mic.click();
    await expect(note).toContainText('Windows is blocking the microphone.');
    await note.getByRole('button', { name: 'Open microphone settings' }).click();
    expect(await page.evaluate(() => window.__voice.settingsOpened)).toEqual(['privacy']);
    await expect(note.getByRole('button')).toHaveText(['Try again', 'Dismiss']);

    await page.evaluate(() => { window.__voice.microphone = 'open'; });
    await note.getByRole('button', { name: 'Try again' }).click();
    await expect(keep(page)).toBeVisible();
    await expect(note).toHaveCount(0);
    await page.evaluate(() => window.__voice.say('run the tests again', true));
    await keep(page).click();
    await expect(input).toHaveValue('Before you push: ' + CLEANED);
  });

  test('✕ throws the words away and leaves the draft as it was', async ({ page }) => {
    await openRecordingComposer(page);
    const input = page.getByRole('textbox', { name: /^Message / });
    await input.fill('Before you push:');
    await chatMic(page).click();
    await expect(keep(page)).toBeVisible();
    await page.evaluate(() => window.__voice.say('run the tests again', true));
    await expect(page.getByTestId('chat-dictation-preview')).toContainText('run the tests again');
    await page.getByRole('button', { name: 'Throw the words away' }).click();
    await expect(chatMic(page)).toHaveAccessibleName('Dictate');
    await expect(page.getByTestId('chat-dictation-preview')).toHaveCount(0);
    await expect(input).toHaveValue('Before you push:');
    expect(await page.evaluate(() => window.__voice.microphonesLive())).toBe(0);
    expect(await sentTexts(page)).toEqual([]);
  });

  test('after the options menu closes, typing goes to the message box again', async ({ page }) => {
    await openRecordingComposer(page);
    const input = page.getByRole('textbox', { name: /^Message / });
    await input.click();
    await chatMic(page).click({ button: 'right' });
    const options = page.getByRole('menu', { name: 'Dictation options' });
    await expect(options).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(options).toHaveCount(0);
    await page.keyboard.type('still typing');
    await expect(input).toHaveValue('still typing');
  });
});

test.describe('Send while dictating', () => {
  const draft = 'Before you push:';
  const pixel = [{ mimeType: 'image/png', data: PIXEL }];
  const sent = (page: Page) => page.evaluate(() => window.qaSent.map(({ text, images, now: ahead }) => ({ text, images, ahead: !!ahead })));

  /** Y on a controller, connected for this one press. */
  const pressY = async (page: Page) => {
    await page.evaluate(() => {
      let down = false;
      const pad = () => ({
        id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', index: 0, connected: true, mapping: 'standard', timestamp: performance.now(),
        buttons: Array.from({ length: 17 }, (_, index) => ({ pressed: down && index === 3, touched: down && index === 3, value: down && index === 3 ? 1 : 0 })), axes: [0, 0, 0, 0],
      });
      Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad()] });
      const event = new Event('gamepadconnected');
      Object.defineProperty(event, 'gamepad', { value: pad() });
      window.dispatchEvent(event);
      setTimeout(() => { down = true; }, 60);
      setTimeout(() => { down = false; }, 160);
    });
  };

  const presses = [
    { name: 'the Send button, transcribing', query: '', stopFirst: true, ahead: false, press: (page: Page) => page.getByRole('button', { name: 'Send message' }).click() },
    { name: 'the Send button, still listening', query: '', stopFirst: false, ahead: false, press: (page: Page) => page.getByRole('button', { name: 'Send message' }).click() },
    { name: 'Enter', query: '', stopFirst: true, ahead: false, press: (page: Page) => page.keyboard.press('Enter') },
    { name: 'the Queue button, while the agent works', query: '&working=1', stopFirst: true, ahead: false, press: (page: Page) => page.getByRole('button', { name: 'Queue message' }).click() },
    { name: 'Ctrl+Enter, while the agent works', query: '&working=1', stopFirst: true, ahead: true, press: (page: Page) => page.keyboard.press('Control+Enter') },
    { name: 'Y on a controller', query: '', stopFirst: false, ahead: false, press: pressY },
  ];
  for (const { name, query, stopFirst, ahead, press } of presses) {
    test(`${name}: the words, the typed text and the image go as one message`, async ({ page }) => {
      await openRecordingComposer(page, {}, { query });
      const input = page.getByRole('textbox', { name: /^Message / });
      const mic = chatMic(page);
      await input.fill(draft);
      await pasteImage(page);
      await mic.click();
      await expect(keep(page)).toBeVisible();
      await page.evaluate(() => window.__voice.say('run the tests again', true));
      if (stopFirst) await keep(page).click();
      await press(page);
      // The wait shows, and a second press adds nothing to it.
      await expect(page.getByRole('button', { name: 'Sending once your words are ready' })).toBeVisible();
      await page.keyboard.press('Enter');
      await expect.poll(() => sent(page)).toEqual([{ text: `${draft} ${CLEANED}`, images: pixel, ahead }]);
      await expect(input).toHaveValue('');
      await expect(page.locator('.chat-attachment')).toHaveCount(0);
      await expect(mic).toHaveAccessibleName('Dictate');
      expect(await sent(page)).toHaveLength(1);
    });
  }

  test('with an empty box, Send works while the words are on their way', async ({ page }) => {
    await openRecordingComposer(page);
    const mic = chatMic(page);
    await mic.click();
    await expect(keep(page)).toBeVisible();
    await page.evaluate(() => window.__voice.say('run the tests again', true));
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect.poll(() => sentTexts(page)).toEqual([CLEANED]);
  });

  for (const { name, modes, transcribe, reason } of [
    { name: 'transcription fails', modes: ['recorded'], transcribe: 'fails' as const, reason: 'The voice service is unavailable.' },
    { name: 'no words are heard', modes: ['streaming'], transcribe: 'works' as const, reason: 'No words were heard, so nothing was sent.' },
  ]) {
    test(`${name}: nothing is sent, the box keeps the text and the image, and the reason shows`, async ({ page }) => {
      await openRecordingComposer(page, {}, { modes });
      await page.evaluate(next => { window.__voice.transcribe = next; }, transcribe);
      const input = page.getByRole('textbox', { name: /^Message / });
      const mic = chatMic(page);
      await input.fill(draft);
      await pasteImage(page);
      await mic.click();
      await expect(keep(page)).toBeVisible();
      await page.getByRole('button', { name: 'Send message' }).click();
      await expect(page.getByTestId('chat-dictation-note')).toContainText(reason);
      await expect(input).toHaveValue(draft);
      await expect(page.locator('.chat-attachment')).toContainText('screenshot.png');
      expect(await sent(page)).toEqual([]);
      // The wait is over: Send works again, with what is in the box.
      await page.getByRole('button', { name: 'Send message' }).click();
      await expect.poll(() => sent(page)).toEqual([{ text: draft, images: pixel, ahead: false }]);
    });
  }

  test('leaving the tab cancels the wait: the words stay in the box, unsent', async ({ page }) => {
    await openRecordingComposer(page);
    const input = page.getByRole('textbox', { name: /^Message / });
    const mic = chatMic(page);
    await mic.click();
    await expect(keep(page)).toBeVisible();
    await page.evaluate(() => window.__voice.say('run the tests again', true));
    await page.getByRole('button', { name: 'Send message' }).click();
    const column = page.getByTestId('column');
    // Behind another tab, then back before the words arrive.
    await column.evaluate(element => { element.style.display = 'none'; });
    await page.waitForTimeout(400);
    await column.evaluate(element => { element.style.display = ''; });
    await expect(input).toHaveValue(CLEANED);
    await expect(page.getByTestId('chat-dictation-note')).toContainText('not sent');
    await expect(mic).toHaveAccessibleName('Dictate');
    expect(await sent(page)).toEqual([]);
  });
});

test.describe('An approval that is being dictated', () => {
  async function openCard(page: Page) {
    const snapshot = notifyFixture();
    const choices = [{ label: 'Keep Redis', recommended: true }, { label: 'Change the store' }];
    await installElectronApiMock(page, {
      initialProjects: [project], initialSessions: [session], initialPanels: panels,
      initialPreferences: { controller_cheat_sheet_seen: 'true', dictation_mode: '', dictation_send_on_stop: 'false' },
      notifySnapshot: { ...snapshot, items: snapshot.items.map(item => (item.id === 'q-options' ? { ...item, choices } : item)) },
    });
    await installVoice(page, { modes: ['streaming'] });
    await page.addInitScript(() => {
      // SAFETY: installElectronApiMock and installVoice defined electronAPI and its invoke just before.
      const held = window as typeof window & { electronAPI: { invoke(channel: string, ...args: unknown[]): Promise<MockReply> }; finishWords?: () => void };
      const invoke = held.electronAPI.invoke.bind(held.electronAPI);
      held.electronAPI.invoke = async (channel, ...args) => {
        if (channel === 'voice:finalize-streaming') await new Promise<void>(resolve => { held.finishWords = resolve; });
        return invoke(channel, ...args);
      };
    });
    await gotoApp(page);
    await page.getByTestId('approvals-nav').click();
    return page.getByTestId('approval-column');
  }
  // SAFETY: installElectronApiMock installs this test-only control on the page.
  const commands = (page: Page) => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getNotifyCommands(): NotifyCommand[] } }).__paneTestElectronMock.getNotifyCommands());
  // SAFETY: finishWords is set by openCard above once the words are being read.
  const finishWords = (page: Page) => page.evaluate(() => (window as typeof window & { finishWords?: () => void }).finishWords?.());

  test('⌘↩ on the picked option waits for the words in the reply box, and sends once with them', async ({ page }) => {
    const column = await openCard(page);
    await column.getByRole('radio', { name: /Keep Redis/ }).click();
    await column.getByTestId('approval-composer').getByRole('button', { name: /^Dictate/ }).click();
    await expect(column.getByTestId('dictation-recording')).toBeVisible();
    await page.evaluate(() => window.__voice.say('run the tests again', true));
    await column.getByRole('radio', { name: /Keep Redis/ }).focus();
    // installVoice makes the renderer read Windows, so the send key is Ctrl+↩.
    await page.keyboard.press('Control+Enter');
    await page.waitForFunction(() => 'finishWords' in window);
    expect(await commands(page)).toEqual([]);
    await finishWords(page);
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-options', answer: { picks: ['Keep Redis'], text: CLEANED }, version: 1 }]);
  });
});
