import { createHash } from 'crypto';
import type { AppConfig } from '../types/config';
import type { NotifySettings } from '../../../shared/types/notify';
import type { ConfigManager } from './configManager';
import { localHostLabel } from '../utils/computerName';
import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema } from '../../../shared/validation/boundaryDecoder';
import {
  mergeNotifySwitch,
  mergeSharedCredentials,
  SHARED_CREDENTIAL_IDS,
  UNTIMED_CREDENTIAL,
  type ApnsCredentialConfig,
  type SharedCredential,
  type SharedCredentialId,
  type SharedCredentials,
  type SharedNotifySwitch,
} from '../../../shared/types/sharedCredentials';
import {
  mergeExperimentalSwitches,
  SYNCED_EXPERIMENTAL_SWITCHES,
  type ExperimentalSwitches,
  type ExperimentalSwitchState,
  type SyncedExperimentalSwitch,
} from '../../../shared/types/experimentalSwitches';
import { isAccountId, isOriginalAccount, mergeAccountNames, type AccountNames } from '../../../shared/types/agentAccounts';

const apnsSchema = boundary.object({
  teamId: boundary.nonEmptyString,
  keyId: boundary.nonEmptyString,
  privateKey: boundary.nonEmptyString,
  topic: boundary.nonEmptyString,
  environment: boundary.enumeration('sandbox', 'production'),
});

const credentialSchema = boundary.object({
  value: boundary.nullable(boundary.nonEmptyString),
  updatedAt: boundary.nonEmptyString,
  source: boundary.nonEmptyString,
});

/** Ids this Pane doesn't know are dropped, so an older host accepts a newer host's set. */
export const sharedCredentialsSchema: BoundarySchema<SharedCredentials> = boundary.object({
  anthropicApiKey: boundary.optional(credentialSchema),
  openaiApiKey: boundary.optional(credentialSchema),
  deepgramApiKey: boundary.optional(credentialSchema),
  falApiKey: boundary.optional(credentialSchema),
  openRouterApiKey: boundary.optional(credentialSchema),
  apns: boundary.optional(credentialSchema),
  paneSecrets: boundary.optional(boundary.record(credentialSchema)),
  paneSecretReferences: boundary.optional(boundary.record(credentialSchema)),
  paneLogins: boundary.optional(boundary.record(credentialSchema)),
  paneSecretSites: boundary.optional(boundary.record(credentialSchema)),
  paneLimitedSecrets: boundary.optional(boundary.record(credentialSchema)),
});

function configValue(config: AppConfig, id: SharedCredentialId): string | undefined {
  if (id === 'apns') return config.apns ? JSON.stringify(config.apns) : undefined;
  return config[id] || undefined;
}

function configPatchValue(id: SharedCredentialId, value: string | null): Partial<AppConfig> {
  if (id !== 'apns') return { [id]: value ?? undefined };
  const apns: ApnsCredentialConfig | undefined = value === null ? undefined : decodeBoundary(JSON.parse(value), apnsSchema);
  return { apns };
}

