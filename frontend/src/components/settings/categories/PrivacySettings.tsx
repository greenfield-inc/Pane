import { useEffect } from 'react';
import { requestOpenSettings } from '../../../utils/openSettings';
import { isWindows } from '../../../utils/platformUtils';
import { SettingsSection } from '../../ui/SettingsSection';
import { BrowserDataSetting } from './BrowserDataSetting';
import { PaneCloudSettings } from './PaneCloudSettings';
import { SettingRow, SettingsPage } from '../SettingRow';
import { ImmediateToggle } from '../SettingsControls';
import type { SettingsPersistence } from '../useSettingsPersistence';
import {
  aliasInstallIdentity,
  aliasInstallIdentityDirect,
  aliasWebVisitor,
  aliasWebVisitorDirect,
  captureAndOptOut,
  captureUnconditionally,
  discardPendingEvents,
  flushPendingEvents,
  initPostHog,
} from '../../../services/posthog';
import type { AnalyticsIdentity } from '../../../../../shared/types/config';

/** Pane asks one shell, so on Windows an opt-out can be somewhere it doesn't look. */
const WINDOWS_NOTE = ' DO_NOT_TRACK stops all of this too, if you set it as a Windows environment variable. Pane does not see one that is set only inside a WSL distro, or only in a shell other than the one its terminals use.';

/** Why the switch is locked. */
const ENVIRONMENT_NOTES = {
  'opted-out': 'DO_NOT_TRACK or RUNPANE_TELEMETRY_DISABLED is set, so Pane sends no analytics, error reports or ping until it is unset. ',
  development: 'This Pane runs from source or has the CI environment variable set, so it sends no analytics, error reports or ping. ',
  asking: 'Pane is asking your shell whether DO_NOT_TRACK is set, and sends no analytics, error reports or ping until it answers. ',
  unanswered: 'Your shell did not say whether DO_NOT_TRACK is set, so Pane sends no analytics, error reports or ping. It asks again when you restart it. ',
};

export function PrivacySettings({ persistence }: { persistence: SettingsPersistence }) {
  const config = persistence.config!;
  const analytics = config.analytics ?? { enabled: true };

  useEffect(() => {
    if (analytics.enabled) {
      void captureUnconditionally('analytics_settings_disclosure_viewed', { experiment: 'analytics_default_on' });
    }
  }, [analytics.enabled]);

  const resolveIdentity = async (): Promise<AnalyticsIdentity | undefined> => {
    try {
      const response = await window.electronAPI?.analytics?.getIdentity?.();
      return response?.success ? response.data : undefined;
    } catch {
      return undefined;
    }
  };

  const syncAnalytics = async (enabled: boolean, identity?: AnalyticsIdentity) => {
    initPostHog({
      enabled,
      posthogApiKey: analytics.posthogApiKey,
      posthogHost: analytics.posthogHost,
      identity,
    }, { flushPendingEvents: false });
    if (enabled) {
      aliasInstallIdentity(identity);
      if (identity?.webDistinctId) {
        aliasWebVisitor(identity.webDistinctId, identity.distinctId);
        void window.electronAPI?.analytics?.redeemAttribution?.();
      }
      await captureUnconditionally('analytics_opted_in', undefined, identity);
      flushPendingEvents();
      return;
    }
    await aliasInstallIdentityDirect(identity);
    if (identity?.webDistinctId) {
      await aliasWebVisitorDirect(identity);
      void window.electronAPI?.analytics?.redeemAttribution?.();
    }
    await captureAndOptOut('analytics_opted_out', undefined, identity);
    discardPendingEvents();
  };

  const saveAnalytics = async (enabled: boolean): Promise<boolean> => {
    const saved = await persistence.saveConfig('analytics', { analytics: { ...analytics, enabled } });
    if (!saved) return false;
    try {
      await syncAnalytics(enabled, await resolveIdentity());
      return true;
    } catch (error) {
      persistence.reportSaveError('analytics', error instanceof Error ? error.message : 'Analytics preference saved, but runtime sync failed');
      return true;
    }
  };

  return (
    <SettingsPage title="Privacy" description="Review and control what Pane shares.">
      <SettingsSection title="Analytics">
        <SettingRow
          settingId="analytics"
          label="Product analytics"
          description={`${analytics.disabledByEnvironment ? ENVIRONMENT_NOTES[analytics.disabledByEnvironment] : ''}Product analytics are on by default. Pane collects feature usage and may associate it with locally available GitHub or Git account details, such as a username or email. App error reports contain coarse error details and relative app stack locations. Pane never collects prompts, code, or repository paths. Pane also sends a ping with this install's ID, app version and OS each time it starts and every 24 hours while it runs, so we can count active installs. Turn this off to stop product analytics, error reports and the ping. The ping and analytics also note whether Pane runs in CI, in a container, in WSL or without a display, so we can tell people apart from automated installs.${isWindows() ? WINDOWS_NOTE : ''}`}
          saveState={persistence.saveStates.analytics}
        >
          <ImmediateToggle label="Allow product analytics" value={analytics.enabled === true} onSave={saveAnalytics} disabled={analytics.disabledByEnvironment !== undefined} />
        </SettingRow>
      </SettingsSection>
      <PaneCloudSettings persistence={persistence} />
      <SettingsSection title="Browser">
        <BrowserDataSetting />
        <p className="text-sm text-text-secondary">
          What agents may do in browser tabs is in{' '}
          <button type="button" className="text-interactive hover:text-interactive-hover underline-offset-2 hover:underline" onClick={() => requestOpenSettings({ category: 'browser', setting: 'browser-agent-tools' })}>Settings › Browser</button>.
        </p>
      </SettingsSection>
    </SettingsPage>
  );
}
