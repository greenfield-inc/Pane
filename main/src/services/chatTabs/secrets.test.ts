import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatTabKeyStore, type SafeStorageLike } from './secrets';

const tempDirs: string[] = [];

function fakeStorage(backend: string, available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (text: string) => Buffer.from(`enc:${text}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ChatTabKeyStore', () => {
  it('refuses to save or decrypt keys on Linux when safeStorage falls back to basic_text', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-chat-secrets-'));
    tempDirs.push(dir);
    const keyFile = path.join(dir, 'chat-tab-keys.json');
    const storage = fakeStorage('basic_text', true);

    const store = new ChatTabKeyStore(() => keyFile, 'linux', storage);
    expect(() => store.set('claude', 'sk-secret-key')).toThrow(/no OS secure store/i);
    expect(fs.existsSync(keyFile)).toBe(false);

    // Even if a sealed file already exists, apiKey returns undefined on Linux basic_text.
    fs.writeFileSync(keyFile, JSON.stringify({ claude: Buffer.from('enc:sk-secret-key').toString('base64') }), { mode: 0o600 });
    expect(store.apiKey('claude')).toBeUndefined();
  });

  it('writes keys atomically with 0600 permissions when encryption is backed by a real store', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-chat-secrets-'));
    tempDirs.push(dir);
    const keyFile = path.join(dir, 'chat-tab-keys.json');
    const storage = fakeStorage('gnome_libsecret', true);

    const store = new ChatTabKeyStore(() => keyFile, 'linux', storage);
    store.set('claude', 'sk-secret-key');

    expect(store.apiKey('claude')).toBe('sk-secret-key');
    expect(fs.readdirSync(dir)).toEqual(['chat-tab-keys.json']);
    if (process.platform !== 'win32') {
      expect(fs.statSync(keyFile).mode & 0o777).toBe(0o600);
    }
  });
});
