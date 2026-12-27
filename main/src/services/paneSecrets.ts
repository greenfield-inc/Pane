import { safeStorage as electronSafeStorage } from 'electron';
import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { PaneError, reasonOf } from '../../../shared/paneError';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import {
  loginSiteOrigin,
  loginSitesProblem,
  paneSecretKey,
  paneSecretNameProblem,
  paneSecretProjectProblem,
  paneSecretReferenceProblem,
  parsePaneSecretKey,
  secretLeaseRenewCommand,
  type PaneSecretReferenceSummary,
  type PaneSecretStorage,
  type PaneSecretSummary,
  type PaneSecretWebsite,
} from '../../../shared/types/paneSecrets';
import type { SharedCredential } from '../../../shared/types/sharedCredentials';
import { SecretLeaseStore } from './secretLeases';
import type { AppConfig } from '../types/config';
import type { ConfigManager } from './configManager';
import { getPaneEventSink, getRuntimeConfigManager } from '../core/runtime';
import { getAppDirectory } from '../utils/appDirectory';
import { localHostLabel } from '../utils/computerName';
import { decodeLogin, encodeLogin, LoginUseLog, secretIsLogin, type StoredLogin } from './paneLogins';
import { decodeLimited, decodeLimitedFromSync, encodeLimited, encodeLimitedForSync, secretIsLimited } from './limitedSecrets';
import { KeychainItemMissing, paneKeychainService, systemKeychain, type Keychain } from './keychain';

/** Index record for one secret, kept in config.json. Never holds the value. */
export interface PaneSecretMeta {
  updatedAt: string;
  /** Host where it was last set or deleted. */
  source: string;
  /** Present when the secret was deleted, so an older copy on another host cannot bring it back. */
  deleted?: true;
}

/** Index record for a secret whose value lives in 1Password, kept in config.json under `paneSecretReferences`. */
export interface PaneSecretReferenceMeta extends PaneSecretMeta {
  /** `op://<vault>/<item>/<field>`; absent once removed. */
  reference?: string;
  /** Present on a strict secret (a login): the only origins it may be filled on. */
  sites?: string[];
}

/** Index record for a typed strict secret (a login), kept in config.json under `paneLogins`. */
export interface PaneLoginMeta extends PaneSecretMeta {
  sites?: string[];
}

/** Where agents start with a normal secret, typed or from 1Password, kept in config.json under `paneSecretSites`. It limits nothing. */
export interface PaneSecretSitesMeta extends PaneSecretMeta {
  sites?: string[];
}

/**
 * Index record for a secret of any kind that works only in some Session Groups, kept in config.json under
 * `paneLimitedSecrets`. A kind of its own, so a Pane from before it has no copy it could offer to every group.
 */
export interface PaneLimitedSecretMeta extends PaneSecretReferenceMeta {
  /** Ids of the groups it works in. A deleted group's id stays, and matches no Session. */
  groups?: string[];
}

/** The indexes for secrets that work everywhere: typed, typed and strict, or from 1Password. */
const SHARED_KINDS = ['paneSecrets', 'paneLogins', 'paneSecretReferences'] as const;
/** The config.json indexes that can hold a secret of one name. */
const SECRET_KINDS = [...SHARED_KINDS, 'paneLimitedSecrets'] as const;
const SECRET_INDEXES = [...SECRET_KINDS, 'paneSecretSites'] as const;
type SecretKind = (typeof SECRET_KINDS)[number];
type TypedKind = Exclude<SecretKind, 'paneSecretReferences'>;

/** The groups a change limits a secret to, or null for every group. Left out, the secret works where it did. */
type SecretGroups = readonly string[] | null;

/** A typed value or a 1Password address, and the only sites it may be filled on when it is strict. */
type SecretContent = ({ value: string } | { reference: string }) & { sites?: string[] };

/** One change to a secret, made whole by one config write. */
interface SecretChange {
  /** What the secret is from now on. Absent when only where agents start with it changes. */
  to?: SecretContent;
  /** Where agents start with it from now on; absent keeps what is saved. */
  start?: string[];
  groups?: SecretGroups;
}

/** Where a secret may be filled: only on `sites`, or on any site with `sites` as where it starts. */
export interface FillSites {
  sites: string[];
  anySite?: true;
}

/** Where values live: the macOS keychain, or one 0600 file elsewhere. Addressed by `<project>/<NAME>`. */
export interface SecretValueBackend {
  storage(): PaneSecretStorage;
  read(key: string): Promise<string>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Encryption for the file backend; Electron's async safeStorage API in the app. */
export interface SecretEncryption {
  available(): boolean;
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

const MAX_VALUE_BYTES = 64 * 1024;
/** How far ahead of this host's clock a synced reference's time may be. */
const MAX_CLOCK_AHEAD_MS = 5 * 60_000;

/** UTF-8 bytes per keychain item: `security -i` splits a command line at about 4 KB, and the value goes as hex. */
const KEYCHAIN_PART_BYTES = 1024;
/** Starts the main item of a value stored in parts; no text a person types starts with NUL. */
const PARTS_MARKER = '\u0000pane-parts:';

/** `value` cut into pieces of at most `limit` UTF-8 bytes, never inside a character. */
function splitUtf8(value: string, limit: number): string[] {
  const parts: string[] = [];
  let current = '';
  let bytes = 0;
  for (const char of value) {
    const size = Buffer.byteLength(char);
    if (bytes + size > limit) {
      parts.push(current);
      current = '';
      bytes = 0;
    }
    current += char;
    bytes += size;
  }
  return [...parts, current];
}

/**
 * Values in the login keychain under Pane's per-data-dir service, account `secret:<project>/<NAME>`.
 * A value longer than one item holds is written as parts (`secret:<key>#<generation>.<n>`) first,
 * then a main item that lists them, so a failed write leaves the earlier value whole.
 */
export function keychainSecretBackend(keychain: Keychain, service: string): SecretValueBackend {
  const account = (key: string) => `secret:${key}`;
  const partAccount = (key: string, generation: string, index: number) => `secret:${key}#${generation}.${index}`;
  const partsOf = (main: string): { generation: string; count: number } | null => {
    const match = main.startsWith(PARTS_MARKER) ? /^([0-9a-z]+):(\d+)$/.exec(main.slice(PARTS_MARKER.length)) : null;
    return match ? { generation: match[1], count: Number(match[2]) } : null;
  };
  /** Removes the parts; an item already gone counts as removed, any other failure is thrown. */
  const removeParts = async (key: string, parts: { generation: string; count: number }) => {
    const results = await Promise.allSettled(
      Array.from({ length: parts.count }, (_, index) => keychain.remove(service, partAccount(key, parts.generation, index))),
    );
    const failed = results.find(result => result.status === 'rejected' && !(result.reason instanceof KeychainItemMissing));
    if (failed?.status === 'rejected') throw failed.reason;
  };
  /** The parts the main item lists, or null when there is no main item or it holds the value itself. */
  const currentParts = async (key: string) => {
    try {
      return partsOf(await keychain.read(service, account(key)));
    } catch (error) {
      if (error instanceof KeychainItemMissing) return null;
      throw error;
    }
  };
  return {
    storage: () => ({ kind: 'keychain', encrypted: true }),
    async read(key) {
      const main = await keychain.read(service, account(key));
      const parts = partsOf(main);
      if (!parts) return main;
      const pieces = await Promise.all(Array.from({ length: parts.count }, (_, index) => keychain.read(service, partAccount(key, parts.generation, index))));
      return pieces.join('');
    },
    async write(key, value) {
      const previous = await currentParts(key);
      const pieces = splitUtf8(value, KEYCHAIN_PART_BYTES);
      if (pieces.length === 1 && !value.startsWith(PARTS_MARKER)) {
        await keychain.write(service, account(key), value);
      } else {
        const generation = randomBytes(6).toString('hex');
        const parts = { generation, count: pieces.length };
        try {
          for (const [index, piece] of pieces.entries()) await keychain.write(service, partAccount(key, generation, index), piece);
          await keychain.write(service, account(key), `${PARTS_MARKER}${generation}:${pieces.length}`);
        } catch (error) {
          await removeParts(key, parts).catch(() => undefined);
          throw error;
        }
      }
      // Nothing points at the earlier parts now. One that cannot be removed keeps the earlier value.
      if (previous) await removeParts(key, previous).catch(() => undefined);
    },
    async remove(key) {
      // Parts first: the main item is the only record of them, so it goes last.
      const previous = await currentParts(key);
      if (previous) await removeParts(key, previous);
      try {
        await keychain.remove(service, account(key));
      } catch (error) {
        if (!(error instanceof KeychainItemMissing)) throw error;
      }
    },
  };
}

interface SecretFile {
  version: 1;
  values: Record<string, { encrypted: boolean; data: string }>;
}

const secretFileSchema = boundary.object({
  values: boundary.record(boundary.object({ encrypted: boundary.boolean, data: boundary.string })),
});

/**
 * Values in one 0600 JSON file. Each value is encrypted with `encryption` when the OS
 * offers it (DPAPI on Windows, the keyring on desktop Linux), and kept as plain text
 * with `encrypted: false` when it does not, as on a headless Linux host.
 */
export function fileSecretBackend(filePath: string, encryption: SecretEncryption): SecretValueBackend {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work, work);
    queue = run.catch(() => undefined);
    return run;
  };

