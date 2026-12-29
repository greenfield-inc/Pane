import type { PaneLimitedSecretMeta, PaneLoginMeta, PaneSecretMeta, PaneSecretReferenceMeta, PaneSecretSitesMeta } from '../services/paneSecrets';
import type { AppConfig as SharedAppConfig } from '../../../shared/types/config';
import type { LeaderboardConfig } from '../../../shared/types/leaderboard';
import type { WorkspaceAccessConfig } from '../../../shared/types/workspaceAccess';
import type { SessionRetention } from '../../../shared/types/orchestrationSession';
import type { SyncedExperimentalSwitch } from '../../../shared/types/experimentalSwitches';
import type { AccountChoices, AccountNames, AccountVendor } from '../../../shared/types/agentAccounts';

/** The saved config: the shared settings plus the fields only main reads. */
export interface AppConfig extends SharedAppConfig {
  /** Pane secrets index by `<project>/<NAME>`: when and where each was set or deleted. Values live in the OS store, never here. */
  paneSecrets?: Record<string, PaneSecretMeta>;
  /** 1Password references by `<project>/<NAME>`. Addresses only: their values exist only in leases. */
  paneSecretReferences?: Record<string, PaneSecretReferenceMeta>;
  /** Where agents start with a normal secret, typed or from 1Password, by `<project>/<NAME>`. A hint: it limits nothing. */
  paneSecretSites?: Record<string, PaneSecretSitesMeta>;
  /** Typed strict secrets (logins) by `<project>/<NAME>` and their sites. The stored value holds the sites too, and a fill needs both to agree. */
  paneLogins?: Record<string, PaneLoginMeta>;
  /** Secrets that work only in some Session Groups, by `<project>/<NAME>`. One listed here is in none of the lists above. */
  paneLimitedSecrets?: Record<string, PaneLimitedSecretMeta>;
  /** Lease length per secret project, in ms (default 24 h). */
  secretLeaseLengths?: Record<string, number>;
  /** The 1Password vault "Move to 1Password" writes into. */
  onePasswordMoveVault?: string;
  /** Epoch ms `machineHealth.notifications` last changed, on the machine where the person changed it; shared with it. Absent: 0. */
  machineHealthNotificationsChangedAt?: number;
  /** Epoch ms `notify.enabled` last changed, on the machine where the person changed it; shared with it. Absent: 0. */
  notifyEnabledChangedAt?: number;
  /** Epoch ms `notify.cardsOn` last changed, on the machine where the person changed it; shared with it. Absent: 0. */
  notifyCardsOnChangedAt?: number;
  /** Epoch ms each synced Experimental switch (SYNCED_EXPERIMENTAL_SWITCHES) last changed, on the machine where the person changed it. Absent: 0. */
  experimentalSwitchesChangedAt?: Partial<Record<SyncedExperimentalSwitch, number>>;
  /** The names of the accounts the person added (docs/ACCOUNTS.md), the same on all their computers. Never a login. */
  agentAccounts?: AccountNames;
  /** The account each vendor's agents use on this computer. Absent: the login its tool already had. */
  agentAccountDefaults?: AccountChoices;
  /** What the person calls the login each tool already had here. */
  agentAccountOriginalNames?: Partial<Record<AccountVendor, string>>;
  /** This Pane install's id, which other machines know it by (as "Show cards on" names it). Created on first start. */
  machineId?: string;
  // Entries each Session keeps before the oldest are dropped; a missing value uses the default
  retention?: Partial<SessionRetention>;
  // Set by the start that turned Profiles on for this install (D-718), so it happens once.
  profilesTurnedOnOnce?: boolean;
  // Set by the start that turned on resuming a paused Pane when it is opened, so it happens once.
  resumeOnOpenTurnedOnOnce?: boolean;
  // Set once Notify has shown the one-time note about Claude prompts.
  claudePromptsNoteShown?: boolean;
  // Codeless remote access over Tailscale (runpane workspace and desktop remote mode)
  workspaces?: WorkspaceAccessConfig;
  // Leaderboard opt-in and cached state
  leaderboard?: LeaderboardConfig;
}
