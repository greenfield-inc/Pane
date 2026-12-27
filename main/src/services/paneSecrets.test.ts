import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryConfig } from '../test/memorySecretStore';
import { ConfigManager } from './configManager';
import { syncSharedCredentials, type SharedCredentials } from '../../../shared/types/sharedCredentials';
import { paneSecretReferenceProblem } from '../../../shared/types/paneSecrets';
import { LoginUseLog } from './paneLogins';
import { SecretLeaseStore } from './secretLeases';
import { macKeychain, type SecurityRunner } from './keychain';
import { fileSecretBackend, keychainSecretBackend, PaneSecretStore, type SecretEncryption, type SecretValueBackend } from './paneSecrets';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

/** Reversible stand-in for safeStorage: a byte rotation, so ciphertext never contains the plain text. */
function fakeEncryption(available: boolean): SecretEncryption {
  return {
    available: () => available,
    encrypt: async text => Buffer.from(Buffer.from(text, 'utf8').map(byte => (byte + 1) % 256)),
    decrypt: async data => Buffer.from(data.map(byte => (byte + 255) % 256)).toString('utf8'),
  };
}

async function fileStore(encrypted: boolean) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-secrets-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'secrets.json');
  const store = new PaneSecretStore(memoryConfig(), fileSecretBackend(file, fakeEncryption(encrypted)), () => 'linux-box', () => new Date('2026-11-04T12:00:00.000Z'));
  return { store, file };
}

describe('PaneSecretStore on the file backend', () => {
  it('encrypts each value in a 0600 file when the OS offers encryption', async () => {
    const { store, file } = await fileStore(true);

    await store.set('stripe', 'STRIPE_KEY', 'sk_test_canary_value');

    expect(store.storage()).toEqual({ kind: 'file', encrypted: true });
    expect(await store.read('stripe', 'STRIPE_KEY')).toBe('sk_test_canary_value');
    expect(await fs.readFile(file, 'utf8')).not.toContain('sk_test_canary_value');
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  });

  it('keeps values as plain text in the 0600 file, and says so, when no keyring is available', async () => {
    const { store, file } = await fileStore(false);

    await store.set('qa', 'TOKEN', 'plain-on-headless');

    expect(store.storage()).toEqual({ kind: 'file', encrypted: false });
    expect(await store.read('qa', 'TOKEN')).toBe('plain-on-headless');
    expect(JSON.parse(await fs.readFile(file, 'utf8')).values['qa/TOKEN']).toEqual({ encrypted: false, data: 'plain-on-headless' });
  });

  it('lists names, times and machines only, and reports whether a set replaced a value', async () => {
    const { store } = await fileStore(true);

    expect((await store.set('stripe', 'STRIPE_KEY', 'one')).replaced).toBe(false);
    expect((await store.set('stripe', 'STRIPE_KEY', 'two')).replaced).toBe(true);
    await store.set('alpha', 'API_KEY', 'three');

    expect(store.list()).toEqual([
      { project: 'alpha', name: 'API_KEY', updatedAt: '2026-11-04T12:00:00.000Z', machine: 'linux-box' },
      { project: 'stripe', name: 'STRIPE_KEY', updatedAt: '2026-11-04T12:00:00.000Z', machine: 'linux-box' },
    ]);
    expect(store.list('stripe').map(secret => secret.name)).toEqual(['STRIPE_KEY']);
    expect(await store.read('stripe', 'STRIPE_KEY')).toBe('two');
  });

  it('deletes a secret, and names the missing secret and the next step without any value', async () => {
    const { store, file } = await fileStore(true);
    await store.set('qa', 'GONE', 'value-to-delete');

    await store.delete('qa', 'GONE');

    expect(store.list()).toEqual([]);
    expect(JSON.parse(await fs.readFile(file, 'utf8')).values).toEqual({});
    await expect(store.read('qa', 'GONE')).rejects.toMatchObject({
      code: 'SECRET_NOT_FOUND',
      message: 'No secret qa/GONE on this machine yet.',
      next: expect.stringContaining('runpane secrets request'),
    });
    await expect(store.delete('qa', 'GONE')).rejects.toMatchObject({ code: 'SECRET_NOT_FOUND' });
  });

  it('announces a change made here, so connected desktops sync it, and stays quiet for changes that arrived by sync', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-secrets-'));
    tempDirs.push(dir);
    const changes: string[] = [];
    const store = new PaneSecretStore(memoryConfig(), fileSecretBackend(path.join(dir, 'secrets.json'), fakeEncryption(true)), () => 'linux-box', () => new Date(), () => changes.push('changed'));

    await store.set('qa', 'HOST_SET', 'v');
    await store.delete('qa', 'HOST_SET');
    expect(changes).toEqual(['changed', 'changed']);

    await store.applyFromSync({ 'qa/FROM_MAC': { value: 'm', updatedAt: '2026-01-01T00:00:00.000Z', source: 'mac' } });
    expect(changes).toHaveLength(2);
  });

  it('refuses names exec could not inject, and bad projects', async () => {
    const { store } = await fileStore(true);

    await expect(store.set('qa', 'PATH', 'x')).rejects.toMatchObject({ code: 'SECRET_INVALID' });
    await expect(store.set('qa', 'PANE_TOKEN', 'x')).rejects.toMatchObject({ code: 'SECRET_INVALID' });
    await expect(store.set('qa', '1BAD', 'x')).rejects.toMatchObject({ code: 'SECRET_INVALID' });
    await expect(store.set('has space', 'OK', 'x')).rejects.toMatchObject({ code: 'SECRET_INVALID' });
    await expect(store.set('qa', 'EMPTY', '')).rejects.toMatchObject({ code: 'SECRET_INVALID' });
    expect(store.list()).toEqual([]);
  });
});

/**
 * `/usr/bin/security` as observed: `-i` reads at most 4,095 bytes of a line as one command,
 * runs the rest as another (`unknown command "…"`), and `-g` prints the password as hex.
 */
function fakeSecurity() {
  const items = new Map<string, string>();
  /** Calls the keychain refuses, as a locked keychain or a denied prompt does. */
  let refuses: (args: readonly string[], stdin: string) => boolean = () => false;
  const run: SecurityRunner = async (args, stdin = '') => {
    if (refuses(args, stdin)) return { code: 51, stdout: '', stderr: 'security: User interaction is not allowed.\n' };
    if (args[0] === '-i') {
      const line = stdin.replace(/\n$/, '');
      const [command, rest] = [line.slice(0, 4095), line.slice(4095)];
      const match = /^add-generic-password -U -s "(.*)" -a "(.*)" -X ([0-9a-f]*)$/.exec(command);
      if (match) items.set(`${match[1]}|${match[2]}`, Buffer.from(match[3], 'hex').toString('utf8'));
      return rest ? { code: 1, stdout: '', stderr: `security: unknown command "${rest}"\n` } : { code: 0, stdout: '', stderr: '' };
    }
    const key = `${args[args.indexOf('-s') + 1]}|${args[args.indexOf('-a') + 1]}`;
    const value = items.get(key);
    if (value === undefined) return { code: 44, stdout: '', stderr: 'security: The specified item could not be found in the keychain.\n' };
    if (args[0] === 'delete-generic-password') items.delete(key);
    return { code: 0, stdout: '', stderr: `password: 0x${Buffer.from(value).toString('hex').toUpperCase()}  "…"\n` };
  };
  return { items, run, refuse: (when: typeof refuses) => { refuses = when; } };
}

