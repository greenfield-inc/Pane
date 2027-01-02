import { requestRecordingPermissionsAsync, setAudioModeAsync, type AudioStreamBuffer } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';

import type {
  VoiceStreamingFinalizeRequest,
  VoiceTranscriptionMode,
  VoiceTranscriptionRequest,
  VoiceTranscriptionResult,
} from '@shared/types/voiceTranscription';
import type { RemoteDaemonClient } from '@shared/remoteClient';
import { NATIVE_APP_WEBSOCKET_ORIGIN } from '@shared/types/remoteDaemon';
import { pickDictationMode, type DictationPhase } from '@shared/voice/dictationMic';

import { invokeChannel, useDaemon } from '@/daemon';
import { machineSocketBase } from '@/daemon/direct/checkedAddress';

import { useAffordances } from '../hosts/hostSettings';

import { useDictationOwner, useDictationPreferences } from './dictationPreferences';
import { MIC_PERMISSION_MESSAGE, canStartDictation, recordingElsewhere, releasedOwner, shouldSendOnStop } from './dictationRules';
import { LiveTranscript, voiceStreamUrl, wavStreamHeader } from './liveTranscript';
import { MAX_RECORDING_MS, SilenceWatch, pcmLevelDbfs, recordingClock } from './recordingLimits';
import type { VoiceAudioObjects } from './VoiceAudio';

const OPEN_TIMEOUT_MS = 8_000;
const KEEPALIVE_MS = 5_000;
/** Time for Deepgram to return the last words after `Finalize`. */
const FINALIZE_WAIT_MS = 800;
const CONFIRM_POLL_MS = 100;
/** How often a recording checks its limit, its silence and the recorder's level meter. */
const TICK_MS = 250;
const SILENCE_NOTICE = 'Stopped after 30 seconds of silence.';
const LIMIT_NOTICE = 'Stopped at the 15-minute limit.';
const DROPPED_NOTICE = 'The voice connection dropped. Kept what was heard.';
const RAW_TEXT_NOTICE = 'Inserted the words as heard: the connection dropped before cleanup.';
/** How long a stopped dictation waits for the host's cleanup; the longest outage seen on cellular was 82 s. */
const HOST_WAIT_MS = 90_000;
const RECORDING_ELSEWHERE = 'Dictation is already recording in another box.';

export type { DictationPhase };

/** A finished recording's text, and what to tell the person about it. */
interface Finished { text: string; notice?: string }
/** Reads a recording's words once more: its kept clip, or the words it heard. Rejects when they still can't be read. */
export type ReadAgain = () => Promise<string>;

/**
 * Dictation through the host, like the web app: live audio streamed over the
 * host's Deepgram WebSocket when it has a Deepgram key, otherwise a recorded
 * clip sent to `voice:transcribe`. Either way the host cleans up the text.
 * It records in the mode picked in the mic's options when the host can run
 * it, and only one box on screen records at a time.
 *
 * `onText` gets the finished text and whether to send it right away ("Send
 * when I stop" is on and the recording ended cleanly). `stopsOnSilence: false`
 * keeps it through 30 seconds of quiet; the 15-minute limit still ends it.
 * `onFailed` hears of a recording whose words could not be read, with `again`
 * to read its kept clip once more when there is one; `onDiscarded` hears of one
 * thrown away while listening, with `again` to read its words after all.
 */