function valueDigest(value: string | undefined): string | undefined {
  return value === undefined ? undefined : createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/** The keys this host holds in its config. Keys that exist only in its environment stay local. */
export function readSharedCredentials(config: AppConfig): SharedCredentials {
  const credentials: SharedCredentials = {};
  for (const id of SHARED_CREDENTIAL_IDS) {
    const value = configValue(config, id);
    const meta = config.sharedCredentials?.[id];
    if (meta) credentials[id] = { value: value ?? null, updatedAt: meta.updatedAt, source: meta.source };
  }
  return credentials;
}

/**
 * New records for keys whose value changed since their record was written, or null when none did.
 * A changed key counts as set now, on this host. A key with no record is stamped now when it was just
 * saved, or untimed when it comes from a config written before sharing existed, so upgrading never
 * overwrites another host's key. Keys merged from another host already carry a matching record.
 */
export function restampSharedCredentials(config: AppConfig, unrecorded: 'now' | 'untimed'): AppConfig['sharedCredentials'] | null {
  let restamped: AppConfig['sharedCredentials'] | null = null;
  for (const id of SHARED_CREDENTIAL_IDS) {
    const meta = config.sharedCredentials?.[id];
    const digest = valueDigest(configValue(config, id));
    if (meta ? meta.valueDigest === digest : digest === undefined) continue;
    const updatedAt = meta || unrecorded === 'now' ? new Date().toISOString() : UNTIMED_CREDENTIAL;
    restamped = { ...(restamped ?? config.sharedCredentials), [id]: { updatedAt, source: localHostLabel(), valueDigest: digest } };
  }
  return restamped;
}

/** Saves each key in `incoming` that is newer than this host's copy. Returns this host's keys afterwards and the ids that changed. */
export async function applySharedCredentials(configManager: ConfigManager, incoming: SharedCredentials): Promise<{ credentials: SharedCredentials; changed: SharedCredentialId[] }> {
  let changed: SharedCredentialId[] = [];
  await configManager.updateConfigWith((config) => {
    const merged = mergeSharedCredentials(readSharedCredentials(config), incoming);
    changed = merged.changed.filter(id => isApplicable(id, merged.credentials[id]));
    if (changed.length === 0) return {};
    const patch: Partial<AppConfig> = { sharedCredentials: { ...config.sharedCredentials } };
    for (const id of changed) {
      // SAFETY: `changed` lists only ids present in the merged set.
      const { value, updatedAt, source } = merged.credentials[id] as SharedCredential;
      Object.assign(patch, configPatchValue(id, value));
      patch.sharedCredentials = { ...patch.sharedCredentials, [id]: { updatedAt, source, valueDigest: valueDigest(configValue({ ...config, ...patch }, id)) } };
    }
    return patch;
  });
  return { credentials: readSharedCredentials(configManager.getConfig()), changed };
}

/** An APNs value that doesn't decode is skipped rather than failing the whole set. */
function isApplicable(id: SharedCredentialId, credential: SharedCredential | undefined): boolean {
  if (id !== 'apns' || !credential?.value) return true;
  try {
    return decodeOptionalBoundary(JSON.parse(credential.value), apnsSchema) !== undefined;
  } catch {
    return false;
  }
}

const cardsOnSchema = boundary.object({ id: boundary.nonEmptyString, name: boundary.nonEmptyString });

/** A host from before "Show cards on" or the machine health switch sends none of that part's fields; an older host drops them. */
export const sharedNotifySwitchSchema: BoundarySchema<SharedNotifySwitch> = boundary.object({
  enabled: boundary.boolean,
  changedAt: boundary.number,
  cardsOn: boundary.optional(boundary.nullable(cardsOnSchema)),
  cardsOnChangedAt: boundary.optional(boundary.number),
  healthNotifications: boundary.optional(boundary.boolean),
  healthNotificationsChangedAt: boundary.optional(boundary.number),
});

/** This host's Approvals switch, "Show cards on" and machine health Notifications. A missing Approvals switch means on; an off saved before sharing existed has time 0. */
export function readNotifySwitch(config: AppConfig): SharedNotifySwitch {
  return {
    enabled: config.notify?.enabled ?? true,
    changedAt: config.notifyEnabledChangedAt ?? 0,
    cardsOn: config.notify?.cardsOn ?? null,
    cardsOnChangedAt: config.notifyCardsOnChangedAt ?? 0,
    // Left out until somebody chooses, so a default never overwrites another host's choice.
    ...(config.machineHealth?.notifications !== undefined && { healthNotifications: config.machineHealth.notifications }),
    healthNotificationsChangedAt: config.machineHealthNotificationsChangedAt ?? 0,
  };
}

/** A later time than `changedAt`, so a change here beats a stored time from a clock running ahead. */
const restampAfter = (changedAt: number) => Math.max(Date.now(), changedAt + 1);

/** The new time for a switch the person changed between `previous` and `next`, or null when it wasn't. */
export function restampNotifySwitch(previous: AppConfig, next: AppConfig): number | null {
  const before = readNotifySwitch(previous);
  const after = readNotifySwitch(next);
  if (before.enabled === after.enabled || before.changedAt !== after.changedAt) return null;
  return restampAfter(after.changedAt);
}

/** The new time for a "Show cards on" the person changed between `previous` and `next`, or null when it wasn't. */
export function restampCardsOn(previous: AppConfig, next: AppConfig): number | null {
  const before = readNotifySwitch(previous);
  const after = readNotifySwitch(next);
  if (before.cardsOn?.id === after.cardsOn?.id || before.cardsOnChangedAt !== after.cardsOnChangedAt) return null;
  return restampAfter(after.cardsOnChangedAt ?? 0);
}

/** The new time for a machine health Notifications switch the person changed between `previous` and `next`, or null when it wasn't. */
export function restampHealthNotifications(previous: AppConfig, next: AppConfig): number | null {
  const before = readNotifySwitch(previous);
  const after = readNotifySwitch(next);
  if (before.healthNotifications === after.healthNotifications || before.healthNotificationsChangedAt !== after.healthNotificationsChangedAt) return null;
  return restampAfter(after.healthNotificationsChangedAt ?? 0);
}

/** Saves each part of `incoming` that beats this host's, keeping its time. The other Approvals settings stay per-machine. */
export async function applyNotifySwitch(configManager: ConfigManager, incoming: SharedNotifySwitch): Promise<{ notifySwitch: SharedNotifySwitch; changed: boolean }> {
  let changed = false;
  await configManager.updateConfigWith((config) => {
    const current = readNotifySwitch(config);
    const merged = mergeNotifySwitch(current, incoming).notifySwitch;
    const notify: Partial<NotifySettings> = {};
    const patch: Partial<AppConfig> = {};
    if (merged.changedAt !== current.changedAt || merged.enabled !== current.enabled) {
      notify.enabled = merged.enabled;
      patch.notifyEnabledChangedAt = merged.changedAt;
    }
    // A pick that wins at an equal time (the smaller id) is written too, so every host settles on it.
    if (merged.cardsOnChangedAt !== current.cardsOnChangedAt || merged.cardsOn?.id !== current.cardsOn?.id) {
      notify.cardsOn = merged.cardsOn ?? null;
      patch.notifyCardsOnChangedAt = merged.cardsOnChangedAt;
    }
    if (merged.healthNotificationsChangedAt !== current.healthNotificationsChangedAt || merged.healthNotifications !== current.healthNotifications) {
      patch.machineHealth = { notifications: merged.healthNotifications ?? false };
      patch.machineHealthNotificationsChangedAt = merged.healthNotificationsChangedAt;
    }
    if (Object.keys(notify).length > 0) patch.notify = notify;
    changed = Object.keys(patch).length > 0;
    return patch;
  });
  return { notifySwitch: readNotifySwitch(configManager.getConfig()), changed };
}

/** A newer Pane may send switches this one doesn't know; they are ignored. */
export const experimentalSwitchesSchema: BoundarySchema<ExperimentalSwitches> = boundary.record(boundary.object({ on: boundary.boolean, changedAt: boundary.number }));

/** This host's synced Experimental switches; one saved before sharing has time 0. */
export function readExperimentalSwitches(config: AppConfig): Record<SyncedExperimentalSwitch, ExperimentalSwitchState> {
  const entries = SYNCED_EXPERIMENTAL_SWITCHES.map(id => [id, { on: config[id] === true, changedAt: config.experimentalSwitchesChangedAt?.[id] ?? 0 }]);
  // SAFETY: built from every id of SYNCED_EXPERIMENTAL_SWITCHES.
  return Object.fromEntries(entries) as Record<SyncedExperimentalSwitch, ExperimentalSwitchState>;
}

/** New times for the switches the person changed between `previous` and `next`, or null when none changed. */
export function restampExperimentalSwitches(previous: AppConfig, next: AppConfig): AppConfig['experimentalSwitchesChangedAt'] | null {
  const before = readExperimentalSwitches(previous);
  const after = readExperimentalSwitches(next);
  const changed = SYNCED_EXPERIMENTAL_SWITCHES.filter(id => before[id].on !== after[id].on && before[id].changedAt === after[id].changedAt);
  if (changed.length === 0) return null;
  return { ...next.experimentalSwitchesChangedAt, ...Object.fromEntries(changed.map(id => [id, restampAfter(after[id].changedAt)])) };
}

/** Saves each switch of `incoming` that beats this host's, keeping its time. */
export async function applyExperimentalSwitches(configManager: ConfigManager, incoming: ExperimentalSwitches): Promise<{ switches: ExperimentalSwitches; changed: boolean }> {
  let changed = false;
  await configManager.updateConfigWith((config) => {
    const current = readExperimentalSwitches(config);
    const merged = mergeExperimentalSwitches(current, incoming);
    const patch: Partial<AppConfig> = {};
    const times = { ...config.experimentalSwitchesChangedAt };
    for (const id of SYNCED_EXPERIMENTAL_SWITCHES) {
      const state = merged[id];
      if (!state || (state.on === current[id].on && state.changedAt === current[id].changedAt)) continue;
      patch[id] = state.on;
      times[id] = state.changedAt;
    }
    changed = Object.keys(patch).length > 0;
    if (changed) patch.experimentalSwitchesChangedAt = times;
    return patch;
  });
  return { switches: readExperimentalSwitches(configManager.getConfig()), changed };
}

/** Names only: another computer's copy brings no login, folder or default, and nothing else in it is kept. */
export const accountNamesSchema: BoundarySchema<AccountNames> = boundary.record(boundary.object({
  name: boundary.nonEmptyString,
  changedAt: boundary.number,
  removed: boundary.optional(boundary.literal(true)),
}));

export function readAccountNames(config: AppConfig): AccountNames {
  return config.agentAccounts ?? {};
}

/** Saves each account of `incoming` that beats this host's. An id becomes a folder name, so any other is dropped. */
export async function applyAccountNames(configManager: ConfigManager, incoming: AccountNames): Promise<{ names: AccountNames; changed: boolean }> {
  const known = Object.fromEntries(Object.entries(incoming).filter(([id]) => isAccountId(id) && !isOriginalAccount(id)));
  let changed = false;
  await configManager.updateConfigWith((config) => {
    const current = readAccountNames(config);
    const merged = mergeAccountNames(current, known);
    changed = JSON.stringify(merged) !== JSON.stringify(current);
    return changed ? { agentAccounts: merged } : {};
  });
  return { names: readAccountNames(configManager.getConfig()), changed };
}
