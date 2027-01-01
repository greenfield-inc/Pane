import { useState } from 'react';
import { Download, MessageSquareText, RefreshCw } from 'lucide-react';
import { Button } from '../../ui/Button';
import { SettingsSection } from '../../ui/SettingsSection';
import { SettingRow, SettingsPage } from '../SettingRow';
import { ImmediateToggle, SegmentedControl } from '../SettingsControls';
import type { SettingsPersistence } from '../useSettingsPersistence';
import type { VersionInfo } from '../../../types/session';
import { API } from '../../../utils/api';
import type { HtmlFileOpenMode, QuitBehavior } from '../../../../../shared/types/config';
import { htmlFileOpenModeOf } from '../../../stores/configStore';
import { DEFAULT_BACKGROUND_ACTIVITY, type BackgroundActivityProfile } from '../../../../../shared/types/backgroundActivity';
import { isMac } from '../../../utils/platformUtils';
import { KeepAwakeSetting } from './KeepAwakeSetting';
import { PauseSettings } from './PauseSettings';
import { PortProbeSettings } from './PortProbeSettings';

interface GeneralSettingsProps {
  persistence: SettingsPersistence;
  onUpdate: (versionInfo: VersionInfo) => void;
  onSendFeedback: () => void;
}

export function GeneralSettings({ persistence, onUpdate, onSendFeedback }: GeneralSettingsProps) {
  const config = persistence.config!;
  const [updateInfo, setUpdateInfo] = useState<VersionInfo | null>(null);
  const [updateResult, setUpdateResult] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const checkNow = async () => {
    setChecking(true);
    setUpdateInfo(null);
    setUpdateResult(null);
    try {
      const response = await API.checkForUpdates();
      if (!response.success || !response.data) throw new Error(response.error || 'Failed to check for updates');
      setUpdateInfo(response.data);
      setUpdateResult(response.data.hasUpdate
        ? `Pane v${response.data.latest} is available. You are currently using v${response.data.current}.`
        : `Pane v${response.data.current} is up to date.`);
    } catch (error) {
      setUpdateResult(error instanceof Error ? error.message : 'Failed to check for updates');
    } finally {
      setChecking(false);
    }
  };

  return (
    <SettingsPage title="General" description="Application startup, quitting, update, feedback, and file-opening behavior.">
      <SettingsSection title="Updates" description="Keep Pane current. New releases download in the background.">
        <SettingRow
          settingId="automatic-updates"
          label="Check for updates automatically"
          description="Pane checks for a new release at launch and every few hours and downloads it in the background. Restart to update when you're ready."
          saveState={persistence.saveStates['automatic-updates']}
        >
          <ImmediateToggle
            label="Check for updates automatically"
            value={config.autoCheckUpdates !== false}
            onSave={(value) => persistence.saveConfig('automatic-updates', { autoCheckUpdates: value })}
          />
        </SettingRow>
        <SettingRow
          settingId="check-updates-now"
          label={updateInfo?.hasUpdate ? 'Update available' : 'Check now'}
          description={updateResult ?? 'Request the latest release status now.'}
        >
          <Button
            type="button"
            variant={updateInfo?.hasUpdate ? 'primary' : 'secondary'}
            size="sm"
            icon={updateInfo?.hasUpdate
              ? <Download className="h-4 w-4" />
              : <RefreshCw className="h-4 w-4" />}
            loading={checking}
            loadingText="Checking"
            onClick={updateInfo?.hasUpdate ? () => onUpdate(updateInfo) : checkNow}
          >
            {updateInfo?.hasUpdate ? 'Update Pane' : updateInfo ? 'Check Again' : 'Check Now'}
          </Button>
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Feedback" description="Tell the Pane maintainers what is working and what is not.">
        <SettingRow
          settingId="send-feedback"
          label="Send feedback"
          description="Report a bug, request a feature, or share general feedback. Pane files a public GitHub issue in greenfield-inc/Pane with your GitHub CLI account."
        >
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<MessageSquareText className="h-4 w-4" />}
            onClick={onSendFeedback}
          >
            Send Feedback
          </Button>
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Startup and quitting" description="When Pane starts, and what quitting does.">
        <SettingRow
          settingId="start-on-login"
          label="Start Pane when you log in"
          description="Ask the operating system to open Pane automatically after sign-in."
          saveState={persistence.saveStates['start-on-login']}
        >
          <ImmediateToggle
            label="Start Pane when you log in"
            value={config.autoStartOnBoot !== false}
            onSave={(value) => persistence.saveConfig('start-on-login', { autoStartOnBoot: value })}
          />
        </SettingRow>
        <SettingRow
          settingId="when-i-quit"
          label="When I quit Pane"
          description={isMac()
            ? 'Keep running leaves Pane in the menu bar with your agents working. Ask checks with you when something is running.'
            : 'Also applies when you close the window. Keep running leaves Pane in the system tray with your agents working. Ask checks with you when something is running.'}
          saveState={persistence.saveStates['when-i-quit']}
        >
          <SegmentedControl<QuitBehavior>
            label="When I quit Pane"
            columns={3}
            value={config.quitBehavior ?? 'ask'}
            options={[
              { id: 'ask', label: 'Ask' },
              { id: 'keep-running', label: 'Keep running' },
              { id: 'stop-agents', label: 'Stop agents' },
            ]}
            onChange={(value) => void persistence.saveConfig('when-i-quit', { quitBehavior: value })}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Power" description="System sleep while sessions are active, and Pane's own background checks.">
        <KeepAwakeSetting persistence={persistence} />
        <SettingRow
          settingId="background-activity"
          label="Background checks"
          description="Pane pauses its own checks for open ports and usage while nobody is looking. Agents, terminals and approvals always keep running."
          saveState={persistence.saveStates['background-activity']}
          details={(
            <p className="max-w-2xl text-xs leading-relaxed text-text-tertiary">
              Performance: never pause. Balanced: pause while the screen is locked or in Low Power Mode. Battery saver:
              also pause on battery. Opening Pane or the Pane phone app catches up at once.
            </p>
          )}
        >
          <SegmentedControl<BackgroundActivityProfile>
            label="Background checks"
            columns={3}
            value={config.backgroundActivity ?? DEFAULT_BACKGROUND_ACTIVITY}
            options={[
              { id: 'performance', label: 'Performance' },
              { id: 'balanced', label: 'Balanced' },
              { id: 'batterySaver', label: 'Battery saver' },
            ]}
            onChange={(value) => void persistence.saveConfig('background-activity', { backgroundActivity: value })}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Ports" description="How the Ports list learns what each listening port serves.">
        <PortProbeSettings persistence={persistence} />
      </SettingsSection>

      <SettingsSection title="Pause" description="Paused Panes stop their processes and keep their conversations until you resume them.">
        <PauseSettings persistence={persistence} />
      </SettingsSection>

      <SettingsSection title="Files" description="How Pane opens files you click in Explorer.">
        <SettingRow
          settingId="html-file-open-mode"
          label="Open HTML files"
          description="What a click on an .html file in Explorer opens. Agents' runpane panels open is unaffected."
          saveState={persistence.saveStates['html-file-open-mode']}
        >
          <SegmentedControl<HtmlFileOpenMode>
            label="Open HTML files"
            value={htmlFileOpenModeOf(config)}
            options={[{ id: 'preview', label: 'Preview in browser' }, { id: 'source', label: 'Edit source' }]}
            onChange={(value) => void persistence.saveConfig('html-file-open-mode', { htmlFileOpenMode: value })}
          />
        </SettingRow>
      </SettingsSection>
    </SettingsPage>
  );
}
