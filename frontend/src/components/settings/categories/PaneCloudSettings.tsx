import { useOrganizationName, usePaneCloudStore } from '../../../stores/paneCloudStore';
import { SignInCode } from '../../paneCloud/SignInCode';
import { usePaneCloudSignIn } from '../../paneCloud/usePaneCloudSignIn';
import { Button } from '../../ui/Button';
import { Input } from '../../ui/Input';
import { SettingsSection } from '../../ui/SettingsSection';
import { SettingRow } from '../SettingRow';
import type { SettingsPersistence } from '../useSettingsPersistence';

/** Privacy › Pane Cloud: the service, and who is signed in. Each group's page turns saving on. */
export function PaneCloudSettings({ persistence }: { persistence: SettingsPersistence }) {
  const cloud = usePaneCloudStore(state => state.cloud);
  const nameOf = useOrganizationName();
  const { address, setAddress, saveAddress, start, stop, waiting, checking, code, problem } = usePaneCloudSignIn(paneCloudService => persistence.saveConfig('pane-cloud-service', { paneCloudService }));
  if (!cloud?.available) return null;

  const { signedIn } = cloud;
  const organizations = signedIn?.organizations.map(nameOf) ?? [];
  return (
    <SettingsSection title="Pane Cloud" description="Saves a group’s Sessions to your organization. Off until you turn it on, on that group’s page.">
      <SettingRow settingId="pane-cloud-service" label="Service address" description={signedIn ? 'Sign out to change it.' : 'Where your organization’s Sessions are kept. Ask whoever runs it.'} saveState={persistence.saveStates['pane-cloud-service']}>
        <Input aria-label="Service address" placeholder="https://" value={address} disabled={Boolean(signedIn || waiting)} className="w-72 text-sm"
          onChange={event => setAddress(event.target.value)} onBlur={() => void saveAddress()} />
      </SettingRow>
      <SettingRow settingId="pane-cloud-account" label="Account"
        description={signedIn ? `Signed in as ${signedIn.login}. ${organizations.length ? `You belong to ${organizations.join(', ')}.` : 'You belong to no organization yet, so nothing can be saved. Ask whoever runs the service to add you.'}`
          : checking ? 'Signed in. Waiting for Pane Cloud to say who you are and where you belong.'
            : 'Sign in with GitHub to save Sessions to an organization you belong to.'}
        details={(code || problem) && <>
          {code && <SignInCode code={code} next="This changes by itself when you’re signed in." />}
          {problem && <p role="alert" className="text-sm text-status-error">Not signed in: {problem}</p>}
        </>}>
        {signedIn || checking ? <Button type="button" variant="secondary" size="sm" onClick={() => void stop()}>Sign out</Button>
          : waiting ? <Button type="button" variant="secondary" size="sm" onClick={() => void stop()}>Cancel</Button>
            : <Button type="button" size="sm" disabled={!address.trim()} onClick={() => void start()}>Sign in with GitHub</Button>}
      </SettingRow>
    </SettingsSection>
  );
}
