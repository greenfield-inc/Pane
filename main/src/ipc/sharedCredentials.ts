import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { PaneCommandRegistry, PaneCommandValue } from '../daemon/commandRegistry';
import { getPaneEventSink } from '../core/runtime';
import {
  applyExperimentalSwitches,
  applyNotifySwitch,
  applySharedCredentials,
  experimentalSwitchesSchema,
  readExperimentalSwitches,
  readNotifySwitch,
  readSharedCredentials,
  sharedCredentialsSchema,
  sharedNotifySwitchSchema,
} from '../services/sharedCredentials';
import { paneSecretStore, type PaneSecretStore } from '../services/paneSecrets';
import { refuseLocalCaller } from './paneSecrets';
import { isKeptSeparate, refuseWhileSeparate } from '../services/computerSeparation';
import type { AppServices } from './types';

const trustedSchema = boundary.object({ clientId: boundary.nonEmptyString });

/**
 * Lets a paired device, or this computer's owner over a workspace, read this host's integration keys
 * and write newer ones. HTTP appends the trusted second argument only after it has authenticated one.
 * Never bound to the renderer: the desktop reads its own config directly.
 *
 * A computer kept separate gives nothing and takes nothing: `get` answers an empty set (no key, secret, secret
 * name or 1Password reference), and `apply` refuses before it reads what was sent. The Approvals switch
 * commands below are unchanged: a paired phone still reads and sets that on this computer.
 */
export function registerSharedCredentialHandlers(
  services: AppServices,
  commandRegistry: PaneCommandRegistry,
  secrets: PaneSecretStore = paneSecretStore(),
): void {
  const { configManager } = services;
  const readAll = async () => ({
    ...readSharedCredentials(configManager.getConfig()),
    ...await secrets.exportForSync(),
  });
  commandRegistry.register('credentials:shared:get', async (_input: PaneCommandValue, trusted: PaneCommandValue) => {
    // The local socket passes a caller's own "trusted" argument, so only paired devices over HTTP may sync.
    refuseLocalCaller();
    decodeBoundary(trusted, trustedSchema);
    // Empty, not an error: a client from before the switch reads it as a computer with nothing to share.
    if (isKeptSeparate(configManager.getConfig())) return {};
    return readAll();
  });
  commandRegistry.register('credentials:shared:apply', async (input: PaneCommandValue, trusted: PaneCommandValue) => {
    refuseLocalCaller();
    decodeBoundary(trusted, trustedSchema);
    // An error, so the sender counts nothing as applied here and reads nothing back.
    refuseWhileSeparate(configManager.getConfig(), 'it took none of the keys or secrets sent to it');
    const incoming = decodeBoundary(input, sharedCredentialsSchema);
    const { changed } = await applySharedCredentials(configManager, incoming);
    const changedSecrets = [
      ...(incoming.paneSecrets ? await secrets.applyFromSync(incoming.paneSecrets) : []),
      ...(incoming.paneSecretReferences ? await secrets.applyReferencesFromSync(incoming.paneSecretReferences) : []),
      ...(incoming.paneLogins ? await secrets.applyLoginsFromSync(incoming.paneLogins) : []),
      ...(incoming.paneSecretSites ? await secrets.applyStartSitesFromSync(incoming.paneSecretSites) : []),
    ];
    // Carries no values, so no key ever rides an event.
    if (changed.length + changedSecrets.length > 0) getPaneEventSink().send('remote:settings-changed');
    // The keys only, as before secrets: callers ignore the answer, so secret values never travel back.
    return readSharedCredentials(configManager.getConfig());
  });
  // The Approvals on/off switch, with the same callers. Their own commands, so a host too old for them refuses them plainly.
  commandRegistry.register('notify:switch:get', (_input: PaneCommandValue, trusted: PaneCommandValue) => {
    decodeBoundary(trusted, trustedSchema);
    return readNotifySwitch(configManager.getConfig());
  });
  commandRegistry.register('notify:switch:apply', async (input: PaneCommandValue, trusted: PaneCommandValue) => {
    decodeBoundary(trusted, trustedSchema);
    const { notifySwitch, changed } = await applyNotifySwitch(configManager, decodeBoundary(input, sharedNotifySwitchSchema));
    if (changed) getPaneEventSink().send('remote:settings-changed');
    return notifySwitch;
  });
  // The synced Experimental switches, with the same callers and their own commands for the same reason.
  commandRegistry.register('experimental:switches:get', (_input: PaneCommandValue, trusted: PaneCommandValue) => {
    decodeBoundary(trusted, trustedSchema);
    return readExperimentalSwitches(configManager.getConfig());
  });
  commandRegistry.register('experimental:switches:apply', async (input: PaneCommandValue, trusted: PaneCommandValue) => {
    decodeBoundary(trusted, trustedSchema);
    const { switches, changed } = await applyExperimentalSwitches(configManager, decodeBoundary(input, experimentalSwitchesSchema));
    if (changed) getPaneEventSink().send('remote:settings-changed');
    return switches;
  });
}
