import { describe, expect, it } from 'vitest';
import { hardenWebviewPreferences, readWebviewReferrer } from './webviewPreferences';

describe('hardenWebviewPreferences', () => {
  it('attaches every guest opaque and sandboxed, overriding what the renderer asked for', () => {
    const webPreferences = { preload: '/tmp/preload.js', nodeIntegration: true, contextIsolation: false, sandbox: false, transparent: true };
    hardenWebviewPreferences(webPreferences);
    expect(webPreferences).toEqual({ nodeIntegration: false, nodeIntegrationInSubFrames: true, contextIsolation: true, sandbox: true, transparent: false });
  });
});

describe('readWebviewReferrer', () => {
  it("gives Electron the opening page's address with its policy, and nothing for anything else", () => {
    const params = { src: 'https://example.com/', httpreferrer: JSON.stringify({ url: 'https://opener.example/a', policy: 'origin', to: 'https://example.com/' }) };
    readWebviewReferrer(params);
    expect(params.httpreferrer).toMatchObject({ url: 'https://opener.example/a', policy: 'origin' });
    const odd = { httpreferrer: '"https://opener.example/a"' };
    readWebviewReferrer(odd);
    expect(odd.httpreferrer).toBeUndefined();
  });
});