  const load = async (): Promise<SecretFile> => {
    const text = await fs.readFile(filePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (text === null) return { version: 1, values: {} };
    return { version: 1, values: decodeBoundary(JSON.parse(text), secretFileSchema).values };
  };

  const save = async (file: SecretFile) => {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${process.pid}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(file)}\n`, { mode: 0o600 });
    await fs.chmod(temporary, 0o600);
    await fs.rename(temporary, filePath);
  };

  return {
    storage: () => ({ kind: 'file', encrypted: encryption.available() }),
    read: key => serial(async () => {
      const entry = (await load()).values[key];
      if (!entry) throw new Error('No value is stored for it on this host');
      return entry.encrypted ? await encryption.decrypt(Buffer.from(entry.data, 'base64')) : entry.data;
    }),
    write: (key, value) => serial(async () => {
      const file = await load();
      const encrypted = encryption.available();
      file.values[key] = { encrypted, data: encrypted ? (await encryption.encrypt(value)).toString('base64') : value };
      await save(file);
    }),
    remove: key => serial(async () => {
      const file = await load();
      if (!(key in file.values)) return;
      delete file.values[key];
      await save(file);
    }),
  };
}

/**
 * Electron's safeStorage, or no encryption outside Electron. Linux's `basic_text` backend counts as none.
 * Writes use the async API (the sync one is removed in Electron 46); a value the async API cannot
 * decrypt is read with the sync one, so values written before the move keep reading.
 */
function electronSecretEncryption(): SecretEncryption {
  type SafeStorage = Electron.SafeStorage;
  const safeStorage: SafeStorage | null = electronSafeStorage ?? null;
  const available = () => {
    if (!safeStorage?.isEncryptionAvailable()) return false;
    return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
  };
  return {
    available,
    encrypt: async text => {
      if (!safeStorage) throw new Error('Encryption is not available');
      return safeStorage.encryptStringAsync(text);
    },
    decrypt: async data => {
      if (!safeStorage) throw new Error('Encryption is not available');
      try {
        return (await safeStorage.decryptStringAsync(data)).result;
      } catch {
        // Written by the sync API before the move. Electron 46 removes it: re-encrypt such values before upgrading.
        return safeStorage.decryptString(data);
      }
    },
  };
}

/** The value store for this host: the keychain on macOS, the file elsewhere. */
export function systemSecretBackend(appDirectory: string, platform: string = process.platform): SecretValueBackend {
  if (platform === 'darwin') return keychainSecretBackend(systemKeychain(platform), paneKeychainService(appDirectory));
  return fileSecretBackend(path.join(appDirectory, 'secrets.json'), electronSecretEncryption());
}

/**
 * A reference read back from config.json passes the same check as one the person set: an edited
 * file can't point a name at text op would expand (a `$`, braces) or that isn't a reference at all.
 */
function usableReference(reference: string | undefined): reference is string {
  return reference !== undefined && paneSecretReferenceProblem(reference) === null;
}

/** Where a typed login's value is kept. No project has a colon, so it never meets a plain secret's. */
const loginValueKey = (key: string) => `login:${key}`;
const limitedValueKey = (key: string) => `limited:${key}`;
const typedValueKey = (kind: TypedKind, key: string) => (kind === 'paneLogins' ? loginValueKey(key) : kind === 'paneLimitedSecrets' ? limitedValueKey(key) : key);

/** What a change of `to` lists and stores: a limited secret is one kind, whatever it holds. */
interface ListedContent {
  kind: SecretKind;
  record: Pick<PaneLimitedSecretMeta, 'reference' | 'sites' | 'groups'>;
  /** What its value is stored as; none for a 1Password address. */
  stored?: string;
}

function listedAs(to: SecretContent, groups: SecretGroups): ListedContent {
  const sites = to.sites && { sites: to.sites };
  if ('reference' in to) {
    const record = { reference: to.reference, ...sites };
    return groups ? { kind: 'paneLimitedSecrets', record: { ...record, groups: [...groups] } } : { kind: 'paneSecretReferences', record };
  }
  if (groups) return { kind: 'paneLimitedSecrets', record: { ...sites, groups: [...groups] }, stored: encodeLimited({ value: to.value, ...sites }) };
  return to.sites ? { kind: 'paneLogins', record: { sites: to.sites }, stored: encodeLogin({ sites: to.sites, value: to.value }) } : { kind: 'paneSecrets', record: {}, stored: to.value };
}

/** Sites read back from config.json or a sync, when they are ones a login can have. */
function usableSites(sites: readonly string[] | undefined): string[] | null {
  return sites && loginSitesProblem(sites) === null ? [...sites] : null;
}

/** How a login reference syncs: its address, then one site a line. A host from before logins reads no reference in it. */
function encodeReference(reference: string, sites: readonly string[] | undefined): string {
  return [reference, ...(sites ?? [])].join('\n');
}

function decodeReference(text: string): { reference: string; sites?: string[] } | null {
  const [reference, ...sites] = text.split('\n');
  if (paneSecretReferenceProblem(reference)) return null;
  if (sites.length === 0) return { reference };
  return loginSitesProblem(sites) ? null : { reference, sites };
}

/** The websites a normal secret starts at; none means any website. */
function startingSites(sites: readonly string[]): string[] {
  return sites.length > 0 ? checkedSites(sites) : [];
}

/** A limited secret's stored text as a login, or null when it isn't one. */
function limitedLogin(text: string): StoredLogin | null {
  const stored = decodeLimited(text);
  return stored?.sites ? { value: stored.value, sites: stored.sites } : null;
}

function checkedSites(sites: readonly string[]): string[] {
  const unique = [...new Set(sites)];
  const problem = loginSitesProblem(unique);
  if (problem) throw invalidSecret(problem);
  return unique;
}

/** Websites as an agent typed them, as exact origins. None, or `*` alone, means any website, which saves none. */
function typedSites(typed: readonly string[]): string[] {
  if (typed.length === 0 || (typed.length === 1 && typed[0].trim() === '*')) return [];
  return checkedSites(typed.map(site => loginSiteOrigin(site) ?? site));
}

export function secretNotFound(project: string, name: string): PaneError {
  return new PaneError(
    'SECRET_NOT_FOUND',
    `No secret ${paneSecretKey(project, name)} on this machine yet.`,
    'Run `runpane secrets request`, or open Pane on a desktop connected to this machine so it syncs.',
  );
}

function invalidSecret(message: string): PaneError {
  return new PaneError('SECRET_INVALID', `${message} Nothing was changed.`, 'See `runpane secrets --help` for the naming rules.');
}

function checkValue(value: string): void {
  if (!value) throw invalidSecret('A secret value cannot be empty.');
  if (Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES) throw invalidSecret('A secret value can be at most 64 KiB.');
}

function secretIsReference(project: string, name: string): PaneError {
  return new PaneError(
    'SECRET_IS_REFERENCE',
    `${paneSecretKey(project, name)} comes from 1Password, so Pane does not store a value for it. Nothing was changed.`,
    `Run \`${secretLeaseRenewCommand(project, [name])}\` to use it, or remove the reference in Settings → Secrets first.`,
  );
}