export function useVoiceDictation(onText: (text: string, send: boolean) => void, { stopsOnSilence = true, onFailed, onDiscarded }: {
  stopsOnSilence?: boolean;
  onFailed?: (message: string, again: ReadAgain | null) => void;
  onDiscarded?: (again: ReadAgain) => void;
} = {}) {
  const { client, profile } = useDaemon();
  const affordances = useAffordances();
  const voice = affordances.data?.voiceTranscription;
  const chosenMode = useDictationPreferences(state => state.mode);
  const mode = voice ? pickDictationMode(chosenMode, voice) : null;
  const id = useId();
  const owner = useDictationOwner(state => state.owner);
  const releaseMic = () => useDictationOwner.setState(state => ({ owner: releasedOwner(state.owner, id) }));

  const [phase, setPhase] = useState<DictationPhase>('idle');
  const [preview, setPreview] = useState('');
  const [error, setError] = useState<string | null>(null);

  const socket = useRef<WebSocket | null>(null);
  const transcript = useRef<LiveTranscript | null>(null);
  const sentHeader = useRef(false);
  /** When the current recording started; the timer, the countdown and the limit all count from it. */
  const [startedAt, setStartedAt] = useState(0);
  const silence = useRef(new SilenceWatch(0));
  const cuedCountdown = useRef(false);
  const keepAlive = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Why the voice socket closed mid-recording; the next tick stops and keeps the words. */
  const dropped = useRef<string | null>(null);
  // A controller's R2, or a finish: 'released' when it came before the recording listened (even before 'starting'
  // rendered); the recording stops as soon as it listens. A failed start clears it.
  const pushToTalk = useRef<'off' | 'held' | 'released'>('off');
  const startedOnce = useRef(false);
  const mounted = useRef(true);
  /** Counts recordings, so the late work of one that was thrown away is ignored. */
  const run = useRef(0);
  /** Send was pressed while recording: the words go out with the box once they are in. */
  const sendWhenDone = useRef(false);
  /** The recording already being ended: a second finish in the same tap still sees it listening. */
  const ending = useRef(0);
  // The mode this recording started in; a save from the setup sheet can start one the affordances don't show yet.
  const activeMode = useRef<VoiceTranscriptionMode>('streaming');
  /** The stopped recording's clip, once read, so a failed transcription can be tried again. */
  const clip = useRef<VoiceTranscriptionRequest | null>(null);

  // The native audio objects come with the first dictation (VoiceAudio), not with the screen.
  const [audioWanted, setAudioWanted] = useState(false);
  const audio = useRef<VoiceAudioObjects | null>(null);
  const audioWaiters = useRef<((ready: VoiceAudioObjects) => void)[]>([]);
  const onAudioReady = (ready: VoiceAudioObjects | null) => {
    audio.current = ready;
    if (!ready) return;
    for (const resolve of audioWaiters.current.splice(0)) resolve(ready);
  };
  const audioObjects = (): Promise<VoiceAudioObjects> => {
    if (audio.current) return Promise.resolve(audio.current);
    setAudioWanted(true);
    return new Promise(resolve => audioWaiters.current.push(resolve));
  };
  const onBuffer = (buffer: AudioStreamBuffer) => {
    silence.current.hear(pcmLevelDbfs(buffer.data), Date.now());
    const open = socket.current;
    if (open?.readyState !== WebSocket.OPEN) return;
    if (!sentHeader.current) {
      open.send(wavStreamHeader(buffer.sampleRate));
      sentHeader.current = true;
    }
    open.send(buffer.data);
  };

  const clearTimers = () => {
    if (keepAlive.current !== null) clearInterval(keepAlive.current);
    keepAlive.current = null;
  };
  const fail = (cause: unknown) => {
    clearTimers();
    socket.current?.close();
    socket.current = null;
    releaseMic();
    setPhase('idle');
    setPreview('');
    setError(cause instanceof Error ? cause.message : String(cause));
  };

  /** With `confirmMs`, also waits that long for the host or Deepgram to refuse the key. */
  const startStreaming = async ({ stream }: VoiceAudioObjects, confirmMs: number) => {
    const mine = run.current;
    const live = new LiveTranscript(Date.now());
    transcript.current = live;
    sentHeader.current = false;
    dropped.current = null;
    let serverError: string | null = null;
    const ws = await openSocket(voiceStreamUrl(await machineSocketBase(profile, profile.baseUrl)), profile.token, data => {
      serverError = live.receive(data, Date.now()) ?? serverError;
      setPreview(live.preview);
    });
    if (!mounted.current || mine !== run.current) {
      // The screen closed, or the recording was thrown away, while the socket was opening.
      ws.close();
      return;
    }
    socket.current = ws;
    // Finishing detaches the socket before closing it, so a close while it is
    // still attached means the host, Deepgram or the network gave up.
    ws.onclose = () => {
      if (socket.current !== ws) return;
      socket.current = null;
      stream.stop();
      dropped.current = serverError ?? DROPPED_NOTICE;
    };
    await stream.start();
    if (socket.current !== ws) {
      stream.stop();
      throw new Error(serverError ?? 'The voice connection closed.');
    }
    keepAlive.current = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'KeepAlive' }));
    }, KEEPALIVE_MS);
    // The host accepts the socket before Deepgram answers, so a refused key closes it a moment later.
    for (let waited = 0; waited < confirmMs; waited += CONFIRM_POLL_MS) {
      await new Promise(resolve => setTimeout(resolve, CONFIRM_POLL_MS));
      if (socket.current !== ws) throw new Error(serverError ?? 'The voice connection closed.');
    }
  };

  const finishStreaming = async (): Promise<Finished> => {
    audio.current?.stream.stop();
    const ws = socket.current;
    socket.current = null;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'Finalize' }));
      await new Promise(resolve => setTimeout(resolve, FINALIZE_WAIT_MS));
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'CloseStream' }));
    }
    ws?.close();
    const live = transcript.current;
    if (!live?.rawText) return { text: '' };
    return cleanUp(finalizeRequest(live));
  };
  /** The words as of stopping; the socket's handler can still add late results to `live`. */
  const finalizeRequest = (live: LiveTranscript): VoiceStreamingFinalizeRequest => {
    const stoppedAt = Date.now();
    return {
      rawText: live.rawText,
      durationMs: stoppedAt - startedAt,
      language: 'en',
      timings: { asrMs: stoppedAt - startedAt, firstTranscriptMs: live.firstTranscriptMs },
      metadata: live.metadata,
    };
  };
  const cleanUp = async (request: VoiceStreamingFinalizeRequest): Promise<Finished> => {
    const result = await invokeWhenConnected<VoiceTranscriptionResult>(client, 'voice:finalize-streaming', [request]);
    return result ? { text: result.text } : { text: request.rawText, notice: RAW_TEXT_NOTICE };
  };

  const startRecording = async ({ recorder }: VoiceAudioObjects) => {
    await recorder.prepareToRecordAsync();
    recorder.record();
  };

  /** Stops the recorder and reads its clip. */
  const readClip = async (): Promise<VoiceTranscriptionRequest> => {
    const recorder = audio.current?.recorder;
    if (!recorder) throw new Error('Voice recording did not start.');
    const durationMs = Date.now() - startedAt;
    await recorder.stop();
    if (!recorder.uri) throw new Error('Voice recording was empty.');
    return { audioDataUrl: await fileToDataUrl(recorder.uri), mimeType: 'audio/mp4', durationMs, language: 'en' };
  };
  const transcribe = async (request: VoiceTranscriptionRequest): Promise<string> => {
    const result = await invokeWhenConnected<VoiceTranscriptionResult>(client, 'voice:transcribe', [request]);
    if (!result) throw new Error('Could not reach the host to transcribe the recording.');
    return result.text.trim();
  };

  const finishRecording = async (): Promise<Finished> => {
    const request = await readClip();
    clip.current = request;
    return { text: await transcribe(request) };
  };

  /** Stops and inserts the text so far; `notice` then shows in the error line. */
  const stop = async (notice?: string) => {
    if (phase !== 'listening' || ending.current === run.current) return;
    const mine = run.current;
    ending.current = mine;
    clearTimers();
    clip.current = null;
    setPhase('transcribing');
    try {
      const result = activeMode.current === 'streaming' ? await finishStreaming() : await finishRecording();
      if (mine !== run.current) return;
      const text = result.text.trim();
      const shown = result.notice ?? notice;
      const asked = sendWhenDone.current;
      // A Send pressed while recording sends what the box holds, even when nothing was heard. One pressed
      // after the silence stop sends too: every word is in, unlike after a lost connection.
      const send = asked ? !shown || shown === SILENCE_NOTICE : shouldSendOnStop({ sendOnStop: useDictationPreferences.getState().sendOnStop, text, notice: shown });
      if (text || send) onText(text, send);
      releaseMic();
      setPhase('idle');
      setPreview('');
      if (shown && !(asked && send)) setError(shown);
    } catch (cause) {
      if (mine === run.current) {
        fail(cause);
        const kept = clip.current;
        onFailed?.(cause instanceof Error ? cause.message : String(cause), kept ? () => transcribe(kept) : null);
      }
    } finally {
      if (mine === run.current) {
        sendWhenDone.current = false;
        socket.current?.close();
        socket.current = null;
        await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
      }
    }
  };
  /** Throws the recording away: its words go nowhere, and the box stays as it was. `onDiscarded` can still read them. */
  const cancel = () => {
    if (phase === 'idle') return;
    if (phase === 'listening' && onDiscarded) {
      const live = activeMode.current === 'streaming' ? transcript.current : null;
      // Every word shown, including ones Deepgram had yet to finalize.
      if (live?.preview) {
        const request = { ...finalizeRequest(live), rawText: live.preview };
        onDiscarded(async () => (await cleanUp(request)).text.trim());
      } else if (activeMode.current === 'recorded') {
        const read = readClip();
        read.catch(() => undefined);
        onDiscarded(async () => transcribe(await read));
      }
    }
    run.current += 1;
    sendWhenDone.current = false;
    pushToTalk.current = 'off';
    clearTimers();
    const ws = socket.current;
    socket.current = null;
    ws?.close();
    audio.current?.stream.stop();
    // A clip kept for `onDiscarded` has its recorder stopped already.
    if (activeMode.current === 'recorded' && phase === 'listening' && !onDiscarded) void audio.current?.recorder.stop().catch(() => undefined);
    releaseMic();
    setPhase('idle');
    setPreview('');
    void setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
  };
  /** Returns true once it has stopped the recording. */
  const tick = useEffectEvent((): boolean => {
    const now = Date.now();
    if (activeMode.current === 'recorded') silence.current.hear(audio.current?.recorder.getStatus().metering ?? -160, now);
    if (dropped.current) {
      void stop(dropped.current);
      return true;
    }
    if (now - startedAt >= MAX_RECORDING_MS) {
      void stop(LIMIT_NOTICE);
      return true;
    }
    if (stopsOnSilence && silence.current.silent(now)) {
      void stop(SILENCE_NOTICE);
      return true;
    }
    if (!cuedCountdown.current && recordingClock(now - startedAt).countdown) {
      cuedCountdown.current = true;
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      const cue = audio.current?.countdownCue;
      void cue?.seekTo(0).then(() => cue.play());
    }
    return false;
  });
  useEffect(() => {
    if (phase !== 'listening') return;
    const timer = setInterval(() => {
      if (tick()) clearInterval(timer);
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [phase]);

  /**
   * Starts recording in `forced`, or the host's mode. Resolves to why it
   * could not start, or null. `confirmMs` holds a live start that long, so a
   * just-saved key the provider refuses fails here instead of a moment later.
   */
  const start = async (forced?: VoiceTranscriptionMode, confirmMs = 0): Promise<string | null> => {
    const startMode = forced ?? mode;
    if (!startMode || phase !== 'idle') return 'Voice is not set up on this host.';
    if (!canStartDictation(useDictationOwner.getState().owner, id)) return RECORDING_ELSEWHERE;
    useDictationOwner.setState({ owner: id });
    run.current += 1;
    const mine = run.current;
    sendWhenDone.current = false;
    activeMode.current = startMode;
    setError(null);
    setPreview('');
    setPhase('starting');
    try {
      const objects = await audioObjects();
      const permission = await requestRecordingPermissionsAsync();
      if (mine !== run.current) return null;
      if (!permission.granted) throw new Error(MIC_PERMISSION_MESSAGE);
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      if (mine !== run.current) return null;
      const now = Date.now();
      setStartedAt(now);
      silence.current = new SilenceWatch(now);
      cuedCountdown.current = false;
      if (startMode === 'streaming') await startStreaming(objects, confirmMs);
      else await startRecording(objects);
      if (mine !== run.current) {
        if (startMode === 'recorded') await objects.recorder.stop();
        return null;
      }
      setPhase('listening');
      return null;
    } catch (cause) {
      if (mine !== run.current) return null;
      audio.current?.stream.stop();
      fail(cause);
      return cause instanceof Error ? cause.message : String(cause);
    }
  };

  useEffect(() => {
    if (phase !== 'idle') startedOnce.current = true;
  }, [phase]);
  useEffect(() => {
    if (pushToTalk.current !== 'released') return;
    if (phase === 'listening') {
      pushToTalk.current = 'off';
      void stop();
    } else if (phase === 'idle' && startedOnce.current) {
      pushToTalk.current = 'off';
    }
  });

  // VoiceAudio releases the microphone itself when the screen goes away.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      useDictationOwner.setState(state => ({ owner: releasedOwner(state.owner, id) }));
      clearTimers();
      const ws = socket.current;
      socket.current = null;
      ws?.close();
    };
  }, [id]);

  return {
    /** The host has the keys for at least one mode. */
    available: mode !== null,
    /** False until the host's voice setup has loaded. */
    loaded: voice !== undefined,
    /** Another box on screen is recording; this one's mic waits. */
    recordingElsewhere: recordingElsewhere(owner, id),
    /** The host's voice setup: which keys it has (never their values) and the modes it can run. */
    host: voice,
    start,
    phase,
    /** When the current recording started, in epoch ms. */
    startedAt,
    preview,
    error,
    clearError: () => setError(null),
    toggle: () => void (phase === 'listening' ? stop() : start()),
    cancel,
    /**
     * Ends the recording and keeps its words, even one that is still starting. `send` also sends
     * the box once they are in; nothing is sent when the words could not be read.
     */
    finish: (send = false) => {
      if (phase === 'idle') return;
      // A later plain finish (the box closing) doesn't take back a Send already asked for.
      if (send) sendWhenDone.current = true;
      if (phase === 'listening') void stop();
      else if (phase === 'starting') {
        startedOnce.current = true;
        pushToTalk.current = 'released';
      }
    },
    /** Push to talk (a controller's R2): starts listening, unless it already is. */
    hold: () => {
      // Another box is recording: this push to talk never starts, so its release has nothing to stop.
      if (!canStartDictation(useDictationOwner.getState().owner, id)) return;
      pushToTalk.current = 'held';
      startedOnce.current = false;
      if (phase === 'idle') void start();
    },
    /** Ends a push to talk: the words go into the box, even when released before listening began. */
    release: () => {
      if (pushToTalk.current !== 'held') return;
      if (phase === 'listening') {
        pushToTalk.current = 'off';
        void stop();
      } else {
        pushToTalk.current = 'released';
      }
    },
    /** Props for the screen to render `<VoiceAudio>` with, once dictation has been used; null before. */
    audio: audioWanted ? { onReady: onAudioReady, onBuffer } : null,
  };
}