describe('Pane secrets in the macOS keychain', () => {
  // A 2,303-character service-account JSON with line breaks and non-ASCII text, as a person pastes it.
  const longValue = `{"type":"service_account","private_key":"-----BEGIN PRIVATE KEY-----\n${'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'.repeat(70)}\n-----END PRIVATE KEY-----\n","note":"café"}`;

  it('keeps a value longer than one keychain item whole, replaces it, and removes every part', async () => {
    const security = fakeSecurity();
    const store = new PaneSecretStore(memoryConfig(), keychainSecretBackend(macKeychain(security.run), 'Pane'), () => 'this-mac');

    await store.set('gcp', 'SERVICE_ACCOUNT', longValue);
    expect(await store.read('gcp', 'SERVICE_ACCOUNT')).toBe(longValue);
    expect(security.items.size).toBeGreaterThan(1);

    await store.set('gcp', 'SERVICE_ACCOUNT', 'short');
    expect(await store.read('gcp', 'SERVICE_ACCOUNT')).toBe('short');
    expect([...security.items.keys()]).toEqual(['Pane|secret:gcp/SERVICE_ACCOUNT']);

    await store.set('gcp', 'SERVICE_ACCOUNT', longValue);
    await store.delete('gcp', 'SERVICE_ACCOUNT');
    expect(security.items.size).toBe(0);
  });

  it('keeps the earlier value and leaves no parts when the keychain refuses the last write of a long value', async () => {
    const security = fakeSecurity();
    const store = new PaneSecretStore(memoryConfig(), keychainSecretBackend(macKeychain(security.run), 'Pane'), () => 'this-mac');
    await store.set('gcp', 'SERVICE_ACCOUNT', 'earlier');
    // The main item's line is the one that names no part.
    security.refuse((args, stdin) => args[0] === '-i' && stdin.includes('-a "secret:gcp/SERVICE_ACCOUNT" '));

    await expect(store.set('gcp', 'SERVICE_ACCOUNT', longValue)).rejects.toMatchObject({ code: 'SECRET_WRITE_FAILED' });

    expect([...security.items.keys()]).toEqual(['Pane|secret:gcp/SERVICE_ACCOUNT']);
    expect(await store.read('gcp', 'SERVICE_ACCOUNT')).toBe('earlier');
  });

  it('keeps a long secret listed when the keychain refuses its delete, and removes every item on retry', async () => {
    const security = fakeSecurity();
    const store = new PaneSecretStore(memoryConfig(), keychainSecretBackend(macKeychain(security.run), 'Pane'), () => 'this-mac');
    await store.set('gcp', 'SERVICE_ACCOUNT', longValue);
    security.refuse(args => args[0] === 'find-generic-password');

    const failure = await store.delete('gcp', 'SERVICE_ACCOUNT').catch((error: Error) => error);

    expect(failure).toMatchObject({ code: 'SECRET_WRITE_FAILED' });
    expect(String(failure)).not.toContain('MIIEvQIBADAN');
    expect(store.has('gcp', 'SERVICE_ACCOUNT')).toBe(true);
    security.refuse(() => false);
    await store.delete('gcp', 'SERVICE_ACCOUNT');
    expect(security.items.size).toBe(0);
  });

  it('never puts the value in a failed write\'s error', async () => {
    const run: SecurityRunner = async (args, stdin = '') => ({ code: 1, stdout: '', stderr: `security: unknown command "${stdin}"\n` });

    const failure = await keychainSecretBackend(macKeychain(run), 'Pane').write('gcp/KEY', 'sk-canary-value').catch((error: Error) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).not.toContain(Buffer.from('sk-canary-value').toString('hex'));
    expect(String(failure)).not.toContain('sk-canary-value');
  });
});

describe('PaneSecretStore 1Password references', () => {
  async function storeWithReference() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-secrets-'));
    tempDirs.push(dir);
    const store = new PaneSecretStore(memoryConfig(), fileSecretBackend(path.join(dir, 'secrets.json'), fakeEncryption(true)), () => 'studio', () => new Date('2026-11-18T12:00:00.000Z'));
    return { store, file: path.join(dir, 'secrets.json') };
  }

  it('replaces a typed secret of the same name, so its value is deleted here and the deletion syncs', async () => {
    const { store, file } = await storeWithReference();
    await store.set('stripe', 'STRIPE_KEY', 'typed-canary');

    expect(await store.setReference('stripe', 'STRIPE_KEY', 'op://Dev/Stripe/credential')).toEqual({ replacedTyped: true });

    expect(JSON.parse(await fs.readFile(file, 'utf8')).values).toEqual({});
    expect((await store.exportForSync()).paneSecrets['stripe/STRIPE_KEY']).toMatchObject({ value: null });
    expect((await store.exportForSync()).paneSecretReferences['stripe/STRIPE_KEY']).toMatchObject({ value: 'op://Dev/Stripe/credential' });
    expect(store.listReferences()).toEqual([{ project: 'stripe', name: 'STRIPE_KEY', reference: 'op://Dev/Stripe/credential', updatedAt: '2026-11-18T12:00:00.000Z', machine: 'studio' }]);
  });

  it('has no value without a lease, refuses a typed value, and rejects text that is not a reference', async () => {
    const { store } = await storeWithReference();
    await store.setReference('stripe', 'STRIPE_KEY', 'op://Dev/Stripe/credential');

    await expect(store.read('stripe', 'STRIPE_KEY')).rejects.toMatchObject({ code: 'SECRET_NOT_FOUND' });
    await expect(store.set('stripe', 'STRIPE_KEY', 'typed')).rejects.toMatchObject({
      code: 'SECRET_IS_REFERENCE',
      next: 'Run `runpane secrets lease --project stripe STRIPE_KEY` to use it, or remove the reference in Settings → Secrets first.',
    });
    await expect(store.setReference('stripe', 'OTHER', 'sk_live_not_a_reference')).rejects.toMatchObject({ code: 'SECRET_INVALID' });
  });

  it('ignores a reference in config.json that would not pass when set', async () => {
    const config = memoryConfig();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-secrets-'));
    tempDirs.push(dir);
    const store = new PaneSecretStore(config, fileSecretBackend(path.join(dir, 'secrets.json'), fakeEncryption(true)), () => 'studio');
    await config.updateConfigWith(() => ({ paneSecretReferences: {
      'stripe/EDITED': { reference: 'op://$VAULT/Bank/password', updatedAt: '2026-11-18T12:00:00.000Z', source: 'studio' },
      'stripe/STRIPE_KEY': { reference: 'op://Dev/Stripe/credential', updatedAt: '2026-11-18T12:00:00.000Z', source: 'studio' },
    } }));

    expect(store.referenceOf('stripe', 'EDITED')).toBeNull();
    expect(store.listReferences().map(reference => reference.name)).toEqual(['STRIPE_KEY']);
  });
});

