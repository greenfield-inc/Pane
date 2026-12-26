import { useEffect, useState } from 'react';
import { ConfirmDialog } from '../../ConfirmDialog';
import { Button } from '../../ui/Button';
import { Textarea } from '../../ui/Input';
import { Skeleton, SkeletonSwap, TextBone, LoadingStatus } from '../../ui/Skeleton';
import { SettingsSection } from '../../ui/SettingsSection';
import { SettingRow, SettingsPage } from '../SettingRow';
import { ImmediateToggle } from '../SettingsControls';
import type { SettingsPersistence } from '../useSettingsPersistence';
import { hasSessionsToMove } from '../../../utils/sessionsToMove';
import { autoContinueEnabled } from '../../../../../shared/autoContinue';
import { isMissionControlEnabled, isNotesEnabled, isProfilesEnabled, isSessionGroupsEnabled } from '../../../stores/configStore';
import { usePaneCloudStore } from '../../../stores/paneCloudStore';
import type { Journey, JourneyTimingSummary } from '../../../../../shared/types/journeyTimings';
import type { IPCResponse } from '../../../utils/api';

const JOURNEY_LABELS = {
  app_launch: 'App launch',
  create_pane: 'Create a pane',
  switch_pane: 'Open or switch a pane',
  send_prompt: 'Send a prompt',
} satisfies Record<Journey, string>;

const formatDuration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

interface AdvancedSettingsProps {
  persistence: SettingsPersistence;
  platform: string;
  onDirtyChange: (dirty: boolean) => void;
}