function secretChanged(project: string, name: string): PaneError {
  return new PaneError('SECRET_CHANGED', `${paneSecretKey(project, name)} was changed somewhere else in the meantime. Nothing was saved.`, 'Check what it says now, then make your change again.');
}

export function validatePaneSecretAddress(project: string, name: string): void {
  const problem = paneSecretProjectProblem(project) ?? paneSecretNameProblem(name);
  if (problem) throw invalidSecret(problem);
}

type SecretConfig = Pick<ConfigManager, 'getConfig' | 'updateConfigWith'>;

function isNewer(candidate: SharedCredential, current: PaneSecretMeta | undefined): boolean {
  return !current || Date.parse(candidate.updatedAt) > Date.parse(current.updatedAt);
}

/**
 * Pane secrets on this host: an index in config.json (`paneSecrets`) and values in
 * the OS store. Changing the index emits config-updated, which starts a sync with
 * the other saved hosts. No method logs, returns in an error, or stores a value
 * anywhere but the value backend.
 */
export class PaneSecretStore {
  private queue: Promise<unknown> = Promise.resolve();
  /** Values by key and `updatedAt`, so a sync reads the OS store only for a changed secret. */
  private readonly known = new Map<string, { updatedAt: string; value: string }>();

  constructor(
    private readonly config: SecretConfig,
    private readonly values: SecretValueBackend,
    private readonly hostLabel: () => string = localHostLabel,
    private readonly now: () => Date = () => new Date(),
    /** Called after a set or delete made on this host, never for one that arrived by sync. */
    private readonly onLocalChange: () => void = () => undefined,
    /** Leases that hold the values of 1Password references; none means references have no value here. */
    private readonly leases: () => SecretLeaseStore | null = () => null,
  ) {}

  storage(): PaneSecretStorage {
    return this.values.storage();
  }

  private index(): Record<string, PaneSecretMeta> {
    return this.config.getConfig().paneSecrets ?? {};
  }

  private referenceIndex(): Record<string, PaneSecretReferenceMeta> {
    return this.config.getConfig().paneSecretReferences ?? {};
  }

  /** The 1Password reference behind `project/name`, or null when it is a typed secret or none. */
  referenceOf(project: string, name: string): string | null {
    const key = paneSecretKey(project, name);
    const meta = this.limitOf(key) ?? this.referenceIndex()[key];
    return meta && !meta.deleted && usableReference(meta.reference) ? meta.reference : null;
  }

  private limitedIndex(): Record<string, PaneLimitedSecretMeta> {
    return this.config.getConfig().paneLimitedSecrets ?? {};
  }

  /** The record of a secret kept to some groups, or null when it works everywhere. It decides over any other record of that name. */
  private limitOf(key: string): (PaneLimitedSecretMeta & { groups: string[] }) | null {
    const meta = this.limitedIndex()[key];
    return meta && !meta.deleted ? { ...meta, groups: meta.groups ?? [] } : null;
  }

  private liveLimited(): Record<string, PaneLimitedSecretMeta> {
    return Object.fromEntries(Object.entries(this.limitedIndex()).filter(([, meta]) => !meta.deleted));
  }

  /** The only groups `project/name` works in, by id; null when it works everywhere or isn't here. */
  groupsOf(project: string, name: string): string[] | null {
    return this.limitOf(paneSecretKey(project, name))?.groups ?? null;
  }

  /** Secrets whose values live in 1Password, sorted by project then name. */
  listReferences(project?: string): PaneSecretReferenceSummary[] {
    return Object.entries({ ...this.referenceIndex(), ...this.liveLimited() }).flatMap(([key, meta]) => {
      const address = parsePaneSecretKey(key);
      if (!address || meta.deleted || !usableReference(meta.reference) || (project !== undefined && address.project !== project)) return [];
      return [{ ...address, reference: meta.reference, updatedAt: meta.updatedAt, machine: meta.source, ...this.listedPlaces(address) }];
    }).sort((a, b) => a.project.localeCompare(b.project) || a.name.localeCompare(b.name));
  }

  /**
   * Points `project/name` at a 1Password item. Only the person does this, from Settings. A typed
   * secret of the same name is deleted here and, through sync, on every host. `sites` makes it strict and
   * `start` makes it normal, starting there; with neither, a strict secret stays strict.
   */
  async setReference(project: string, name: string, reference: string, sites?: readonly string[], start?: readonly string[], groups?: SecretGroups): Promise<{ replacedTyped: boolean }> {
    validatePaneSecretAddress(project, name);
    const problem = paneSecretReferenceProblem(reference);
    if (problem) throw invalidSecret(problem);
    const strict = sites && checkedSites(sites);
    const website = start && startingSites(start);
    return this.serial(async () => {
      const key = paneSecretKey(project, name);
      const replacedTyped = this.has(project, name) && !this.referenceOf(project, name);
      const kept = strict ?? (website ? null : this.sitesOf(project, name));
      await this.commit(key, { to: { reference, ...(kept && { sites: kept }) }, start: website, groups });
      return { replacedTyped };
    });
  }

  /** Move to 1Password, once `value` is in the item at `reference`. Refused when the secret has changed since it was read for that. */
  async moveToReference(project: string, name: string, reference: string, value: string): Promise<void> {
    const problem = paneSecretReferenceProblem(reference);
    if (problem) throw invalidSecret(problem);
    return this.serial(async () => {
      const key = paneSecretKey(project, name);
      const same = !this.sitesOf(project, name) && !this.referenceOf(project, name) && this.isPlain(key) && await this.readPlain(key) === value;
      if (!same) throw secretChanged(project, name);
      await this.commit(key, { to: { reference } });
    });
  }

  private loginIndex(): Record<string, PaneLoginMeta> {
    return this.config.getConfig().paneLogins ?? {};
  }

  private isLive(kind: SecretKind, key: string): boolean {
    const meta = this.config.getConfig()[kind]?.[key];
    return Boolean(meta && !meta.deleted);
  }

  /** Whether `key` is a typed secret commands may use. */
  private isPlain(key: string): boolean {
    const limited = this.limitOf(key);
    return limited ? !limited.reference && !limited.sites : this.isLive('paneSecrets', key);
  }

