import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { failPasskeysFast } from './passkeyScript';

const usb = (transports?: string[]) => ({ publicKey: { challenge: new Uint8Array(), allowCredentials: [{ type: 'public-key', id: new Uint8Array(), transports }] } });
const passkey = { publicKey: { challenge: new Uint8Array() } };

interface RequestOptions { publicKey?: { challenge: Uint8Array }; mediation?: string; password?: boolean; signal?: AbortSignal }

/** The page's world, with Electron's own calls standing by as ones that never answer. */
function page() {
  const native = { get: vi.fn((_options?: RequestOptions) => new Promise<never>(() => undefined)), create: vi.fn((_options?: RequestOptions) => new Promise<never>(() => undefined)) };
  class Container {
    get(options?: RequestOptions) { return native.get(options); }
    create(options?: RequestOptions) { return native.create(options); }
  }
  const PublicKey = { getClientCapabilities: async () => ({ conditionalGet: true, hybridTransport: true, passkeyPlatformAuthenticator: true }) };
  vi.stubGlobal('CredentialsContainer', Container);
  vi.stubGlobal('PublicKeyCredential', PublicKey);
  const onFailed = vi.fn();
  failPasskeysFast(onFailed);
  return { native, onFailed, credentials: new Container(), PublicKey };
}

describe('failPasskeysFast', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it.each(['get', 'create'] as const)('fails a modal %s after a second, and says so', async (call) => {
    const { native, onFailed, credentials } = page();
    const failed = expect(credentials[call](passkey)).rejects.toMatchObject({ name: 'NotAllowedError' });
    await vi.advanceTimersByTimeAsync(900);
    expect(onFailed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await failed;
    expect(onFailed).toHaveBeenCalledOnce();
    expect(native[call]).not.toHaveBeenCalled();
  });

  it.each([
    ['autofill, which waits without a prompt', { ...passkey, mediation: 'conditional' }],
    ['a USB security key', usb(['usb'])],
    ['a USB security key that also has NFC', usb(['nfc', 'usb'])],
    ['a password', { password: true }],
  ])('leaves %s to the browser', async (_what, options) => {
    const { native, onFailed, credentials } = page();
    void credentials.get(options);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(native.get).toHaveBeenCalledWith(options);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it.each([[['usb', 'hybrid']], [['usb', 'internal']], [['nfc']], [undefined], [[]]])('fails when a credential may be elsewhere (%s)', async (transports) => {
    const { native, credentials } = page();
    const failed = expect(credentials.get(usb(transports))).rejects.toMatchObject({ name: 'NotAllowedError' });
    await vi.advanceTimersByTimeAsync(1_100);
    await failed;
    expect(native.get).not.toHaveBeenCalled();
  });

  it('gives a page that stops its own request its own reason, and no line', async () => {
    const { onFailed, credentials } = page();
    const stop = new AbortController();
    const stopped = expect(credentials.get({ ...passkey, signal: stop.signal })).rejects.toBe('moved on');
    stop.abort('moved on');
    await stopped;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('stops claiming passkeys from a phone or this computer, and keeps the rest', async () => {
    expect(await page().PublicKey.getClientCapabilities()).toEqual({ conditionalGet: true, hybridTransport: false, passkeyPlatformAuthenticator: false });
  });
});
