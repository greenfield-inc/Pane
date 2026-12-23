import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConfigManager } from './configManager';
import type { AnalyticsManager } from './analyticsManager';
import { checkDeepgramKey, VoiceTranscriptionService } from './voiceTranscriptionService';
import { boundary, decodeBoundary, type BoundarySchema } from '../../../shared/validation/boundaryDecoder';

function requestBody<Value>(init: RequestInit | undefined, schema: BoundarySchema<Value>): Value {
  return decodeBoundary(JSON.parse(String(init?.body)), schema);
}

function partialMock<Contract>(implementation: Partial<Contract>): Contract {
  // SAFETY: Each test supplies every dependency method reached by its scenario;
  // unexpected calls fail immediately instead of crossing a real boundary.
  return implementation as Contract;
}

describe('VoiceTranscriptionService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('accepts browser audio data URLs with MIME parameters', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlText = String(url);
      if (urlText.includes('/storage/upload/initiate')) {
        const body = requestBody(init, boundary.object({ file_name: boundary.string, content_type: boundary.string }));
        expect(body.content_type).toBe('audio/webm');
        expect(body.file_name).toMatch(/^pane-voice-\d+\.webm$/);
        return new Response(JSON.stringify({
          file_url: 'https://v3b.fal.media/files/test/pane-voice.webm',
          upload_url: 'https://v3b.fal.media/files/test/pane-voice.webm?upload=1',
        }), {
          headers: { 'Content-Type': 'application/json' },
          status: 200,
        });
      }

      if (urlText.includes('v3b.fal.media')) {
        expect(init?.method).toBe('PUT');
        expect(init?.headers).toMatchObject({ 'Content-Type': 'audio/webm' });
        return new Response(null, { status: 200 });
      }

      if (urlText.includes('fal.run')) {
        const body = requestBody(init, boundary.object({ audio_url: boundary.string }));
        expect(body.audio_url).toBe('https://v3b.fal.media/files/test/pane-voice.webm');
        return new Response(JSON.stringify({
          text: 'we should use type script with open router',
          chunks: [{ text: 'we should use type script with open router', timestamp: [0, 2] }],
          languages: ['en'],
          metadata: { cost_usd: 0.0002 },
        }), {
          headers: { 'Content-Type': 'application/json' },
          status: 200,
        });
      }

      expect(urlText).toContain('openrouter.ai');
      const body = requestBody(init, boundary.object({
        messages: boundary.array(boundary.object({ role: boundary.string, content: boundary.string })),
      }));
      expect(body.messages?.[0]?.content).toContain('GPT-5.5');
      expect(body.messages?.[0]?.content).toContain('medium-high');
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: 'We should use TypeScript with OpenRouter.',
          },
        }],
        usage: {
          prompt_tokens: 321,
          completion_tokens: 18,
          total_tokens: 339,
          cost: 0.00004,
        },
      }), {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const analyticsTrack = vi.fn();

    const service = new VoiceTranscriptionService(partialMock<ConfigManager>({
      getConfig: () => ({
        falApiKey: 'fal-test-key',
        openRouterApiKey: 'openrouter-test-key',
      }),
      isVerbose: () => false,
    }), partialMock<AnalyticsManager>({
      track: analyticsTrack,
      categorizeDuration: (seconds: number) => `${seconds}s`,
      categorizeNumber: (value: number) => `${value} bytes`,
    }));

    await expect(service.transcribe({
      audioDataUrl: 'data:audio/webm;codecs=opus;base64,AAAA',
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 1_000,
      language: 'en',
    })).resolves.toMatchObject({
      mode: 'recorded',
      provider: 'fal-ai/wizper',
      cleanupModel: 'google/gemini-3.1-flash-lite',
      rawText: 'we should use type script with open router',
      text: 'We should use TypeScript with OpenRouter.',
      chunks: [{ text: 'we should use type script with open router', timestamp: [0, 2] }],
      languages: ['en'],
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(analyticsTrack).toHaveBeenCalledWith('voice_transcription_used', expect.objectContaining({
      mode: 'recorded',
      provider: 'fal-ai/wizper',
      asr_provider: 'fal-ai/wizper',
      cleanup_model: 'google/gemini-3.1-flash-lite',
      language: 'en',
      mime_type: 'audio/webm',
      audio_duration_ms: 1_000,
      audio_seconds: 1,
      asr_ms: expect.any(Number),
      fal_cost: 0.0002,
      provider_cost: 0.0002,
      provider_cost_source: 'provider',
      openrouter_cost: 0.00004,
      total_cost: 0.00024,
      openrouter_prompt_tokens: 321,
      openrouter_completion_tokens: 18,
      openrouter_total_tokens: 339,
      chunk_count: 1,
    }));
  });

  it('grants temporary Deepgram streaming tokens without exposing the configured API key', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://api.deepgram.com/v1/auth/grant');
      expect(init?.method).toBe('POST');
      expect(init?.headers).toMatchObject({ Authorization: 'Token deepgram-test-key' });
      return new Response(JSON.stringify({
        access_token: 'temporary-jwt',
        expires_in: 30,
      }), {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new VoiceTranscriptionService(partialMock<ConfigManager>({
      getConfig: () => ({
        deepgramApiKey: 'deepgram-test-key',
      }),
      isVerbose: () => false,
    }));

    await expect(service.getDeepgramStreamingToken()).resolves.toMatchObject({
      accessToken: 'temporary-jwt',
      expiresIn: 30,
      expiresAt: expect.any(Number),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says the key may not create tokens, and both ways out, when Deepgram forbids the grant', async () => {
    // What Deepgram answers a key below the Member role, word for word.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"err_code":"FORBIDDEN","err_msg":"Insufficient permissions."}', { status: 403 })));
    const service = new VoiceTranscriptionService(partialMock<ConfigManager>({
      getConfig: () => ({ deepgramApiKey: 'deepgram-test-key' }),
      isVerbose: () => false,
    }));

    await expect(service.getDeepgramStreamingToken()).rejects.toMatchObject({
      code: 'ERR_VOICE_TOKEN_FORBIDDEN',
      message: 'Deepgram would not start live dictation with the key saved in Settings › Integrations (HTTP 403: Insufficient permissions.). It needs a key with the Member role or higher. Nothing was recorded.',
      next: 'Save such a key there, or switch dictation to Recorded.',
    });
  });

  it('quotes Deepgram\'s own words for any other refusal, not its raw JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"err_code":"INVALID_AUTH","err_msg":"Invalid credentials."}', { status: 401 })));
    const service = new VoiceTranscriptionService(partialMock<ConfigManager>({
      getConfig: () => ({ deepgramApiKey: 'deepgram-test-key' }),
      isVerbose: () => false,
    }));

    await expect(service.getDeepgramStreamingToken()).rejects.toThrow('Deepgram token grant failed: Invalid credentials.');
  });

  it('accepts a key that Deepgram lists projects for, without asking whether it may create tokens', async () => {
    // Live dictation streams through this computer with the key itself, so a key below the Member role works.
    const fetchMock = vi.fn(async (_url: string | URL | Request) => new Response('{"projects":[]}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(checkDeepgramKey('dg-key-0123456789abcdef')).resolves.toEqual({ result: 'accepted', message: 'Deepgram accepted this key.' });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(['https://api.deepgram.com/v1/projects']);
  });

  it('requires a Deepgram API key before granting streaming tokens', async () => {
    const service = new VoiceTranscriptionService(partialMock<ConfigManager>({
      getConfig: () => ({}),
      isVerbose: () => false,
    }));

    await expect(service.getDeepgramStreamingToken()).rejects.toThrow('Deepgram API key is not configured');
  });

  it('returns the raw recorded transcript, trimmed, when no OpenRouter key is set', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', '');
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const urlText = String(url);
      expect(urlText).not.toContain('openrouter.ai');
      if (urlText.includes('/storage/upload/initiate')) {
        return Response.json({
          file_url: 'https://v3b.fal.media/files/test/pane-voice.webm',
          upload_url: 'https://v3b.fal.media/files/test/pane-voice.webm?upload=1',
        });
      }
      if (urlText.includes('v3b.fal.media')) return new Response(null, { status: 200 });
      return Response.json({ text: ' we should use type script ', chunks: [], languages: ['en'] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const service = new VoiceTranscriptionService(partialMock<ConfigManager>({
      getConfig: () => ({ falApiKey: 'fal-test-key' }),
      isVerbose: () => false,
    }));

    const result = await service.transcribe({
      audioDataUrl: 'data:audio/webm;base64,AAAA',
      mimeType: 'audio/webm',
      durationMs: 1_000,
      language: 'en',
    });

    expect(result).toMatchObject({ mode: 'recorded', text: 'we should use type script' });
    expect(result.cleanupModel).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('returns the raw streaming transcript, trimmed, when no OpenRouter key is set', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const service = new VoiceTranscriptionService(partialMock<ConfigManager>({
      getConfig: () => ({}),
      isVerbose: () => false,
    }));

    await expect(service.finalizeStreaming({
      rawText: '  i use gpt five point five  ',
      durationMs: 2_000,
      language: 'en',
    })).resolves.toMatchObject({
      mode: 'streaming',
      rawText: '  i use gpt five point five  ',
      text: 'i use gpt five point five',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('finalizes streaming transcripts through OpenRouter cleanup and tracks Deepgram metadata', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toContain('openrouter.ai');
      const body = requestBody(init, boundary.object({
        messages: boundary.array(boundary.object({ role: boundary.string, content: boundary.string })),
      }));
      expect(body.messages?.[0]?.content).toContain('GPT-5.5');
      expect(body.messages?.[1]?.content).toBe('i use gpt five point five medium high with claude opus');
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: 'I use GPT-5.5 medium-high with Claude Opus.',
          },
        }],
        usage: {
          prompt_tokens: 111,
          completion_tokens: 12,
          total_tokens: 123,
          cost: 0.00002,
        },
      }), {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const analyticsTrack = vi.fn();

    const service = new VoiceTranscriptionService(partialMock<ConfigManager>({
      getConfig: () => ({
        openRouterApiKey: 'openrouter-test-key',
      }),
      isVerbose: () => false,
    }), partialMock<AnalyticsManager>({
      track: analyticsTrack,
      categorizeDuration: (seconds: number) => `${seconds}s`,
      categorizeNumber: (value: number) => `${value} bytes`,
    }));

    await expect(service.finalizeStreaming({
      rawText: 'i use gpt five point five medium high with claude opus',
      durationMs: 2_000,
      language: 'en',
      timings: {
        asrMs: 1_200,
        firstTranscriptMs: 350,
      },
      metadata: {
        requestId: 'dg-request-1',
        duration: 2,
        modelName: 'nova-3',
        modelVersion: '2026-01-01',
      },
    })).resolves.toMatchObject({
      mode: 'streaming',
      provider: 'deepgram/nova-3',
      cleanupModel: 'google/gemini-3.1-flash-lite',
      rawText: 'i use gpt five point five medium high with claude opus',
      text: 'I use GPT-5.5 medium-high with Claude Opus.',
      languages: ['multi'],
      timings: {
        asrMs: 1_200,
        firstTranscriptMs: 350,
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(analyticsTrack).toHaveBeenCalledWith('voice_transcription_used', expect.objectContaining({
      mode: 'streaming',
      provider: 'deepgram/nova-3',
      asr_provider: 'deepgram/nova-3',
      language: 'multi',
      audio_duration_ms: 2_000,
      audio_seconds: 2,
      asr_ms: 1_200,
      deepgram_ms: 1_200,
      time_to_first_transcript_ms: 350,
      // 2 s of Multilingual streaming at Deepgram's $0.0092 a minute.
      deepgram_cost: 0.00030667,
      deepgram_cost_source: 'estimate',
      provider_cost_source: 'estimate',
      deepgram_request_id: 'dg-request-1',
      deepgram_duration_seconds: 2,
      deepgram_model_name: 'nova-3',
      deepgram_model_version: '2026-01-01',
      openrouter_cost: 0.00002,
      openrouter_prompt_tokens: 111,
      openrouter_completion_tokens: 12,
      openrouter_total_tokens: 123,
    }));
  });

  it('passes AbortSignal timeouts to Deepgram token grant and OpenRouter cleanup and cancels upload body', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const uploadBodyCancel = vi.fn().mockResolvedValue(undefined);
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      const target = String(url);
      if (target.includes('/auth/grant')) {
        return new Response(JSON.stringify({ access_token: 'dg-tok', expires_in: 30 }), { status: 200 });
      }
      if (target.includes('/storage/upload/initiate')) {
        return new Response(JSON.stringify({ upload_url: 'https://cdn.fal.example/upload', file_url: 'https://cdn.fal.example/file.webm' }), { status: 200 });
      }
      if (target === 'https://cdn.fal.example/upload') {
        const response = new Response('uploaded', { status: 200 });
        if (response.body) vi.spyOn(response.body, 'cancel').mockImplementation(uploadBodyCancel);
        return response;
      }
      if (target.includes('fal-ai/wizper')) {
        return new Response(JSON.stringify({ text: 'hello world' }), { status: 200 });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'Hello world.' } }],
      }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new VoiceTranscriptionService(partialMock<ConfigManager>({
      getConfig: () => ({
        deepgramApiKey: 'dg-test-key',
        falApiKey: 'fal-test-key',
        openRouterApiKey: 'or-test-key',
      }),
      isVerbose: () => false,
    }), partialMock<AnalyticsManager>({
      track: vi.fn(),
      categorizeDuration: (s: number) => `${s}s`,
      categorizeNumber: (v: number) => `${v}`,
    }));

    const token = await service.getDeepgramStreamingToken();
    expect(token.accessToken).toBe('dg-tok');

    const result = await service.transcribe({
      audioDataUrl: `data:audio/webm;base64,${Buffer.from('fake-audio').toString('base64')}`,
      mimeType: 'audio/webm',
      durationMs: 1_000,
    });
    expect(result.text).toBe('Hello world.');
    expect(uploadBodyCancel).toHaveBeenCalledTimes(1);
    expect(signals.length).toBe(5);
    for (const signal of signals) {
      expect(signal).toBeInstanceOf(AbortSignal);
    }
  });
});