export function AdvancedSettings({ persistence, platform, onDirtyChange }: AdvancedSettingsProps) {
  const config = persistence.config!;
  const cloudAvailable = usePaneCloudStore(state => state.cloud?.available === true);
  const persistedPaths = config.additionalPaths ?? [];
  const persistedPathsKey = JSON.stringify(persistedPaths);
  const [pathsText, setPathsText] = useState(persistedPaths.join('\n'));
  const dirty = pathsText !== persistedPaths.join('\n');
  const [journeyTimings, setJourneyTimings] = useState<JourneyTimingSummary[] | null>(null);
  const [askingToMove, setAskingToMove] = useState(false);

  useEffect(() => {
    void window.electronAPI.invoke('journeys:summary')
      .then((response: IPCResponse<JourneyTimingSummary[]>) => setJourneyTimings(response.success ? response.data ?? [] : []))
      .catch(() => setJourneyTimings([]));
  }, []);

  // SAFETY: App-owned storage writes this value through the matching typed serializer.
  useEffect(() => setPathsText((JSON.parse(persistedPathsKey) as string[]).join('\n')), [persistedPathsKey]);
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const applyPaths = async () => {
    const paths = [...new Set(pathsText.split('\n').map((path) => path.trim()).filter(Boolean))];
    const saved = await persistence.saveConfig('additional-paths', { additionalPaths: paths });
    if (saved) onDirtyChange(false);
  };

  const saveSessionWorkers = async (value: boolean) => {
    const saved = await persistence.saveConfig('session-workers', { sessionWorkersEnabled: value });
    if (saved && value && config.sessionWorkersInExistingEnabled !== true) {
      // Not awaited: a slow computer must not hold the switch.
      void hasSessionsToMove().then(setAskingToMove, () => undefined);
    }
    return saved;
  };
  const moveExistingSessions = (value: boolean) => persistence.saveConfig('session-workers-existing', { sessionWorkersInExistingEnabled: value });

  return (
    <SettingsPage title="Advanced" description="Application diagnostics, terminal backend isolation, process environment, and experimental features.">
      <SettingsSection title="Diagnostics">
        <SettingRow
          settingId="verbose-logging"
          label="Verbose logging"
          description="Write detailed pane creation and agent execution logs for troubleshooting."
          saveState={persistence.saveStates['verbose-logging']}
        >
          <ImmediateToggle
            label="Verbose logging"
            value={config.verbose === true}
            onSave={(value) => persistence.saveConfig('verbose-logging', { verbose: value })}
          />
        </SettingRow>
        <SettingRow
          settingId="journey-timings"
          label="Journey timings"
          description="Time from your action to the result on screen, over the last 200 runs of each. Never leaves this device."
          align="start"
        >
          <SkeletonSwap loading={!journeyTimings} skeleton={
            <>
              <Skeleton>
                <table className="text-xs tabular-nums">
                  <thead>
                    <tr>
                      <th className="pr-4 text-left font-medium"><TextBone text="Journey" /></th>
                      <th className="px-2 text-right font-medium"><TextBone text="p50" /></th>
                      <th className="px-2 text-right font-medium"><TextBone text="p75" /></th>
                      <th className="pl-2 text-right font-medium"><TextBone text="Runs" /></th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.values(JOURNEY_LABELS).map((label) => (
                      <tr key={label}>
                        <td className="pr-4"><TextBone text={label} /></td>
                        <td className="px-2 text-right"><TextBone text="000 ms" /></td>
                        <td className="px-2 text-right"><TextBone text="000 ms" /></td>
                        <td className="pl-2 text-right"><TextBone text="000" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Skeleton>
              <LoadingStatus label="Loading journey timings" />
            </>
          }>
            {journeyTimings?.length ? (
              <table className="text-xs text-text-secondary tabular-nums">
                <thead className="text-text-tertiary">
                  <tr>
                    <th className="pr-4 text-left font-medium">Journey</th>
                    <th className="px-2 text-right font-medium">p50</th>
                    <th className="px-2 text-right font-medium">p75</th>
                    <th className="pl-2 text-right font-medium">Runs</th>
                  </tr>
                </thead>
                <tbody>
                  {journeyTimings.map((timing) => (
                    <tr key={timing.journey}>
                      <td className="pr-4">{JOURNEY_LABELS[timing.journey]}</td>
                      <td className="px-2 text-right">{formatDuration(timing.p50Ms)}</td>
                      <td className="px-2 text-right">{formatDuration(timing.p75Ms)}</td>
                      <td className="pl-2 text-right">{timing.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <span className="text-xs text-text-tertiary">No timings yet</span>
            )}
          </SkeletonSwap>
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Terminal backend">
        <SettingRow
          settingId="pty-host"
          label="Use isolated PTY host"
          description="Run terminal processes in a separate utility process for crash isolation. This is experimental and especially useful for Claude Code on macOS. Restart Pane after changing it."
          saveState={persistence.saveStates['pty-host']}
        >
          <ImmediateToggle
            label="Use isolated PTY host"
            value={config.usePtyHost === true}
            onSave={(value) => persistence.saveConfig('pty-host', { usePtyHost: value })}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Environment">
        <SettingRow
          settingId="additional-paths"
          label="Additional PATH directories"
          description="Add one directory per line to the PATH used by all Pane tools. Restart Pane for all processes to pick up changes."
          saveState={persistence.saveStates['additional-paths']}
          align="start"
        >
          <div className="w-full space-y-2 sm:w-[430px]">
            <Textarea
              aria-label="Additional PATH directories"
              value={pathsText}
              onChange={(event) => setPathsText(event.target.value)}
              rows={5}
              placeholder={platform === 'win32' ? 'C:\\tools\\bin\n%USERPROFILE%\\bin' : '/opt/homebrew/bin\n~/.local/bin'}
              fullWidth
            />
            <div className="flex justify-end">
              <Button type="button" size="sm" disabled={!dirty} onClick={applyPaths}>Apply</Button>
            </div>
          </div>
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Experimental" description={`Turning a switch here on or off does the same on your other computers in Pane, except Auto-continue Sessions${cloudAvailable ? ', Pane Cloud' : ''}${platform === 'darwin' ? ', Use this Mac from your phone, Use this Mac from your other computers' : ''} and Attention inbox, which stay as set on each computer.`}>
        <SettingRow
          settingId="mission-control"
          label="Mission Control"
          description="Add a sidebar view that shows every agent pane in one live grid."
          saveState={persistence.saveStates['mission-control']}
        >
          <ImmediateToggle
            label="Mission Control"
            value={isMissionControlEnabled(config)}
            onSave={(value) => persistence.saveConfig('mission-control', { missionControlEnabled: value })}
          />
        </SettingRow>
        <SettingRow
          settingId="notes"
          label="Notes"
          description="Add Notes tabs and the terminal's Add to notes action, and let agents read the notes scoped to their Pane. New terminals pick up the change. Turning it off hides Notes and keeps every saved note."
          saveState={persistence.saveStates.notes}
        >
          <ImmediateToggle
            label="Notes"
            value={isNotesEnabled(config)}
            onSave={(value) => persistence.saveConfig('notes', { notesEnabled: value })}
          />
        </SettingRow>
        <SettingRow
          settingId="session-groups"
          label="Session Groups"
          description="Show group tiles above your Sessions, on this computer and on phones paired to it: filter by group, drag Sessions onto a group, and give each group instructions for its agents. Turning it off hides groups and keeps them, with the Sessions in them."
          saveState={persistence.saveStates['session-groups']}
        >
          <ImmediateToggle
            label="Session Groups"
            value={isSessionGroupsEnabled(config)}
            onSave={(value) => persistence.saveConfig('session-groups', { sessionGroupsEnabled: value })}
          />
        </SettingRow>
        {cloudAvailable && (
          <SettingRow
            settingId="pane-cloud"
            label="Pane Cloud"
            description="Save Sessions to your organization, where everyone in it can read them. Nothing is saved until you sign in under Privacy and choose what to save. Turning it off stops saving from this computer; what was saved stays."
            saveState={persistence.saveStates['pane-cloud']}
          >
            <ImmediateToggle label="Pane Cloud" value={config.paneCloudEnabled === true} onSave={(value) => persistence.saveConfig('pane-cloud', { paneCloudEnabled: value })} />
          </SettingRow>
        )}
        <SettingRow
          settingId="session-workers"
          label="Sessions: Branches and Workers"
          description="An early look at Sessions that run their branches and workers with Pane's own commands. New Sessions learn them; Sessions you already have keep their instructions unless you choose otherwise below."
          saveState={persistence.saveStates['session-workers']}
        >
          <ImmediateToggle
            label="Sessions: Branches and Workers"
            value={config.sessionWorkersEnabled === true}
            onSave={saveSessionWorkers}
          />
        </SettingRow>
        {config.sessionWorkersEnabled === true && (
          <SettingRow
            settingId="session-workers-existing"
            label="Use it in the Sessions I already have too"
            description="Every open Session on your computers moves to the new commands, and archived ones when you reopen them. Work in progress carries on, and a running agent is told once. Turning this off gives those Sessions their old instructions back."
            saveState={persistence.saveStates['session-workers-existing']}
          >
            <ImmediateToggle
              label="Use Branches and Workers in the Sessions I already have too"
              value={config.sessionWorkersInExistingEnabled === true}
              onSave={moveExistingSessions}
            />
          </SettingRow>
        )}
        <ConfirmDialog
          isOpen={askingToMove && config.sessionWorkersEnabled === true && config.sessionWorkersInExistingEnabled !== true}
          onClose={() => setAskingToMove(false)}
          onConfirm={() => void moveExistingSessions(true)}
          title="Move the Sessions you already have too?"
          message="They can switch to the new commands now, or you can use them only in new Sessions. Work in progress carries on, and you can change this in the setting below."
          confirmText="Move them too"
          cancelText="Only new Sessions"
          variant="primary"
          focusCancel
        />
        <SettingRow
          settingId="approval-comments"
          label="Approval comments"
          description="Comment on an approval without answering it: the agent replies on the card, and the card stays with you. When this is off, a card has one reply box, and what you send with a pick goes as one answer."
          saveState={persistence.saveStates['approval-comments']}
        >
          <ImmediateToggle
            label="Approval comments"
            value={config.approvalCommentsEnabled === true}
            onSave={(value) => persistence.saveConfig('approval-comments', { approvalCommentsEnabled: value })}
          />
        </SettingRow>
        {platform === 'darwin' && (
          <SettingRow
            settingId="remote-screen"
            label="Use this Mac from your phone (experimental)"
            description="Phones linked with Full access get a screen button that shows this Mac full screen, to tap, type and scroll. Turning it off ends a screen in use. It applies to this Mac only, never to your other computers, since it hands control of this Mac to your phone."
            saveState={persistence.saveStates['remote-screen']}
          >
            <ImmediateToggle
              label="Use this Mac from your phone"
              value={config.remoteScreenEnabled === true}
              onSave={(value) => persistence.saveConfig('remote-screen', { remoteScreenEnabled: value })}
            />
          </SettingRow>
        )}
        {platform === 'darwin' && (
          <SettingRow
            settingId="remote-screen-computers"
            label="Use this Mac from your other computers (experimental)"
            description="Computers linked with Full access that are yours can open this Mac’s screen as a tab in Pane, and use its pointer, keyboard and copied text. Turning it off ends a screen in use. It applies to this Mac only, since it hands control of this Mac to them."
            saveState={persistence.saveStates['remote-screen-computers']}
          >
            <ImmediateToggle
              label="Use this Mac from your other computers"
              value={config.remoteScreenComputersEnabled === true}
              onSave={(value) => persistence.saveConfig('remote-screen-computers', { remoteScreenComputersEnabled: value })}
            />
          </SettingRow>
        )}
        <SettingRow
          settingId="auto-continue"
          label="Auto-continue Sessions"
          description={`Pane continues a Session's orchestrator when a worker finishes, asks or stops, or when a pull request needs a look. Each update starts a turn on your agent's plan. It applies to the Sessions on this computer whose orchestrator is in a chat tab, or is Claude Code or Codex in a terminal, and stays as set on this computer, never on your other computers, since it starts turns here.${platform === 'win32' ? ' Orchestrators in Windows and WSL terminals keep their own watch for now; chat tabs continue.' : config.usePtyHost ? ' While the isolated PTY host is on, orchestrators in terminals keep their own watch; chat tabs continue.' : ''}`}
          saveState={persistence.saveStates['auto-continue']}
        >
          <ImmediateToggle
            label="Auto-continue Sessions"
            value={autoContinueEnabled(config)}
            onSave={(value) => persistence.saveConfig('auto-continue', { autoContinueSessions: value })}
          />
        </SettingRow>
        <SettingRow
          settingId="profiles"
          label="Profiles"
          description="Run agents through Pane's own Agent Farm: the agent-farm command in Pane's terminals, chat tab profiles and Session moves use the copy bundled with Pane, with its own profiles. Its telemetry stays off until you turn it on in AI & Agents. Turning it off puts back the agent-farm on your PATH and Agent Farm's own telemetry setting; your profiles and settings are kept, and so is a telemetry setting you made before. The next command in an open terminal, and new tabs and Sessions, pick up the change; in a login Bash or Git Bash terminal that already ran agent-farm, run hash -r or open a new terminal."
          saveState={persistence.saveStates.profiles}
        >
          <ImmediateToggle
            label="Profiles"
            value={isProfilesEnabled(config)}
            onSave={(value) => persistence.saveConfig('profiles', { sessionProfilesEnabled: value })}
          />
        </SettingRow>
        <SettingRow
          settingId="attention-inbox"
          label="Attention inbox"
          description="List only the Panes that need you in the sidebar: waiting on you, finished, or errored. Running Panes are counted below the list, and Show all lists every Pane."
          saveState={persistence.saveStates['attention-inbox']}
        >
          <ImmediateToggle
            label="Attention inbox"
            value={persistence.preferences.sidebarAttentionInbox}
            onSave={(value) => persistence.savePreference('sidebarAttentionInbox', value)}
          />
        </SettingRow>
      </SettingsSection>
    </SettingsPage>
  );
}