describe('PaneSecretStore logins', () => {
  const VALUE = 'canary-login-5c2e';
  const SITE = 'https://bank.example';

  async function loginStore() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-logins-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'secrets.json');
    const config = memoryConfig();
    const values = fileSecretBackend(file, fakeEncryption(true));
    const clock = { now: Date.parse('2026-11-25T12:00:00Z') };
    const leases = new SecretLeaseStore({ directory: dir, values, now: () => clock.now });
    const store = new PaneSecretStore(config, values, () => 'studio', () => new Date(clock.now), () => undefined, () => leases);
    return { store, config, file, leases, clock };
  }

  it('moves a plain secret onto its sites: filled there, in no command, and listed with no value', async () => {
    const { store, config, file } = await loginStore();
    await store.set('bank', 'PIN', VALUE);

    await store.setSites('bank', 'PIN', [SITE]);

    expect(await store.readLogin('bank', 'PIN')).toEqual({ value: VALUE, sites: [SITE] });
    await expect(store.read('bank', 'PIN')).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' });
    expect(store.list()).toEqual([{ project: 'bank', name: 'PIN', sites: [SITE], updatedAt: '2026-11-25T12:00:00.000Z', machine: 'studio' }]);
    expect(JSON.stringify(config.getConfig())).not.toContain(VALUE);
    // The plain copy is gone, here and (by its tombstone) everywhere it synced.
    expect(Object.keys(JSON.parse(await fs.readFile(file, 'utf8')).values)).toEqual(['login:bank/PIN']);
    expect((await store.exportForSync()).paneSecrets['bank/PIN'].value).toBeNull();
  });

  it('keeps the sites whatever an agent does: set is refused, and a new value typed by the person changes only the value', async () => {
    const { store } = await loginStore();
    await store.setLogin('bank', 'PIN', VALUE, [SITE]);
    await expect(store.set('bank', 'PIN', 'agent-value')).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' });
    await store.replaceValue('bank', 'PIN', 'new-by-person');
    expect(await store.readLogin('bank', 'PIN')).toEqual({ value: 'new-by-person', sites: [SITE] });
  });

  it('gains no site, and becomes no login, from an edit of config.json', async () => {
    const { store, config } = await loginStore();
    await store.setLogin('bank', 'PIN', VALUE, [SITE]);
    await store.set('bank', 'PLAIN', 'plain-value');
    const meta = { updatedAt: '2026-11-25T12:00:00.000Z', source: 'studio' };
    await config.updateConfigWith(() => ({ paneLogins: {
      'bank/PIN': { ...meta, sites: [SITE, 'https://evil.test'] },
      'bank/PLAIN': { ...meta, sites: ['https://evil.test'] },
    } }));

    expect((await store.readLogin('bank', 'PIN')).sites).toEqual([SITE]);
    await expect(store.readLogin('bank', 'PLAIN')).rejects.toMatchObject({ code: 'SECRET_UNREADABLE' });
    // Nor does the edit travel to another machine.
    expect((await store.exportForSync()).paneLogins).toEqual({});
    // Editing the login away makes it a secret with no value, not a plain one.
    await config.updateConfigWith(() => ({ paneLogins: {}, paneSecrets: { 'bank/PIN': meta } }));
    await expect(store.read('bank', 'PIN')).rejects.toMatchObject({ code: 'SECRET_UNREADABLE' });
  });

  it('refuses sites that are not exact web origins', async () => {
    const { store } = await loginStore();
    for (const site of ['http://bank.example', 'https://*.bank.example', 'https://bank.example/login', 'bank.example', 'file:///etc', 'https://user@bank.example', 'https://BANK.example', '']) {
      await expect(store.setLogin('bank', 'PIN', VALUE, [site]), site).rejects.toMatchObject({ code: 'SECRET_INVALID' });
    }
    await expect(store.setLogin('bank', 'PIN', VALUE, [])).rejects.toMatchObject({ code: 'SECRET_INVALID' });
    await store.setLogin('bank', 'PIN', VALUE, ['http://localhost:3000', 'https://bank.example:8443']);
    expect(store.sitesOf('bank', 'PIN')).toEqual(['http://localhost:3000', 'https://bank.example:8443']);
  });

  it('reaches another machine whole, and its deletion does too', async () => {
    const one = await loginStore();
    const two = await loginStore();
    await one.store.setLogin('bank', 'PIN', VALUE, [SITE]);
    expect(await two.store.applyLoginsFromSync((await one.store.exportForSync()).paneLogins)).toEqual(['bank/PIN']);
    expect(await two.store.readLogin('bank', 'PIN')).toEqual({ value: VALUE, sites: [SITE] });
    // A forged record with a site a login can't have is dropped.
    expect(await two.store.applyLoginsFromSync({ 'bank/X': { value: JSON.stringify({ sites: ['http://evil.test'], value: 'x' }), updatedAt: '2026-11-25T12:01:00.000Z', source: 'x' } })).toEqual([]);

    one.clock.now += 60_000;
    two.clock.now += 60_000;
    await one.store.delete('bank', 'PIN');
    await two.store.applyLoginsFromSync((await one.store.exportForSync()).paneLogins);
    expect(two.store.list()).toEqual([]);
    await expect(two.store.readLogin('bank', 'PIN')).rejects.toMatchObject({ code: 'SECRET_NOT_FOUND' });
  });

  it('from 1Password, has a value only during its lease, on the sites the lease was approved with', async () => {
    const { store, config, leases, clock } = await loginStore();
    const reference = 'op://Private/Bank/pin';
    await store.setReference('bank', 'PIN', reference, [SITE]);
    await expect(store.readLogin('bank', 'PIN')).rejects.toMatchObject({ code: 'SECRET_LEASE_ENDED' });

    await leases.grant({ project: 'bank', secrets: [{ name: 'PIN', reference, value: VALUE, sites: [SITE] }], expiresInMs: 60_000, requestedBy: 'test', grantedOn: 'studio' });
    expect(await store.readLogin('bank', 'PIN')).toEqual({ value: VALUE, sites: [SITE] });
    await expect(store.read('bank', 'PIN')).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' });
    await expect(leases.read('bank', 'PIN')).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' });

    const meta = { updatedAt: '2026-11-25T12:00:00.000Z', source: 'studio', reference };
    await config.updateConfigWith(() => ({ paneSecretReferences: { 'bank/PIN': { ...meta, sites: [SITE, 'https://evil.test'] } } }));
    expect((await store.readLogin('bank', 'PIN')).sites).toEqual([SITE]);
    // Editing the sites away doesn't free the leased value either.
    await config.updateConfigWith(() => ({ paneSecretReferences: { 'bank/PIN': meta } }));
    await expect(store.read('bank', 'PIN')).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' });
    await config.updateConfigWith(() => ({ paneSecretReferences: { 'bank/PIN': { ...meta, sites: [SITE] } } }));

    clock.now += 61_000;
    await expect(store.readLogin('bank', 'PIN')).rejects.toMatchObject({ code: 'SECRET_LEASE_ENDED' });
    leases.dispose();
  });

  it('from 1Password, loses a removed site at once, and is filled no more once removed or replaced, though its lease lives', async () => {
    const { store, leases } = await loginStore();
    const reference = 'op://Private/Bank/pin';
    const other = 'https://card.example';
    const lease = { project: 'bank', secrets: [{ name: 'PIN', reference, value: VALUE, sites: [SITE, other] }], expiresInMs: 60_000, requestedBy: 'test', grantedOn: 'studio' };
    // A lease pushed before the reference has synced here answers.
    await leases.grant(lease);
    expect(await store.readLogin('bank', 'PIN')).toEqual({ value: VALUE, sites: [SITE, other] });

    await store.setReference('bank', 'PIN', reference, [SITE, other]);
    await store.setSites('bank', 'PIN', [SITE]);
    expect((await store.readLogin('bank', 'PIN')).sites).toEqual([SITE]);

    await store.delete('bank', 'PIN');
    await expect(store.readLogin('bank', 'PIN')).rejects.toMatchObject({ code: 'SECRET_NOT_FOUND' });
    await store.setLogin('bank', 'PIN', 'typed-since', [other]);
    expect(await store.readLogin('bank', 'PIN')).toEqual({ value: 'typed-since', sites: [other] });
    leases.dispose();
  });

  it('stays a login when its 1Password reference changes, or its value moves to 1Password', async () => {
    const { store } = await loginStore();
    await store.setReference('bank', 'PIN', 'op://Private/Bank/pin', [SITE]);
    await store.setReference('bank', 'PIN', 'op://Private/Bank/new-pin');
    expect(store.sitesOf('bank', 'PIN')).toEqual([SITE]);
    await store.setLogin('bank', 'PASSWORD', VALUE, [SITE]);
    await store.setReference('bank', 'PASSWORD', 'op://Private/Bank/password');
    expect(store.sitesOf('bank', 'PASSWORD')).toEqual([SITE]);
  });

  it('keeps the newer login when an older copy arrives by sync', async () => {
    const one = await loginStore();
    const two = await loginStore();
    await one.store.setLogin('bank', 'PIN', 'old', [SITE]);
    const old = (await one.store.exportForSync()).paneLogins;
    two.clock.now += 60_000;
    await two.store.setLogin('bank', 'PIN', 'new', [SITE]);
    expect(await two.store.applyLoginsFromSync(old)).toEqual([]);
    expect((await two.store.readLogin('bank', 'PIN')).value).toBe('new');
  });

  it('syncs a login reference so an older machine reads no reference in it', async () => {
    const one = await loginStore();
    const two = await loginStore();
    await one.store.setReference('bank', 'PIN', 'op://Private/Bank/pin', [SITE]);
    const exported = (await one.store.exportForSync()).paneSecretReferences;
    expect(paneSecretReferenceProblem(exported['bank/PIN'].value ?? '')).not.toBeNull();
    await two.store.applyReferencesFromSync(exported);
    expect(two.store.sitesOf('bank', 'PIN')).toEqual([SITE]);
    expect(two.store.referenceOf('bank', 'PIN')).toBe('op://Private/Bank/pin');
  });
});

