import type { PaneLoginMeta, PaneSecretMeta, PaneSecretReferenceMeta, PaneSecretSitesMeta } from '../services/paneSecrets';
import type { AppConfig as SharedAppConfig } from '../../../shared/types/config';
import type { LeaderboardConfig } from '../../../shared/types/leaderboard';
import type { WorkspaceAccessConfig } from '../../../shared/types/workspaceAccess';
import type { SessionRetention } from '../../../shared/types/orchestrationSession';
import type { SyncedExperimentalSwitch } from '../../../shared/types/experimentalSwitches';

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
  /** This Pane install's id, which other machines know it by (as "Show cards on" names it). Created on first start. */
  machineId?: string;
  // Entries each Session keeps before the oldest are dropped; a missing value uses the default
  retention?: Partial<SessionRetention>;
  // Set by the start that turned Profiles on for this install (D-718), so it happens once.
  profilesTurnedOnOnce?: boolean;
  // Set once Notify has shown the one-time note about Claude prompts.
  claudePromptsNoteShown?: boolean;
  /**
   * "Keep this computer separate" (Settings › Remote Access): this computer links with no other computer and neither
   * gives nor takes keys or secrets. Changed only on this computer: see `services/computerSeparation.ts`.
   */
  keepSeparate?: boolean;
  // Codeless remote access over Tailscale (runpane workspace and desktop remote mode)
  workspaces?: WorkspaceAccessConfig;
  // Leaderboard opt-in and cached state
  leaderboard?: LeaderboardConfig;
}