  /**
   * Makes one change whole. The new value is stored first, where nothing lists it yet. Then one config write
   * lists it, marks every other copy of the name deleted and sets the website. The replaced value goes last,
   * when nothing lists it any more. A failure before the config write leaves the secret as it was, and no sync
   * sees a step of it: a sync's reads and writes wait in the same queue. Call it only inside `serial`.
   */
  private async commit(key: string, { to, start, groups }: SecretChange): Promise<void> {
    const records: Partial<Record<SecretKind | 'paneSecretSites', PaneLimitedSecretMeta>> = {};
    const config = this.config.getConfig();
    // The one place a secret is saved, so a new value, website or 1Password address keeps it to its groups.
    const saved = to && listedAs(to, groups === undefined ? this.limitOf(key)?.groups ?? null : groups);
    const replaced = saved ? SECRET_KINDS.filter(kind => kind !== saved.kind && this.isLive(kind, key)) : [];
    for (const kind of replaced) records[kind] = { ...this.stamp(config[kind]?.[key]), deleted: true };
    if (start && JSON.stringify(start) !== JSON.stringify(this.startSitesOf(key))) {
      records.paneSecretSites = { ...this.stamp(this.siteIndex()[key]), ...(start.length > 0 ? { sites: start } : { deleted: true }) };
    }
    let undo: (() => Promise<void>) | null = null;
    if (saved) {
      if (saved.stored !== undefined && saved.kind !== 'paneSecretReferences') undo = await this.stage(saved.kind, key, saved.stored);
      // Newer than the limited record too, so a machine that still holds it sees that this was saved later.
      records[saved.kind] = { ...this.stamp(config[saved.kind]?.[key], config.paneLimitedSecrets?.[key]), ...saved.record };
      if (saved.kind === 'paneSecrets') this.known.delete(key);
    }
    if (Object.keys(records).length === 0) return;
    try {
      await this.writeRecords(key, records);
    } catch (error) {
      // A listener of the saved config can throw after it is saved: the change stands, and undoing it would lose the value.
      const stands = saved && this.config.getConfig()[saved.kind]?.[key]?.updatedAt === records[saved.kind]?.updatedAt;
      if (!stands) await undo?.();
      throw error;
    }
    if (saved?.kind === 'paneSecrets' && saved.stored !== undefined) this.known.set(key, { updatedAt: records.paneSecrets?.updatedAt ?? '', value: saved.stored });
    this.onLocalChange();
    // A limited secret that now comes from 1Password keeps its kind, and leaves its typed value behind.
    if (saved?.kind === 'paneLimitedSecrets' && saved.stored === undefined) replaced.push('paneLimitedSecrets');
    for (const kind of replaced) {
      if (kind === 'paneSecretReferences') continue;
      if (kind === 'paneSecrets') this.known.delete(key);
      await this.values.remove(typedValueKey(kind, key)).catch(error => {
        console.warn(`[PaneSecrets] Could not remove the replaced value of ${key}; nothing uses it: ${reasonOf(error)}`);
      });
    }
  }

  /** Refuses a change while config.json can't be written, before anything outside it happens. */
  async checkSavable(): Promise<void> {
    await this.config.updateConfigWith(() => ({}), { durable: true });
  }

  /** One config write for every record of `key` that changes. On disk when it returns: a value is removed only after that. */
  private async writeRecords(key: string, records: Partial<Record<SecretKind | 'paneSecretSites', PaneLimitedSecretMeta>>): Promise<void> {
    await this.config.updateConfigWith(config => {
      const updates: Partial<AppConfig> = {};
      for (const index of SECRET_INDEXES) {
        const record = records[index];
        if (record) updates[index] = { ...config[index], [key]: record };
      }
      return updates;
    }, { durable: true });
  }

  /** Stores `text` as the value of `key`; returns what puts back the value it replaced, if the change then fails. */
  private async stage(kind: TypedKind, key: string, text: string): Promise<() => Promise<void>> {
    const account = typedValueKey(kind, key);
    const before = await this.values.read(account).catch(() => null);
    try {
      await this.values.write(account, text);
    } catch (error) {
      throw this.writeFailed(key, reasonOf(error));
    }
    return async () => {
      try {
        if (before !== null) await this.values.write(account, before);
        // A listed value that could not be read before keeps the new one, which is better than none.
        else if (!this.isLive(kind, key)) await this.values.remove(account);
      } catch (error) {
        console.warn(`[PaneSecrets] Could not undo a failed change to ${key}: ${reasonOf(error)}`);
      }
    };
  }

  /**
   * This host and now, or just after the newest of `replaced` when a host whose clock runs ahead made it, so a
   * change here still beats it. 2 ms after, because a sync may have sent a deletion 1 ms after a plain record.
   */
  private stamp(...replaced: Array<PaneSecretMeta | undefined>): PaneSecretMeta {
    const now = this.now().getTime();
    const newest = Math.max(0, ...replaced.map(meta => (meta ? Date.parse(meta.updatedAt) : 0)));
    return { updatedAt: new Date(newest > now ? newest + 2 : now).toISOString(), source: this.hostLabel() };
  }

  private siteIndex(): Record<string, PaneSecretSitesMeta> {
    return this.config.getConfig().paneSecretSites ?? {};
  }

  /** Where agents start with a normal secret; empty when no website is saved for it. */
  private startSitesOf(key: string): string[] {
    const meta = this.siteIndex()[key];
    return meta && !meta.deleted ? usableSites(meta.sites) ?? [] : [];
  }

  /** Where a listed secret works: its groups when it is kept to some, and the only websites of a strict one or where a normal one starts. */
  private listedPlaces({ project, name }: { project: string; name: string }): Pick<PaneSecretSummary, 'sites' | 'startSites' | 'groups'> {
    const limit = this.groupsOf(project, name);
    const groups = limit ? { groups: limit } : {};
    const strict = this.sitesOf(project, name);
    if (strict) return { sites: strict, ...groups };
    const start = this.startSitesOf(paneSecretKey(project, name));
    return start.length > 0 ? { startSites: start, ...groups } : groups;
  }

  /** A typed login's sites as the person last set them, or null when it is not a typed login. */
  private typedLoginSites(key: string): string[] | null {
    const limited = this.limitOf(key);
    if (limited?.reference) return null;
    const meta = limited ?? this.loginIndex()[key];
    return meta && !meta.deleted ? usableSites(meta.sites) : null;
  }

  /** The only sites of a strict secret (a login), typed or from 1Password; null when `project/name` is not strict here. */
  sitesOf(project: string, name: string): string[] | null {
    const key = paneSecretKey(project, name);
    const reference = this.limitOf(key) ?? this.referenceIndex()[key];
    if (reference && !reference.deleted && usableReference(reference.reference)) return usableSites(reference.sites);
    return this.typedLoginSites(key);
  }

  /** Where `project/name` may be filled, known without reading its value; null when no secret of that name is listed here. */
  fillSites(project: string, name: string): FillSites | null {
    const strict = this.sitesOf(project, name);
    if (strict) return { sites: strict };
    return this.has(project, name) ? { sites: this.startSitesOf(paneSecretKey(project, name)), anySite: true } : null;
  }

  /** Saves where agents start with a normal secret; none clears it. Refused for a strict one, whoever asks. */
  async setStartSites(project: string, name: string, typed: readonly string[]): Promise<PaneSecretSummary> {
    validatePaneSecretAddress(project, name);
    const start = typedSites(typed);
    return this.serial(async () => {
      if (this.sitesOf(project, name)) throw secretIsLogin(project, name);
      if (!this.has(project, name)) throw secretNotFound(project, name);
      await this.commit(paneSecretKey(project, name), { start });
      return this.summaryOf(project, name);
    });
  }