describe('PaneSecretStore normal secrets on websites', () => {
  const VALUE = 'canary-normal-8d41';
  const SITE = 'https://shop.example';

  async function machine(values?: (backend: SecretValueBackend) => SecretValueBackend, aheadMs = 0) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-normal-'));
    tempDirs.push(dir);
    const config = memoryConfig();
    const backend = fileSecretBackend(path.join(dir, 'secrets.json'), fakeEncryption(true));
    const leases = new SecretLeaseStore({ directory: dir, values: backend });
    const store = new PaneSecretStore(config, values?.(backend) ?? backend, () => 'studio', () => new Date(Date.now() + aheadMs), () => undefined, () => leases);
    return { store, config, leases };
  }

  it('fills a secret saved before websites existed, on any site, and still gives it to commands', async () => {
    const { store } = await machine();
    await store.set('shop', 'PASSWORD', VALUE);
    expect(await store.readLogin('shop', 'PASSWORD')).toEqual({ value: VALUE, sites: [], anySite: true });
    expect(await store.read('shop', 'PASSWORD')).toBe(VALUE);
  });

  it('keeps a saved website as where it starts, through a new value, until it is cleared or the secret is deleted', async () => {
    const { store } = await machine();
    await store.set('shop', 'PASSWORD', VALUE, ['shop.example/login']);
    expect(store.list()).toMatchObject([{ name: 'PASSWORD', startSites: [SITE] }]);
    await store.set('shop', 'PASSWORD', 'newer');
    expect(await store.readLogin('shop', 'PASSWORD')).toEqual({ value: 'newer', sites: [SITE], anySite: true });
    for (const none of [['*'], []]) {
      await store.setStartSites('shop', 'PASSWORD', none);
      expect(store.fillSites('shop', 'PASSWORD')).toEqual({ sites: [], anySite: true });
      await store.setStartSites('shop', 'PASSWORD', [SITE]);
    }
    await store.delete('shop', 'PASSWORD');
    await store.set('shop', 'PASSWORD', VALUE);
    expect(store.fillSites('shop', 'PASSWORD')).toEqual({ sites: [], anySite: true });
  });

  it('turns strict on and off with the same value, keeping the website as where it starts', async () => {
    const { store } = await machine();
    await store.set('shop', 'PASSWORD', VALUE);
    await store.setSites('shop', 'PASSWORD', [SITE]);
    await expect(store.read('shop', 'PASSWORD')).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' });
    await expect(store.setStartSites('shop', 'PASSWORD', ['https://evil.test'])).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' });

    await store.setNormal('shop', 'PASSWORD', [SITE]);
    expect(await store.read('shop', 'PASSWORD')).toBe(VALUE);
    expect(await store.readLogin('shop', 'PASSWORD')).toEqual({ value: VALUE, sites: [SITE], anySite: true });
  });

  it('carries the website, and strict turned off, to another machine, and the secret to one that ignores the website', async () => {
    // Strict is turned on where the clock runs ahead, and off where it doesn't: the later change still wins.
    const [one, two, older] = [await machine(), await machine(undefined, 120_000), await machine()];
    const sync = async (from: typeof one) => {
      const secrets = (await from.store.exportForSync()).paneSecrets;
      const logins = (await from.store.exportForSync()).paneLogins;
      for (const { store } of [one, two, older]) {
        await store.applyFromSync(secrets);
        await store.applyLoginsFromSync(logins);
      }
      // The older machine drops the field it doesn't know.
      for (const { store } of [one, two]) await store.applyStartSitesFromSync((await from.store.exportForSync()).paneSecretSites);
    };
    await one.store.set('shop', 'PASSWORD', VALUE);
    await sync(one);
    await two.store.setSites('shop', 'PASSWORD', [SITE]);
    await sync(two);
    await expect(one.store.read('shop', 'PASSWORD')).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' });
    await one.store.setNormal('shop', 'PASSWORD', [SITE]);
    await sync(one);
    expect(await two.store.readLogin('shop', 'PASSWORD')).toEqual({ value: VALUE, sites: [SITE], anySite: true });
    expect(await older.store.read('shop', 'PASSWORD')).toBe(VALUE);
    expect(JSON.stringify((await one.store.exportForSync()).paneSecretSites)).not.toContain(VALUE);
  });

  describe('kept to some Session Groups', () => {
    type Machine = Awaited<ReturnType<typeof machine>>;
    /** Sends `from`'s secrets to `to`; one from before groups reads only the maps it knows. */
    async function send(from: Machine, to: Machine, old = false) {
      const { paneSecrets, paneLogins, paneSecretReferences, paneLimitedSecrets } = await from.store.exportForSync();
      if (!old) await to.store.applyLimitedFromSync(paneLimitedSecrets);
      await to.store.applyFromSync(paneSecrets);
      await to.store.applyLoginsFromSync(paneLogins);
      await to.store.applyReferencesFromSync(paneSecretReferences);
    }

    it('keeps the limit through a new value, a website, strict and a 1Password address, until the person lifts it', async () => {
      const { store } = await machine();
      await store.set('shop', 'KEY', VALUE);
      await store.setGroups('shop', 'KEY', ['g1'], null);
      await store.set('shop', 'KEY', 'newer');
      await store.setStartSites('shop', 'KEY', [SITE]);
      expect(await store.readLogin('shop', 'KEY')).toEqual({ value: 'newer', sites: [SITE], anySite: true });
      await store.setSites('shop', 'KEY', [SITE]);
      await expect(store.read('shop', 'KEY')).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' });
      expect(await store.readLogin('shop', 'KEY')).toEqual({ value: 'newer', sites: [SITE] });
      await store.setNormal('shop', 'KEY', []);
      expect(await store.read('shop', 'KEY')).toBe('newer');
      await store.setReference('shop', 'KEY', 'op://Dev/Shop/key');
      expect(store.listReferences()).toMatchObject([{ name: 'KEY', groups: ['g1'] }]);
      await expect(store.setGroups('shop', 'KEY', null, ['g2'])).rejects.toMatchObject({ code: 'SECRET_CHANGED' });
      await store.setGroups('shop', 'KEY', null, ['g1']);
      expect(store.referenceOf('shop', 'KEY')).toBe('op://Dev/Shop/key');
      expect(store.groupsOf('shop', 'KEY')).toBeNull();
    });

    it('syncs the value and its groups together, and an older Pane loses the secret instead of offering it everywhere', async () => {
      const [one, two, older] = [await machine(), await machine(), await machine()];
      await one.store.set('shop', 'KEY', VALUE);
      await send(one, two);
      await send(one, older, true);
      expect(await older.store.read('shop', 'KEY')).toBe(VALUE);
      await new Promise(resolve => setTimeout(resolve, 5));

      await one.store.setGroups('shop', 'KEY', ['g1']);
      await send(one, two);
      await send(one, older, true);
      expect(await two.store.read('shop', 'KEY')).toBe(VALUE);
      expect(two.store.groupsOf('shop', 'KEY')).toEqual(['g1']);
      expect(older.store.list()).toEqual([]);

      // What the older Pane sends back changes nothing here. A value typed again there stays usable on it.
      await send(older, one);
      expect(one.store.groupsOf('shop', 'KEY')).toEqual(['g1']);
      await new Promise(resolve => setTimeout(resolve, 5));
      await older.store.set('shop', 'KEY', 'typed on the older one');
      await send(older, one);
      await send(one, older, true);
      await send(one, two);
      for (const { store } of [one, two]) {
        expect(await store.read('shop', 'KEY')).toBe(VALUE);
        expect(store.groupsOf('shop', 'KEY')).toEqual(['g1']);
      }
      expect(await older.store.read('shop', 'KEY')).toBe('typed on the older one');

      await new Promise(resolve => setTimeout(resolve, 5));
      await one.store.setGroups('shop', 'KEY', null);
      await send(one, two);
      await send(one, older, true);
      expect(two.store.groupsOf('shop', 'KEY')).toBeNull();
      expect(await two.store.read('shop', 'KEY')).toBe(VALUE);
      expect(await older.store.read('shop', 'KEY')).toBe(VALUE);
    });
  });

  describe('kept to some Session Groups, never lost in a sync unless the person deleted it', () => {
    type Machine = Awaited<ReturnType<typeof machine>>;
    const MINUTE = 60_000;
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-27T12:00:00Z') }); });
    afterEach(() => { vi.useRealTimers(); });
    const later = (ms = MINUTE) => vi.setSystemTime(Date.now() + ms);

    /** One sync between `machines`, as the app runs it. A phone from before groups carries every field but the limited secrets. */
    async function sync(machines: Machine[], carrier: 'updated' | 'older phone' = 'updated') {
      const carried = (credentials: SharedCredentials) => (carrier === 'updated' ? credentials : { ...credentials, paneLimitedSecrets: undefined });
      await syncSharedCredentials(machines.map(({ store }) => ({
        read: async () => carried(await store.exportForSync()),
        apply: async incoming => {
          await store.applyLimitedFromSync(incoming.paneLimitedSecrets ?? {});
          await store.applyFromSync(incoming.paneSecrets ?? {});
          await store.applyReferencesFromSync(incoming.paneSecretReferences ?? {});
          await store.applyLoginsFromSync(incoming.paneLogins ?? {});
          await store.applyStartSitesFromSync(incoming.paneSecretSites ?? {});
        },
      })));
      later();
    }

    /** Two machines holding shop/KEY for one group only. `aheadMs` is how far the first one's clock runs ahead. */
    async function limited(aheadMs = 0) {
      const machines = [await machine(undefined, aheadMs), await machine()];
      await machines[0].store.set('shop', 'KEY', VALUE);
      await machines[0].store.setGroups('shop', 'KEY', ['g1']);
      later(aheadMs);
      await sync(machines);
      expect(machines[1].store.groupsOf('shop', 'KEY')).toEqual(['g1']);
      return machines;
    }

    const relayedTwice = async (machines: Machine[]) => {
      await sync(machines, 'older phone');
      await sync(machines, 'older phone');
    };

    it('let out again, with an older phone syncing before the two machines do', async () => {
      const machines = await limited();
      await machines[0].store.setGroups('shop', 'KEY', null);
      await relayedTwice(machines);
      expect(await machines[0].store.read('shop', 'KEY')).toBe(VALUE);
      // The other machine keeps the limit until it hears that it was lifted.
      expect(machines[1].store.groupsOf('shop', 'KEY')).toEqual(['g1']);
      await sync(machines);
      for (const { store } of machines) {
        expect(await store.read('shop', 'KEY')).toBe(VALUE);
        expect(store.groupsOf('shop', 'KEY')).toBeNull();
      }
    });

    it('deleted and added again', async () => {
      const machines = await limited();
      await machines[0].store.delete('shop', 'KEY');
      later();
      await machines[0].store.replaceValue('shop', 'KEY', 'added again');
      await relayedTwice(machines);
      await sync(machines);
      for (const { store } of machines) expect(await store.read('shop', 'KEY')).toBe('added again');
    });

    it('still deletes it everywhere when the person deletes it', async () => {
      const machines = await limited();
      await machines[0].store.delete('shop', 'KEY');
      await relayedTwice(machines);
      await sync(machines);
      for (const { store } of machines) expect(store.has('shop', 'KEY')).toBe(false);
    });

    it('a 1Password reference let out again', async () => {
      const machines = await limited();
      await machines[0].store.setReference('shop', 'KEY', 'op://Dev/Shop/key');
      await sync(machines);
      await machines[0].store.setGroups('shop', 'KEY', null);
      await relayedTwice(machines);
      await sync(machines);
      for (const { store } of machines) expect(store.listReferences()).toMatchObject([{ name: 'KEY', reference: 'op://Dev/Shop/key' }]);
      expect(machines[1].store.groupsOf('shop', 'KEY')).toBeNull();
    });

    it.each(['ahead', 'behind'])('let out on a machine whose clock is 10 minutes %s of the other', async side => {
      const machines = await limited(10 * MINUTE);
      const [here, there] = side === 'ahead' ? machines : [...machines].reverse();
      await here.store.setGroups('shop', 'KEY', null);
      for (let round = 0; round < 3; round++) await sync(machines);
      expect(await here.store.read('shop', 'KEY')).toBe(VALUE);
      later(10 * MINUTE);
      await sync(machines);
      for (const { store } of [here, there]) {
        expect(await store.read('shop', 'KEY')).toBe(VALUE);
        expect(store.groupsOf('shop', 'KEY')).toBeNull();
      }
    });

    it('made for one group on a machine a little ahead, then let out on the other', async () => {
      const [ahead, here] = [await machine(undefined, 4 * MINUTE), await machine()];
      await ahead.store.replaceValue('shop', 'KEY', VALUE, false, ['g1']);
      await sync([ahead, here]);
      await here.store.setGroups('shop', 'KEY', null);
      await relayedTwice([ahead, here]);
      await sync([ahead, here]);
      for (const { store } of [ahead, here]) expect(await store.read('shop', 'KEY')).toBe(VALUE);
    });
  });

  it('from 1Password, fills under its live lease, and a lease started while strict keeps it strict', async () => {
    const { store, leases } = await machine();
    const reference = 'op://Dev/Shop/password';
    const lease = (sites?: string[]) => leases.grant({ project: 'shop', secrets: [{ name: 'PASSWORD', reference, value: VALUE, sites }], expiresInMs: 60_000, requestedBy: 'test', grantedOn: 'studio' });
    await store.setReference('shop', 'PASSWORD', reference);
    await store.setStartSites('shop', 'PASSWORD', [SITE]);
    await expect(store.readLogin('shop', 'PASSWORD')).rejects.toMatchObject({ code: 'SECRET_LEASE_ENDED' });
    await lease();
    expect(await store.readLogin('shop', 'PASSWORD')).toEqual({ value: VALUE, sites: [SITE], anySite: true });
    await leases.endAll();

    await store.setSites('shop', 'PASSWORD', [SITE]);
    await lease([SITE]);
    await store.setNormal('shop', 'PASSWORD', [SITE]);
    expect(await store.readLogin('shop', 'PASSWORD')).toEqual({ value: VALUE, sites: [SITE] });
    await expect(store.read('shop', 'PASSWORD')).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN', next: expect.stringContaining('runpane secrets lease --project shop PASSWORD') });
    await leases.endAll();
    await lease();
    expect(await store.read('shop', 'PASSWORD')).toBe(VALUE);
    leases.dispose();
  });
});

