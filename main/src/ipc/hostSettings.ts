import { configuredAgentSchema } from '../../../shared/agents';
import { isValidArchiveRetentionDays } from '../../../shared/constants/archiveRetention';
import { PaneError } from '../../../shared/paneError';
import { isValidAutoPauseHours, isValidChatReleaseMinutes } from '../../../shared/types/autoPause';
import { BACKGROUND_ACTIVITY_PROFILES } from '../../../shared/types/backgroundActivity';
import type { UpdateConfigRequest } from '../../../shared/types/config';
import { SHORTCUT_LETTER } from '../../../shared/utils/terminalShortcuts';
import { boundary, decodeBoundary, type BoundarySchema } from '../../../shared/validation/boundaryDecoder';
import type { PaneCommandValue } from '../daemon/commandRegistry';
import { agentPresetFields, sectionSchemas, sessionPreferenceFields } from '../services/setupTransfer';

const toggle = boundary.optional(boundary.boolean);
const string = boundary.optional(boundary.string);
const strings = boundary.optional(boundary.array(boundary.string));
const usageMode = boundary.optional(boundary.enumeration('ask', 'auto', 'off'));
const positive = boundary.optional(boundary.refine(boundary.number, n => Number.isInteger(n) && n > 0, 'expected a positive integer'));

const shortcutLetter: BoundarySchema<string> = {
  decode(current) {
    const value = boundary.string.decode(current);
    return SHORTCUT_LETTER.test(value) ? value : current.fail('expected one letter from a to z');
  },
};

/** Only these fields travel, in either direction. Nested schemas also leave out host bookkeeping. */
export const hostFields = {
  ...agentPresetFields,
  sessionCreationPreferences: boundary.optional(boundary.object({
    ...sessionPreferenceFields,
    showSessionOptions: toggle,
    baseBranch: string,
  })),
  pinnedProfiles: strings,
  customCommands: boundary.optional(sectionSchemas.customCommands),
  agentContext: boundary.optional(boundary.object({
    managedAgentsMd: toggle, registerMcp: toggle, homeSkill: toggle, mcpToolsets: strings,
  })),
  claudeExecutablePath: string,
  additionalPaths: strings,
  systemPromptAppend: string,
  useInteractiveMode: toggle,
  usePtyHost: toggle,
  answerPromptsFromPane: toggle,
  agentFarmTelemetry: toggle,
  chatTabsEnabled: toggle,
  chatPromptSuggestions: toggle,
  autoContinueSessions: toggle,
  usageLimitMode: usageMode,
  usageLimitReturn: usageMode,
  usageLimitFallbacks: boundary.optional(boundary.array(configuredAgentSchema)),
  snoozeMorningMinutes: boundary.optional(boundary.refine(boundary.number, n => Number.isInteger(n) && n >= 0 && n < 1440, 'expected minutes after midnight')),
  terminalShortcuts: boundary.optional(boundary.array(boundary.object({
    id: boundary.nonEmptyString,
    label: boundary.string,
    key: shortcutLetter,
    text: boundary.string,
    enabled: boundary.boolean,
  }))),
  preferredShell: boundary.optional(boundary.enumeration('auto', 'gitbash', 'powershell', 'pwsh', 'cmd')),
  gitAttributionEnabled: toggle,
  enableCommitFooter: toggle,
  worktreeFileSync: boundary.optional(sectionSchemas.worktreeFileSync),
  archiveRetentionDays: boundary.optional(boundary.refine(boundary.number, isValidArchiveRetentionDays, 'expected whole days from 1 to 365')),
  keepAwakeWhileSessionsActive: toggle,
  keepAwakeWhilePluggedIn: toggle,
  keepAwakeOnBattery: toggle,
  backgroundActivity: boundary.optional(boundary.enumeration(...BACKGROUND_ACTIVITY_PROFILES)),
  portProbesEnabled: toggle,
  portProbeExcludedPorts: string,
  resumePausedOnOpen: toggle,
  autoPauseEnabled: toggle,
  autoPauseAfterHours: boundary.optional(boundary.refine(boundary.number, isValidAutoPauseHours, 'expected whole hours from 1 to 720')),
  chatIdleReleaseMinutes: boundary.optional(boundary.refine(boundary.number, isValidChatReleaseMinutes, 'expected whole minutes from 5 to 1440')),
  machineHealth: boundary.optional(boundary.object({
    diskWarningGB: positive, diskCriticalGB: positive, leakWindowMinutes: positive, leakSliceMinutes: positive,
    leakMinRssMB: positive, leakMinGrowthMB: positive, leakMinGrowthPercent: positive, leakMinAgeMinutes: positive,
    autoClearAgentTemp: toggle, autoClearPausedScratch: toggle, autoClearArchivedFolders: toggle,
    autoArchiveFinished: toggle, finishedIdleDays: positive, pauseIdleHours: positive,
    autoPauseUnderPressure: toggle, holdTodoAgents: toggle, notifications: toggle,
  })),
} satisfies { [K in keyof UpdateConfigRequest]?: BoundarySchema<UpdateConfigRequest[K]> };

const hostSchema = boundary.object(hostFields);
export function hostSettings(value: PaneCommandValue, patch = false): UpdateConfigRequest {
  if (patch && Object.keys(decodeBoundary(value, boundary.jsonObject)).some(key => !Object.hasOwn(hostFields, key))) {
    throw new PaneError('ERR_HOST_SETTINGS_FIELD', 'The update contains a setting this host cannot change.', 'Update Pane on both computers and try again.');
  }
  return decodeBoundary(value, hostSchema);
}

export function desktopSettings<T extends UpdateConfigRequest>(config: T): T {
  const local = { ...config };
  for (const key of Object.keys(hostFields)) Reflect.deleteProperty(local, key);
  return local;
}