  /** Refuses an edit of a website that is no longer what the person saw when they made it. */
  private checkWebsite(project: string, name: string, was: PaneSecretWebsite | undefined): void {
    if (!was) return;
    const strict = this.sitesOf(project, name);
    const sites = strict ?? this.startSitesOf(paneSecretKey(project, name));
    if (!this.has(project, name) || was.strict !== Boolean(strict) || JSON.stringify(was.sites) !== JSON.stringify(sites)) throw secretChanged(project, name);
  }

  /**
   * Saves `project/name` as a normal secret that starts at `sites`, with a new `value` or the one it has.
   * Only the person does this, from Settings: it is how a strict secret stops being one. `was` is the
   * website they edited.
   */
  async setNormal(project: string, name: string, sites: readonly string[], value?: string, was?: PaneSecretWebsite, groups?: SecretGroups): Promise<void> {
    validatePaneSecretAddress(project, name);
    const start = startingSites(sites);
    if (value !== undefined) checkValue(value);
    return this.serial(async () => {
      this.checkWebsite(project, name, was);
      const key = paneSecretKey(project, name);
      const reference = this.referenceOf(project, name);
      const strict = this.sitesOf(project, name) !== null;
      if (reference) {
        if (value !== undefined) throw secretIsReference(project, name);
        await this.commit(key, { to: strict || groups !== undefined ? { reference } : undefined, start, groups });
        return;
      }
      if (value === undefined && !this.has(project, name)) throw secretNotFound(project, name);
      const kept = value ?? (strict ? (await this.readTypedLogin(project, name)).value : groups !== undefined ? await this.readPlain(key) : undefined);
      await this.commit(key, { to: kept === undefined ? undefined : { value: kept }, start, groups });
    });
  }

  /**
   * Makes `project/name` a login for exactly `sites`, or changes a login's sites. Only the person does
   * this, from Settings. A plain secret moves: its copies are deleted here and, through sync, on every
   * host, so no command gets it any more. A reference takes the sites with its next lease. `was` is the
   * website they edited.
   */
  async setSites(project: string, name: string, sites: readonly string[], was?: PaneSecretWebsite, groups?: SecretGroups): Promise<void> {
    validatePaneSecretAddress(project, name);
    const chosen = checkedSites(sites);
    return this.serial(async () => {
      this.checkWebsite(project, name, was);
      const key = paneSecretKey(project, name);
      const reference = this.referenceOf(project, name);
      if (reference) {
        await this.commit(key, { to: { reference, sites: chosen }, groups });
        return;
      }
      if (!this.has(project, name)) throw secretNotFound(project, name);
      const value = this.typedLoginSites(key) ? (await this.readTypedLogin(project, name)).value : await this.readPlain(key);
      await this.commit(key, { to: { value, sites: chosen }, groups });
    });
  }

  /** Saves a typed login, replacing any plain secret of that name. Only the person does this. `was` is the website they edited. */
  async setLogin(project: string, name: string, value: string, sites: readonly string[], was?: PaneSecretWebsite, groups?: SecretGroups): Promise<void> {
    validatePaneSecretAddress(project, name);
    checkValue(value);
    const chosen = checkedSites(sites);
    return this.serial(async () => {
      this.checkWebsite(project, name, was);
      if (this.referenceOf(project, name)) throw secretIsReference(project, name);
      await this.commit(paneSecretKey(project, name), { to: { value, sites: chosen }, groups });
    });
  }

  /**
   * Keeps `project/name` to `groups`, or lets every group use it (null). Only the person does this, from
   * Settings, a group's page or their yes on a card. `was` is what they saw.
   */
  async setGroups(project: string, name: string, groups: SecretGroups, was?: SecretGroups): Promise<void> {
    validatePaneSecretAddress(project, name);
    return this.serial(async () => {
      this.checkGroups(project, name, was);
      await this.moveTo(project, name, groups);
    });
  }

  /** The person's yes on a card: `groupId` may use `project/name` too. Nothing changes when it already may. */
  async allowGroup(project: string, name: string, groupId: string): Promise<void> {
    return this.serial(async () => {
      if (!this.has(project, name)) throw secretNotFound(project, name);
      const groups = this.groupsOf(project, name);
      if (groups && !groups.includes(groupId)) await this.moveTo(project, name, [...groups, groupId]);
    });
  }

  private async moveTo(project: string, name: string, groups: SecretGroups): Promise<void> {
    if (!this.has(project, name)) throw secretNotFound(project, name);
    const key = paneSecretKey(project, name);
    const reference = this.referenceOf(project, name);
    const sites = this.sitesOf(project, name);
    const content = reference ? { reference } : { value: sites ? (await this.readTypedLogin(project, name)).value : await this.readPlain(key) };
    await this.commit(key, { to: { ...content, ...(sites && { sites }) }, groups });
  }

  /** Refuses a change of where a secret works that is no longer what the person saw when they made it. */
  checkGroups(project: string, name: string, was: SecretGroups | undefined): void {
    if (was !== undefined && JSON.stringify(was) !== JSON.stringify(this.groupsOf(project, name))) throw secretChanged(project, name);
  }

  private writeFailed(key: string, reason: string): PaneError {
    return new PaneError(
      'SECRET_WRITE_FAILED',
      `Pane could not store ${key}: ${reason}. Nothing was changed.`,
      this.values.storage().kind === 'keychain'
        ? 'Unlock the login keychain in Keychain Access, then try again.'
        : 'Check that Pane can write to its data directory, then try again.',
    );
  }

  private async readTypedLogin(project: string, name: string): Promise<StoredLogin> {
    const key = paneSecretKey(project, name);
    const limited = this.limitOf(key) !== null;
    const login = (limited ? limitedLogin : decodeLogin)(await this.values.read(limited ? limitedValueKey(key) : loginValueKey(key)).catch(error => {
      throw new PaneError(
        'SECRET_UNREADABLE',
        `Pane could not read ${key} on this machine: ${reasonOf(error)}. Nothing was filled.`,
        this.values.storage().kind === 'keychain' ? 'Unlock the login keychain in Keychain Access, then try again.' : 'Ask the person to save the login again in Settings → Secrets.',
      );
    }));
    if (!login) throw new PaneError('SECRET_UNREADABLE', `Pane could not read ${key} on this machine: its stored login is malformed. Nothing was filled.`, 'Ask the person to save the login again in Settings → Secrets.');
    return login;
  }

  /**
   * A secret's value for a fill, and where it may go. A normal secret goes on any site. A strict one goes
   * on the sites its stored value carries and the person's list both name: the stored value decides, so
   * editing config.json or a lease record widens nothing. A secret from 1Password needs a live lease,
   * exactly as `read` does, and one leased as strict stays strict for that lease.
   */
  async readLogin(project: string, name: string): Promise<StoredLogin & FillSites> {
    validatePaneSecretAddress(project, name);
    const leases = this.leases();
    await leases?.ready();
    const listed = this.sitesOf(project, name);
    const key = paneSecretKey(project, name);
    const start: FillSites = { sites: this.startSitesOf(key), anySite: true };
    // A lease can arrive before its reference has synced, but never outlives one the person removed or replaced.
    const replaced = !this.referenceOf(project, name) && (this.referenceIndex()[key]?.deleted === true || this.typedLoginSites(key) !== null);
    if (!replaced && (leases?.has(project, name) || this.referenceOf(project, name))) {
      this.refuseSharedLease(project, name);
      if (!leases) throw secretNotFound(project, name);
      const leased = await leases.readLogin(project, name);
      if (!leased && listed) throw this.staleLease(project, name);
      if (!leased) return { value: await leases.read(project, name), ...start };
      const sites = listed ? leased.sites.filter(site => listed.includes(site)) : leased.sites;
      return { value: leased.value, sites };
    }
    if (!listed) {
      if (!this.isPlain(key)) throw secretNotFound(project, name);
      const value = await this.readPlain(key);
      return this.isPlain(key) && !this.sitesOf(project, name) ? { value, ...start } : this.readLogin(project, name);
    }
    const login = await this.readTypedLogin(project, name);
    return { value: login.value, sites: login.sites.filter(site => listed.includes(site)) };
  }

