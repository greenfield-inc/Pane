/**
 * Fails a passkey prompt the way a browser does when the person closes it, after about a second, so
 * the site offers its other ways to sign in (docs/BROWSER_AGENTS.md). Electron has no passkey
 * picker, so the real call would wait for an answer nobody can give.
 *
 * browserPagePreload.ts runs it in the page's own world before any of the page's scripts. It is sent
 * there as text, so it uses nothing from outside itself. `onFailed` hears of each prompt that failed.
 */
export function failPasskeysFast(onFailed: () => void): void {
  // A page without HTTPS has no passkeys.
  if (!('PublicKeyCredential' in globalThis)) return;
  const FAILS_AFTER_MS = 1_000;

  const fail = (signal?: AbortSignal | null) => new Promise<never>((_resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const aborted = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', aborted);
      onFailed();
      reject(new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'));
    }, FAILS_AFTER_MS);
    signal?.addEventListener('abort', aborted, { once: true });
  });
  /** A passkey request that would open a prompt. Autofill's (`conditional`) is meant to wait, without one. */
  const prompts = (options?: { publicKey?: object; mediation?: string }) => Boolean(options?.publicKey) && options?.mediation !== 'conditional';
  /** Every credential the site accepts is on a USB security key (many have NFC too), which works without a prompt of ours. */
  const onUsbKey = (options?: CredentialRequestOptions) => {
    const allowed = [...options?.publicKey?.allowCredentials ?? []];
    return allowed.length > 0 && allowed.every(({ transports }) => transports?.includes('usb') && !transports.includes('internal') && !transports.includes('hybrid'));
  };

  const container = CredentialsContainer.prototype;
  const { get, create } = container;
  container.get = function (options) {
    return prompts(options) && !onUsbKey(options) ? fail(options?.signal) : get.call(this, options);
  };
  container.create = function (options) {
    return prompts(options) ? fail(options?.signal) : create.call(this, options);
  };

  const capabilities = PublicKeyCredential.getClientCapabilities;
  PublicKeyCredential.getClientCapabilities = async () => ({
    ...await capabilities.call(PublicKeyCredential), hybridTransport: false, passkeyPlatformAuthenticator: false,
  });
}