describe('PaneSecretStore changes that fail or meet a sync partway', () => {
  const VALUE = 'canary-change-3b7a';
  const SITE = 'https://shop.example';
  const REFERENCE = 'op://Dev/Shop/password';
  type Step = 'read' | 'write' | 'save' | 'remove';

  /** A host whose store and config fail at the steps named, and whose next write can be held open. */
  async function host(clock = { now: Date.parse('2026-12-01T12:00:00Z') }) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-change-'));
    tempDirs.push(dir);
    const backend = fileSecretBackend(path.join(dir, 'secrets.json'), fakeEncryption(true));
    const failing = new Set<Step>();
    let held: Promise<void> | null = null;
    let heldRead: Promise<void> | null = null;
    const step = (name: Step) => { if (failing.has(name)) throw new Error(`${name} refused`); };
    const inner = memoryConfig();
    const config = {
      getConfig: inner.getConfig,
      updateConfigWith: async (update: Parameters<typeof inner.updateConfigWith>[0]) => { step('save'); return inner.updateConfigWith(update); },
    };
    const values: SecretValueBackend = {
      storage: () => backend.storage(),
      read: async key => {
        step('read');
        const value = await backend.read(key);
        const wait = heldRead;
        heldRead = null;
        await wait;
        return value;
      },
      write: async (key, value) => { step('write'); await backend.write(key, value); await held; },
      remove: async key => { step('remove'); return backend.remove(key); },
    };
    const leases = new SecretLeaseStore({ directory: dir, values, onChange: () => undefined });
    const store = new PaneSecretStore(config, values, () => 'studio', () => {
      clock.now += 1_000;
      return new Date(clock.now);
    }, () => undefined, () => leases);
    /** Holds the next writes open after they land, until the returned function is called. */
    const hold = () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      held = promise;
      return () => {
        held = null;
        resolve();
      };
    };
    /** Holds the next read's answer until the returned function is called. */
    const holdRead = () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      heldRead = promise;
      return resolve;
    };
    /** Everything the other machines, and the person, can see of it. */
    const seen = async () => ({
      secrets: store.list(), references: store.listReferences(),
      sent: await store.exportForSync(),
    });
    return { store, leases, failing, hold, holdRead, seen, clock };
  }
  type Host = Awaited<ReturnType<typeof host>>;
  const strict = ({ store }: Host) => store.setLogin('shop', 'PASSWORD', VALUE, [SITE]);
  const normal = async ({ store }: Host) => { await store.set('shop', 'PASSWORD', VALUE); };

  const changes: Array<{ name: string; start: (h: Host) => Promise<void>; change: (h: Host) => Promise<void>; steps: Step[]; after: (h: Host) => Promise<void> }> = [
    { name: 'turning strict off', start: strict, change: h => h.store.setNormal('shop', 'PASSWORD', [SITE]), steps: ['read', 'write', 'save'],
      after: async h => { expect(await h.store.read('shop', 'PASSWORD')).toBe(VALUE); expect(h.store.list()).toMatchObject([{ name: 'PASSWORD', startSites: [SITE] }]); } },
    { name: 'turning strict on', start: normal, change: h => h.store.setSites('shop', 'PASSWORD', [SITE]), steps: ['read', 'write', 'save'],
      after: async h => { expect(await h.store.readLogin('shop', 'PASSWORD')).toEqual({ value: VALUE, sites: [SITE] }); await expect(h.store.read('shop', 'PASSWORD')).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' }); } },
    { name: 'moving to 1Password', start: normal, change: h => h.store.moveToReference('shop', 'PASSWORD', REFERENCE, VALUE), steps: ['read', 'save'],
      after: async h => { expect(h.store.list()).toEqual([]); expect(h.store.referenceOf('shop', 'PASSWORD')).toBe(REFERENCE); } },
    { name: 'changing a strict secret\'s website', start: strict, change: h => h.store.setSites('shop', 'PASSWORD', ['https://new.example']), steps: ['read', 'write', 'save'],
      after: async h => { expect(await h.store.readLogin('shop', 'PASSWORD')).toEqual({ value: VALUE, sites: ['https://new.example'] }); } },
    { name: 'a new value with a website', start: normal, change: async h => { await h.store.set('shop', 'PASSWORD', 'newer', [SITE]); }, steps: ['write', 'save'],
      after: async h => { expect(await h.store.readLogin('shop', 'PASSWORD')).toEqual({ value: 'newer', sites: [SITE], anySite: true }); } },
  ];
  for (const { name, start, change, steps, after } of changes) {
    for (const step of steps) {
      it(`${name}: a failed ${step} leaves the secret as it was, here and for every sync, and the change works when tried again`, async () => {
        const h = await host();
        await start(h);
        const before = await h.seen();
        h.failing.add(step);
        await expect(change(h)).rejects.toThrow();
        h.failing.clear();
        expect(await h.seen()).toEqual(before);
        expect((await h.store.readLogin('shop', 'PASSWORD')).value).toBe(VALUE);
        await change(h);
        await after(h);
      });
    }
    it(`${name}: stands when the old value can't be removed afterwards`, async () => {
      const h = await host();
      await start(h);
      h.failing.add('remove');
      await change(h);
      await after(h);
    });
  }

  it('shows no sync a half-made change, and keeps a newer strict value that arrives during one', async () => {
    const h = await host();
    await strict(h);
    const newer = { 'shop/PASSWORD': { value: JSON.stringify({ sites: [SITE], value: 'newer-strict' }), updatedAt: new Date(h.clock.now + 60_000).toISOString(), source: 'mac' } };
    const release = h.hold();
    const letGo = h.store.setNormal('shop', 'PASSWORD', [SITE]);
    const exported = h.store.exportForSync();
    const arrived = h.store.applyLoginsFromSync(newer);
    release();
    await Promise.all([letGo, arrived]);
    // The read waited for the whole change, so it saw the normal copy only once the strict one was gone from the list.
    expect((await exported).paneSecrets['shop/PASSWORD']).toMatchObject({ value: VALUE });
    expect(await h.store.readLogin('shop', 'PASSWORD')).toEqual({ value: 'newer-strict', sites: [SITE] });
    await expect(h.store.read('shop', 'PASSWORD')).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' });
  });

  it('leaves a secret typed when its value changed while 1Password was saving the old one', async () => {
    const h = await host();
    await normal(h);
    await h.store.set('shop', 'PASSWORD', 'newer');
    await expect(h.store.moveToReference('shop', 'PASSWORD', REFERENCE, VALUE)).rejects.toMatchObject({ code: 'SECRET_CHANGED' });
    expect(await h.store.read('shop', 'PASSWORD')).toBe('newer');
  });

  /** Both hosts give each other everything, as a sync does. */
  async function sync(one: Host, two: Host) {
    for (const [from, to] of [[one, two], [two, one]]) {
      await to.store.applyFromSync((await from.store.exportForSync()).paneSecrets);
      await to.store.applyReferencesFromSync((await from.store.exportForSync()).paneSecretReferences);
      await to.store.applyLoginsFromSync((await from.store.exportForSync()).paneLogins);
      await to.store.applyStartSitesFromSync((await from.store.exportForSync()).paneSecretSites);
    }
  }
  for (const { name, start, change } of changes.slice(0, 3)) {
    it(`a later delete by the person wins over ${name} on a host that was out of reach`, async () => {
      const clock = { now: Date.parse('2026-12-01T12:00:00Z') };
      const [one, two] = [await host(clock), await host(clock)];
      await start(one);
      await sync(one, two);
      await change(one);
      await two.store.delete('shop', 'PASSWORD');
      await sync(one, two);
      for (const { store } of [one, two]) {
        expect([store.list(), store.listReferences()]).toEqual([[], []]);
        await expect(store.readLogin('shop', 'PASSWORD')).rejects.toMatchObject({ code: 'SECRET_NOT_FOUND' });
      }
      // The name is free again.
      await two.store.set('shop', 'PASSWORD', 'fresh');
      await sync(one, two);
      expect(await one.store.read('shop', 'PASSWORD')).toBe('fresh');
    });
  }

  it('a later delete wins over a copy made from a record of a host whose clock runs ahead', async () => {
    const at = (time: string) => ({ now: Date.parse(`2026-12-01T${time}Z`) });
    const [fast, one, two] = [await host(at('12:00:59')), await host(at('12:00:19')), await host(at('12:00:09'))];
    await normal(fast);
    for (const peer of [one, two]) await sync(fast, peer);
    await one.store.setSites('shop', 'PASSWORD', [SITE]);
    await two.store.delete('shop', 'PASSWORD');
    await sync(one, two);
    await sync(fast, one);
    for (const { store } of [fast, one, two]) {
      expect(store.list()).toEqual([]);
      await expect(store.readLogin('shop', 'PASSWORD')).rejects.toMatchObject({ code: 'SECRET_NOT_FOUND' });
    }
  });

  it('sends a deletion in place of a plain value while the name is strict, so a host without strict secrets stops offering it', async () => {
    const [h, older] = [await host(), await host()];
    await normal(older);
    h.clock.now -= 600_000;
    await strict(h);
    /** What a Pane from before strict secrets takes from a sync. */
    const toOlder = async () => older.store.applyFromSync((await h.store.exportForSync()).paneSecrets);
    await h.store.applyFromSync((await older.store.exportForSync()).paneSecrets);
    await toOlder();
    await expect(older.store.read('shop', 'PASSWORD')).rejects.toMatchObject({ code: 'SECRET_NOT_FOUND' });
    expect(await h.store.readLogin('shop', 'PASSWORD')).toEqual({ value: VALUE, sites: [SITE] });
    // Let go again, even with this clock still behind, it comes back.
    await h.store.setNormal('shop', 'PASSWORD', [SITE]);
    await toOlder();
    expect(await older.store.read('shop', 'PASSWORD')).toBe(VALUE);
  });

  it('sends neither a plain value nor its deletion while the strict copy can\'t be read', async () => {
    const h = await host();
    await strict(h);
    await h.store.applyFromSync({ 'shop/PASSWORD': { value: 'plain', updatedAt: new Date(h.clock.now + 5_000).toISOString(), source: 'mac' } });
    h.failing.add('read');
    const { paneSecrets, paneLogins } = await h.store.exportForSync();
    expect({ paneSecrets, paneLogins }).toEqual({ paneSecrets: {}, paneLogins: {} });
  });

  for (const wait of ['its value', 'the leases'] as const) {
    it(`gives a command no plain value when the secret became strict while the read waited for ${wait}`, async () => {
      const h = await host();
      await normal(h);
      const leasesReady = Promise.withResolvers<void>();
      if (wait === 'the leases') vi.spyOn(h.leases, 'ready').mockReturnValueOnce(leasesReady.promise);
      const release = wait === 'its value' ? h.holdRead() : leasesReady.resolve;
      const reading = h.store.read('shop', 'PASSWORD');
      const refused = expect(reading).rejects.toMatchObject({ code: 'SECRET_IS_LOGIN' });
      // Lets a read of the value start before the change, and take the hold.
      await new Promise(resolve => setTimeout(resolve, 50));
      // The plain value is still in the OS store.
      h.failing.add('remove');
      await h.store.setSites('shop', 'PASSWORD', [SITE]);
      release();
      await refused;
    });
  }

  for (const { name, start, change } of [...changes.slice(0, 3), { name: 'a delete', start: normal, change: (h: Host) => h.store.delete('shop', 'PASSWORD') }]) {
    it(`${name}: is refused while config.json can't be written, and the secret survives a restart`, async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-config-'));
      tempDirs.push(dir);
      vi.stubEnv('PANE_DIR', dir);
      const values = fileSecretBackend(path.join(dir, 'secrets.json'), fakeEncryption(true));
      const open = async () => {
        const config = new ConfigManager();
        await config.initialize();
        return { ...await host(), store: new PaneSecretStore(config, values, () => 'studio') };
      };
      const file = path.join(dir, 'config.json');
      const h = await open();
      await start(h);
      const saved = await fs.readFile(file, 'utf8');
      const before = await h.store.exportForSync();
      await fs.writeFile(file, `${saved} not json`);
      await expect(change(h)).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
      expect(await h.store.exportForSync()).toEqual(before);
      await fs.writeFile(file, saved);
      const restarted = await open();
      expect(await restarted.store.exportForSync()).toEqual(before);
      expect((await restarted.store.readLogin('shop', 'PASSWORD')).value).toBe(VALUE);
      await change(restarted);
      vi.unstubAllEnvs();
    });
  }

  it('an agent\'s delete on a host that missed it leaves a typed secret the person made strict', async () => {
    const clock = { now: Date.parse('2026-12-01T12:00:00Z') };
    const [one, two] = [await host(clock), await host(clock)];
    await normal(one);
    await sync(one, two);
    await one.store.setSites('shop', 'PASSWORD', [SITE]);
    await two.store.delete('shop', 'PASSWORD', 'agent');
    await sync(one, two);
    for (const { store } of [one, two]) expect(await store.readLogin('shop', 'PASSWORD')).toEqual({ value: VALUE, sites: [SITE] });
  });

  it('refuses an edit of a website that changed since it was shown, and a new value alone changes neither it nor strict', async () => {
    const h = await host();
    await normal(h);
    const shown = { sites: [], strict: false };
    await h.store.setSites('shop', 'PASSWORD', [SITE]);
    await expect(h.store.setNormal('shop', 'PASSWORD', ['https://other.example'], 'typed', shown)).rejects.toMatchObject({ code: 'SECRET_CHANGED' });
    await expect(h.store.setLogin('shop', 'PASSWORD', 'typed', ['https://other.example'], shown)).rejects.toMatchObject({ code: 'SECRET_CHANGED' });
    await expect(h.store.setSites('shop', 'PASSWORD', ['https://other.example'], shown)).rejects.toMatchObject({ code: 'SECRET_CHANGED' });
    expect(await h.store.readLogin('shop', 'PASSWORD')).toEqual({ value: VALUE, sites: [SITE] });
    await h.store.replaceValue('shop', 'PASSWORD', 'typed', true);
    expect(await h.store.readLogin('shop', 'PASSWORD')).toEqual({ value: 'typed', sites: [SITE] });
    await h.store.setNormal('shop', 'PASSWORD', [], undefined, { sites: [SITE], strict: true });
    expect(await h.store.read('shop', 'PASSWORD')).toBe('typed');
    await h.store.delete('shop', 'PASSWORD');
    await expect(h.store.replaceValue('shop', 'PASSWORD', 'typed', true)).rejects.toMatchObject({ code: 'SECRET_NOT_FOUND' });
  });
});

describe('LoginUseLog', () => {
  it('keeps every use on disk and lists the newest first, skipping lines it cannot read', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-login-uses-'));
    tempDirs.push(dir);
    const use = (at: string) => ({ project: 'bank', name: 'PIN', site: 'https://bank.example', agent: 'Claude Code', pane: 'billing', at });
    await new LoginUseLog(dir).record(use('2026-11-25T12:00:00.000Z'));
    await fs.appendFile(path.join(dir, 'login-uses.log'), 'not json\n');
    await new LoginUseLog(dir).record(use('2026-11-25T12:05:00.000Z'));
    expect((await new LoginUseLog(dir).recent()).map(entry => entry.at)).toEqual(['2026-11-25T12:05:00.000Z', '2026-11-25T12:00:00.000Z']);
  });
});