  /** A reference became strict while leased: the lease predates the sites. */
  private staleLease(project: string, name: string): PaneError {
    return new PaneError(
      'SECRET_LEASE_ENDED',
      `${paneSecretKey(project, name)} was limited to its website after its lease started, so the lease does not cover it. Nothing was filled.`,
      `Run \`${secretLeaseRenewCommand(project, [name])}\`, and the person approves it on the card.`,
    );
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Live typed secrets and logins, sorted by project then name. A login hides a plain secret of its name. */
  list(project?: string): PaneSecretSummary[] {
    const entries: Array<[string, PaneLoginMeta]> = [
      ...Object.entries(this.index()).filter(([key]) => !this.limitOf(key) && this.typedLoginSites(key) === null),
      ...Object.entries(this.loginIndex()).filter(([key]) => !this.limitOf(key)),
      ...Object.entries(this.limitedIndex()).filter(([, meta]) => !meta.reference),
    ];
    return entries.flatMap(([key, meta]) => {
      const address = parsePaneSecretKey(key);
      if (!address || meta.deleted || (project !== undefined && address.project !== project)) return [];
      return [{ ...address, updatedAt: meta.updatedAt, machine: meta.source, ...this.listedPlaces(address) }];
    }).sort((a, b) => a.project.localeCompare(b.project) || a.name.localeCompare(b.name));
  }

  /** One secret as lists show it, typed or from 1Password. */
  private summaryOf(project: string, name: string): PaneSecretSummary {
    const key = paneSecretKey(project, name);
    const meta = this.limitOf(key) ?? (this.referenceOf(project, name) ? this.referenceIndex()[key] : this.index()[key]);
    return { project, name, updatedAt: meta.updatedAt, machine: meta.source, ...this.listedPlaces({ project, name }) };
  }

  /** Whether `project/name` exists here: typed, a login, or as a 1Password reference. */
  has(project: string, name: string): boolean {
    const key = paneSecretKey(project, name);
    return this.isPlain(key) || this.typedLoginSites(key) !== null || this.referenceOf(project, name) !== null;
  }

  /**
   * The person's own new value for `project/name`: a login keeps its sites, anything else is `set`.
   * `existing` refuses one deleted since they opened it, so an edit never brings it back.
   */
  async replaceValue(project: string, name: string, value: string, existing = false, groups?: SecretGroups): Promise<{ replaced: boolean }> {
    validatePaneSecretAddress(project, name);
    checkValue(value);
    return this.serial(async () => {
      const key = paneSecretKey(project, name);
      const replaced = this.has(project, name);
      if (existing && !replaced) throw secretNotFound(project, name);
      if (this.referenceOf(project, name)) throw secretIsReference(project, name);
      const sites = this.typedLoginSites(key);
      await this.commit(key, { to: { value, ...(sites && { sites }) }, groups });
      return { replaced };
    });
  }

  /**
   * Store `value` under `project/name`, replacing any saved value, and where agents start with it when
   * `sites` says. Refused for a strict secret, whoever asks.
   */
  async set(project: string, name: string, value: string, sites?: readonly string[]): Promise<{ replaced: boolean; secret: PaneSecretSummary }> {
    validatePaneSecretAddress(project, name);
    checkValue(value);
    const start = sites && typedSites(sites);
    return this.serial(async () => {
      if (this.referenceOf(project, name)) throw secretIsReference(project, name);
      if (this.sitesOf(project, name)) throw secretIsLogin(project, name);
      const replaced = this.has(project, name);
      await this.commit(paneSecretKey(project, name), { to: { value }, start });
      return { replaced, secret: this.summaryOf(project, name) };
    });
  }

  /**
   * Delete `project/name` here; the deletion reaches other hosts on the next sync. The person's delete covers
   * every kind, known here or not, so it also removes a copy that a host out of reach has since made strict,
   * normal or a 1Password one. An agent's covers only the copy this host lists, and is refused for one listed
   * as strict. Every record gets one time, after all this host knows for the name: a copy made from a record
   * of a host whose clock runs ahead can itself be older than that record.
   */
  async delete(project: string, name: string, by: 'person' | 'agent' = 'person'): Promise<void> {
    validatePaneSecretAddress(project, name);
    return this.serial(async () => {
      const key = paneSecretKey(project, name);
      // Deleting a strict secret and saving a normal one of its name would take it off its sites.
      if (by === 'agent' && this.sitesOf(project, name)) throw secretIsLogin(project, name);
      // The same for one kept to its groups.
      if (by === 'agent' && this.limitOf(key)) throw secretIsLimited(project, name);
      if (!this.has(project, name)) throw secretNotFound(project, name);
      await this.checkSavable();
      const kinds = SECRET_KINDS.filter(kind => by === 'person' || this.isLive(kind, key));
      for (const kind of kinds) if (kind !== 'paneSecretReferences') await this.removeValue(kind, key);
      // The website too, so a new secret of this name starts with none.
      const config = this.config.getConfig();
      const deleted = { ...this.stamp(...SECRET_INDEXES.map(index => config[index]?.[key])), deleted: true as const };
      const records = Object.fromEntries([...kinds, 'paneSecretSites' as const].map(index => [index, deleted]));
      await this.writeRecords(key, records);
      this.known.delete(key);
      this.onLocalChange();
    });
  }

  /** Removes a deleted secret's value before its listing goes, so a refused removal leaves it listed and the delete can be retried. */
  private async removeValue(kind: TypedKind, key: string): Promise<void> {
    try {
      await this.values.remove(typedValueKey(kind, key));
    } catch (error) {
      if (!this.isLive(kind, key)) return;
      throw new PaneError(
        'SECRET_WRITE_FAILED',
        `Pane could not delete ${key}: ${reasonOf(error)}. The secret is still saved.`,
        this.values.storage().kind === 'keychain'
          ? 'Unlock the login keychain in Keychain Access, then delete it again.'
          : 'Check that Pane can write to its data directory, then delete it again.',
      );
    }
  }

  /**
   * The value of `project/name`: typed, or from its live lease when it is a 1Password reference.
   * Throws SECRET_IS_LOGIN, SECRET_NOT_FOUND, SECRET_LEASE_ENDED or SECRET_UNREADABLE, never with the value.
   */
  async read(project: string, name: string): Promise<string> {
    validatePaneSecretAddress(project, name);
    const leases = this.leases();
    // Decided only after the waits: the secret can become strict or move during one.
    await leases?.ready();
    if (this.sitesOf(project, name)) throw secretIsLogin(project, name);
    this.refuseSharedLease(project, name);
    // A lease answers first: a host can hold a lease pushed before the reference itself has synced.
    if (leases?.has(project, name)) return leases.read(project, name);
    if (this.referenceOf(project, name)) {
      if (leases) return leases.read(project, name);
      throw secretNotFound(project, name);
    }
    const key = paneSecretKey(project, name);
    if (!this.isPlain(key)) throw secretNotFound(project, name);
    const value = await this.readPlain(key);
    return this.isPlain(key) && !this.sitesOf(project, name) ? value : this.read(project, name);
  }

  private async readPlain(key: string): Promise<string> {
    try {
      if (!this.limitOf(key)) return await this.values.read(key);
      const stored = decodeLimited(await this.values.read(limitedValueKey(key)));
      if (!stored || stored.sites) throw new Error('its stored value is malformed');
      return stored.value;
    } catch (error) {
      throw new PaneError(
        'SECRET_UNREADABLE',
        `Pane could not read ${key} on this machine: ${reasonOf(error)}.`,
        this.values.storage().kind === 'keychain'
          ? 'Unlock the login keychain in Keychain Access, or set it again with `runpane secrets set`.'
          : 'Set it again with `runpane secrets set`, or from Settings → Secrets.',
      );
    }
  }

  private refuseSharedLease(project: string, name: string): void {
    if (this.config.getConfig().workspaces?.visibility !== 'tailnet') return;
    if (!this.leases()?.has(project, name) && !this.referenceOf(project, name)) return;
    throw new PaneError(
      'SECRET_LEASE_REFUSED',
      `${paneSecretKey(project, name)} comes from 1Password, and this machine is shared with everyone on the tailnet, so it holds no leases. Nothing was run.`,
      'Set this machine to "Only me" in Settings → Workspaces, then start a lease again.',
    );
  }

  /**
   * Everything the other hosts get, read in one turn, so a sync never sees half a change. While a name is
   * strict here its plain value stays here, and a deletion goes out in its place: a host that knows only
   * plain secrets would otherwise keep offering it to commands. Not when the strict copy itself can't be sent.
   * A limited secret goes the same way: a deletion of every shared copy, so a host from before groups drops
   * it rather than offering it everywhere.
   */
  async exportForSync() {
    return this.serial(async () => {
      const [paneSecrets, paneLogins] = [await this.exportPlain(), await this.exportLogins()];
      const paneSecretReferences = this.exportReferences();
      const paneLimitedSecrets = await this.exportLimited();
      const shared = { paneSecrets, paneLogins, paneSecretReferences };
      const withhold = (records: Record<string, SharedCredential>, key: string, sent: boolean) => {
        const record = records[key];
        if (!record || record.value === null) return;
        if (sent) records[key] = { ...record, value: null, updatedAt: new Date(Date.parse(record.updatedAt) + 1).toISOString() };
        else delete records[key];
      };
      for (const key of Object.keys(this.liveLimited())) {
        const limited = paneLimitedSecrets[key];
        // A shared copy saved after the limited one may be the only one its machine has, so it is left out, never sent as a deletion.
        for (const kind of SHARED_KINDS) {
          const copy = shared[kind][key];
          if (copy) withhold(shared[kind], key, Boolean(limited) && !isNewer(copy, limited));
        }
      }
      for (const key of Object.keys(paneSecrets)) {
        const address = parsePaneSecretKey(key);
        if (address && this.sitesOf(address.project, address.name)) withhold(paneSecrets, key, Boolean(paneLogins[key]?.value || paneSecretReferences[key]?.value));
      }
      return { ...shared, paneLimitedSecrets, paneSecretSites: this.exportStartSites() };
    });
  }

  /** Limited secrets, each with its groups and its value or address together, and their deletions. */
  private async exportLimited() {
    const records: Record<string, SharedCredential> = {};
    for (const [key, meta] of Object.entries(this.limitedIndex())) {
      if (!parsePaneSecretKey(key)) continue;
      const { updatedAt, source } = meta;
      if (meta.deleted) {
        records[key] = { value: null, updatedAt, source };
        continue;
      }
      try {
        const content = meta.reference ? { reference: meta.reference, sites: meta.sites } : decodeLimited(await this.values.read(limitedValueKey(key)));
        if (!content) throw new Error('its stored value is malformed');
        records[key] = { value: encodeLimitedForSync(content, meta.groups ?? []), updatedAt, source };
      } catch (error) {
        console.warn(`[PaneSecrets] Not sharing ${key}: ${reasonOf(error)}`);
      }
    }
    return records;
  }

  /** Saves each limited secret newer than this host's copy. Returns the keys that changed. */
  async applyLimitedFromSync(incoming: Record<string, SharedCredential>): Promise<string[]> {
    return this.serial(async () => {
      const current = this.limitedIndex();
      const applied: Record<string, PaneLimitedSecretMeta> = {};
      for (const [key, record] of Object.entries(incoming)) {
        if (!parsePaneSecretKey(key) || !isNewer(record, current[key])) continue;
        // A stamp from the future would win every later edit; no real host's clock is that far ahead.
        if (Date.parse(record.updatedAt) > this.now().getTime() + MAX_CLOCK_AHEAD_MS) continue;
        const secret = record.value === null ? null : decodeLimitedFromSync(record.value);
        if (record.value !== null && !secret) continue;
        const meta: PaneLimitedSecretMeta = { updatedAt: record.updatedAt, source: record.source };
        try {
          if (secret && 'value' in secret.content) await this.values.write(limitedValueKey(key), encodeLimited(secret.content));
          else await this.values.remove(limitedValueKey(key)).catch(() => undefined);
        } catch (error) {
          console.warn(`[PaneSecrets] Could not save ${key} from ${record.source}: ${reasonOf(error)}`);
          continue;
        }
        if (!secret) applied[key] = { ...meta, deleted: true };
        else {
          const { content, groups } = secret;
          applied[key] = { ...meta, groups, ...(content.sites && { sites: content.sites }), ...('reference' in content && { reference: content.reference }) };
        }
      }
      const changed = Object.keys(applied);
      if (changed.length > 0) await this.config.updateConfigWith(config => ({ paneLimitedSecrets: { ...config.paneLimitedSecrets, ...applied } }));
      return changed;
    });
  }

  /** References and their removals. Addresses only: a reference carries no value. */
  private exportReferences() {
    const records: Record<string, SharedCredential> = {};
    for (const [key, meta] of Object.entries(this.referenceIndex())) {
      if (!parsePaneSecretKey(key)) continue;
      records[key] = { value: meta.deleted || !meta.reference ? null : encodeReference(meta.reference, meta.sites), updatedAt: meta.updatedAt, source: meta.source };
    }
    return records;
  }

  /** Saves each reference newer than this host's copy. Returns the keys that changed. */
  async applyReferencesFromSync(incoming: Record<string, SharedCredential>): Promise<string[]> {
    return this.serial(async () => {
      const current = this.referenceIndex();
      const applied: Record<string, PaneSecretReferenceMeta> = {};
      for (const [key, record] of Object.entries(incoming)) {
        if (!parsePaneSecretKey(key) || !isNewer(record, current[key])) continue;
        const reference = record.value === null ? null : decodeReference(record.value);
        if (record.value !== null && !reference) continue;
        // A stamp from the future would win every later edit; no real host's clock is that far ahead.
        if (Date.parse(record.updatedAt) > this.now().getTime() + MAX_CLOCK_AHEAD_MS) continue;
        applied[key] = reference
          ? { updatedAt: record.updatedAt, source: record.source, ...reference }
          : { updatedAt: record.updatedAt, source: record.source, deleted: true };
      }
      const changed = Object.keys(applied);
      if (changed.length > 0) {
        await this.config.updateConfigWith((config: AppConfig) => ({ paneSecretReferences: { ...config.paneSecretReferences, ...applied } }));
      }
      return changed;
    });
  }

  /** Where agents start with each normal secret, one site a line, and what was cleared. No values. */
  private exportStartSites() {
    const records: Record<string, SharedCredential> = {};
    for (const [key, meta] of Object.entries(this.siteIndex())) {
      if (!parsePaneSecretKey(key)) continue;
      const sites = this.startSitesOf(key);
      records[key] = { value: sites.length > 0 ? sites.join('\n') : null, updatedAt: meta.updatedAt, source: meta.source };
    }
    return records;
  }

  /** Saves each secret's start sites newer than this host's copy. Returns the keys that changed. */
  async applyStartSitesFromSync(incoming: Record<string, SharedCredential>): Promise<string[]> {
    return this.serial(async () => {
      const current = this.siteIndex();
      const applied: Record<string, PaneSecretSitesMeta> = {};
      for (const [key, record] of Object.entries(incoming)) {
        if (!parsePaneSecretKey(key) || !isNewer(record, current[key])) continue;
        // A stamp from the future would win every later edit; no real host's clock is that far ahead.
        if (Date.parse(record.updatedAt) > this.now().getTime() + MAX_CLOCK_AHEAD_MS) continue;
        const sites = record.value === null ? null : usableSites(record.value.split('\n'));
        if (record.value !== null && !sites) continue;
        applied[key] = { updatedAt: record.updatedAt, source: record.source, ...(sites ? { sites } : { deleted: true }) };
      }
      const changed = Object.keys(applied);
      if (changed.length > 0) await this.config.updateConfigWith(config => ({ paneSecretSites: { ...config.paneSecretSites, ...applied } }));
      return changed;
    });
  }

  /** Typed logins, each with its sites and value together, and their deletions. Only a login whose stored sites match its list syncs. */
  private async exportLogins() {
    const records: Record<string, SharedCredential> = {};
    for (const [key, meta] of Object.entries(this.loginIndex())) {
      const address = parsePaneSecretKey(key);
      if (!address) continue;
      if (meta.deleted) {
        records[key] = { value: null, updatedAt: meta.updatedAt, source: meta.source };
        continue;
      }
      try {
        const login = await this.readTypedLogin(address.project, address.name);
        if (JSON.stringify(login.sites) !== JSON.stringify(meta.sites)) throw new Error('its sites were edited outside Pane');
        records[key] = { value: encodeLogin(login), updatedAt: meta.updatedAt, source: meta.source };
      } catch (error) {
        console.warn(`[PaneSecrets] Not sharing the login ${key}: ${reasonOf(error)}`);
      }
    }
    return records;
  }

  /** Saves each login newer than this host's copy. Returns the keys that changed. */
  async applyLoginsFromSync(incoming: Record<string, SharedCredential>): Promise<string[]> {
    return this.serial(async () => {
      const current = this.loginIndex();
      const applied: Record<string, PaneLoginMeta> = {};
      for (const [key, record] of Object.entries(incoming)) {
        if (!parsePaneSecretKey(key) || !isNewer(record, current[key])) continue;
        // A stamp from the future would win every later edit; no real host's clock is that far ahead.
        if (Date.parse(record.updatedAt) > this.now().getTime() + MAX_CLOCK_AHEAD_MS) continue;
        const login = record.value === null ? null : decodeLogin(record.value);
        if (record.value !== null && !login) continue;
        try {
          if (login) await this.values.write(loginValueKey(key), encodeLogin(login));
          else await this.values.remove(loginValueKey(key)).catch(() => undefined);
        } catch (error) {
          console.warn(`[PaneSecrets] Could not save the login ${key} from ${record.source}: ${reasonOf(error)}`);
          continue;
        }
        applied[key] = login
          ? { updatedAt: record.updatedAt, source: record.source, sites: login.sites }
          : { updatedAt: record.updatedAt, source: record.source, deleted: true };
      }
      const changed = Object.keys(applied);
      if (changed.length > 0) await this.config.updateConfigWith(config => ({ paneLogins: { ...config.paneLogins, ...applied } }));
      return changed;
    });
  }

  /** Every live plain record with its value, and every deletion. Unreadable values are left out. */
  private async exportPlain() {
    const records: Record<string, SharedCredential> = {};
    await Promise.all(Object.entries(this.index()).map(async ([key, meta]) => {
      if (!parsePaneSecretKey(key)) return;
      if (meta.deleted) {
        records[key] = { value: null, updatedAt: meta.updatedAt, source: meta.source };
        return;
      }
      try {
        const known = this.known.get(key);
        const value = known?.updatedAt === meta.updatedAt ? known.value : await this.values.read(key);
        this.known.set(key, { updatedAt: meta.updatedAt, value });
        records[key] = { value, updatedAt: meta.updatedAt, source: meta.source };
      } catch (error) {
        console.warn(`[PaneSecrets] Not sharing ${key}: its value could not be read (${reasonOf(error)})`);
      }
    }));
    return records;
  }

  /** Save each record newer than this host's copy. Returns the keys that changed. */
  async applyFromSync(incoming: Record<string, SharedCredential>): Promise<string[]> {
    return this.serial(async () => {
      const current = this.index();
      const applied: Record<string, PaneSecretMeta> = {};
      for (const [key, record] of Object.entries(incoming)) {
        if (!parsePaneSecretKey(key) || !isNewer(record, current[key])) continue;
        try {
          if (record.value === null) await this.values.remove(key).catch(() => undefined);
          else await this.values.write(key, record.value);
        } catch (error) {
          console.warn(`[PaneSecrets] Could not save ${key} from ${record.source}: ${reasonOf(error)}`);
          continue;
        }
        if (record.value === null) this.known.delete(key);
        else this.known.set(key, { updatedAt: record.updatedAt, value: record.value });
        applied[key] = record.value === null
          ? { updatedAt: record.updatedAt, source: record.source, deleted: true }
          : { updatedAt: record.updatedAt, source: record.source };
      }
      const changed = Object.keys(applied);
      if (changed.length > 0) {
        await this.config.updateConfigWith((config: AppConfig) => ({ paneSecrets: { ...config.paneSecrets, ...applied } }));
      }
      return changed;
    });
  }
}

let shared: PaneSecretStore | null = null;
let sharedValues: SecretValueBackend | null = null;
let sharedLeases: SecretLeaseStore | null = null;
let sharedUses: LoginUseLog | null = null;

/** This host's record of each time a secret was filled in a page. */
export function loginUseLog(): LoginUseLog {
  sharedUses ??= new LoginUseLog(getAppDirectory(), () => getPaneEventSink().send('pane-secrets:changed'));
  return sharedUses;
}

/** One value store per host, so secrets and leases share its write queue. */
function hostValueBackend(): SecretValueBackend {
  sharedValues ??= systemSecretBackend(getAppDirectory());
  return sharedValues;
}

/** This host's leases, built on first use. Its first read deletes any that expired while Pane was closed. */
export function secretLeaseStore(): SecretLeaseStore {
  sharedLeases ??= new SecretLeaseStore({
    directory: getAppDirectory(),
    values: hostValueBackend(),
    onChange: () => getPaneEventSink().send('pane-secrets:changed'),
  });
  return sharedLeases;
}

/** This host's secret store, built on first use from the runtime config and data directory. */
export function paneSecretStore(): PaneSecretStore {
  if (!shared) {
    // A connected desktop syncs when its hosts report a settings change, as they do for shared keys.
    shared = new PaneSecretStore(getRuntimeConfigManager(), hostValueBackend(), localHostLabel, () => new Date(), () => {
      getPaneEventSink().send('remote:settings-changed');
    }, secretLeaseStore);
  }
  return shared;
}