/**
 * Calls `channel` once the client is connected; the client retries it while the connection
 * recovers. Resolves to null if it fails or has not answered within `HOST_WAIT_MS`, so the
 * caller can keep what it has.
 */
async function invokeWhenConnected<T>(client: RemoteDaemonClient, channel: string, args: unknown[]): Promise<T | null> {
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(), HOST_WAIT_MS);
  try {
    await client.whenConnected(HOST_WAIT_MS);
    return await Promise.race([invokeChannel<T>(client, channel, args), aborted(giveUp.signal).then(() => null)]);
  } catch (cause) {
    console.warn(`[voice] ${channel} failed`, cause);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

// React Native's WebSocket takes request headers as a third argument; the DOM typings don't know it.
const HeaderWebSocket = WebSocket as unknown as new (
  url: string,
  protocols: string[] | null,
  options: { headers: Record<string, string> },
) => WebSocket;

/** Opens the host's voice socket. The bearer token goes in a header, never the URL; the Origin gets it past a workspace's browser check. */
function openSocket(url: string, token: string, onText: (data: string) => void): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new HeaderWebSocket(url, null, {
      headers: { Authorization: `Bearer ${token}`, Origin: NATIVE_APP_WEBSOCKET_ORIGIN },
    });
    ws.binaryType = 'arraybuffer';
    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error('Voice service did not respond.'));
    }, OPEN_TIMEOUT_MS);
    ws.onopen = () => {
      clearTimeout(timeout);
      resolve(ws);
    };
    ws.onerror = () => {
      clearTimeout(timeout);
      reject(new Error('Could not reach the voice service on this host.'));
    };
    ws.onmessage = event => {
      if (typeof event.data === 'string') onText(event.data);
    };
  });
}

async function fileToDataUrl(uri: string): Promise<string> {
  const blob = await (await fetch(uri)).blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^;]*;/, 'data:audio/mp4;'));
    reader.onerror = () => reject(new Error('Could not read the recording.'));
    reader.readAsDataURL(blob);
  });
}
