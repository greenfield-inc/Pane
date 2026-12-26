import { useEffect, useState } from 'react';
import { ArrowUpRight, Copy } from 'lucide-react';
import { organizationLabel } from '../../../../../shared/types/paneCloud';
import { askToStart, cloudAnswer, usePaneCloudStore } from '../../../stores/paneCloudStore';
import { reportActionFailure } from '../../../stores/errorStore';
import { ipcErrorMessage } from '../../../utils/ipcErrorMessage';
import { copyTerminalText } from '../../../utils/terminalClipboard';
import { SaveRuleMenu } from '../../paneCloud/SaveRuleMenu';
import { Button } from '../../ui/Button';
import { Input } from '../../ui/Input';
import { SettingsSection } from '../../ui/SettingsSection';
import { SettingRow } from '../SettingRow';
import type { SettingsPersistence } from '../useSettingsPersistence';

/** Privacy › Pane Cloud: the service, who is signed in, and what happens to Sessions in no group. Only while the switch is on. */
export function PaneCloudSettings({ persistence }: { persistence: SettingsPersistence }) {
  const cloud = usePaneCloudStore(state => state.cloud);
  const saved = persistence.config?.paneCloudService ?? '';
  const [address, setAddress] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => setAddress(saved), [saved]);
  useEffect(() => { void usePaneCloudStore.getState().load(true); }, []);
  if (!cloud?.on) return null;

  const { signedIn, signIn, ask } = cloud;
  const run = async (action: () => Promise<void>) => {
    setError(null);
    try { await action(); } catch (cause) { setError(ipcErrorMessage(cause, 'Pane did not say why.')); }
  };
  const saveAddress = async () => address.trim() === saved || persistence.saveConfig('pane-cloud-service', { paneCloudService: address.trim() });
  const start = () => run(async () => {
    if (!await saveAddress()) return;
    setCopied(false);
    await cloudAnswer(window.electronAPI?.paneCloud?.signIn());
  });
  const stop = () => run(async () => { await cloudAnswer(window.electronAPI?.paneCloud?.signOut()); });
  const waiting = signIn && !('error' in signIn);
  const code = signIn && 'code' in signIn ? signIn : undefined;
  const problem = error ?? (signIn && 'error' in signIn ? signIn.error : null);
  const organizations = signedIn?.organizations.map(organizationLabel) ?? [];

  return (
    <SettingsSection title="Pane Cloud">
      <SettingRow settingId="pane-cloud-service" label="Service address" description={signedIn ? 'Sign out to change it.' : 'Where your organization’s Sessions are kept. Ask whoever runs it.'} saveState={persistence.saveStates['pane-cloud-service']}>
        <Input aria-label="Service address" placeholder="https://" value={address} disabled={Boolean(signedIn || waiting)} className="w-72 text-sm"
          onChange={event => setAddress(event.target.value)} onBlur={() => void saveAddress()} />
      </SettingRow>
      <SettingRow settingId="pane-cloud-account" label="Account"
        description={signedIn ? `Signed in as ${signedIn.login}. ${organizations.length ? `You belong to ${organizations.join(', ')}.` : 'You belong to no organization yet, so nothing can be saved. Ask whoever runs the service to add you.'}`
          : 'Sign in with GitHub to save Sessions to an organization you belong to.'}
        details={(code || problem) && <>
          {code && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border-primary p-4" data-testid="pane-cloud-code">
              <div className="min-w-0 flex-1">
                <p className="text-sm text-text-secondary">Enter this code on GitHub. This changes by itself when you’re signed in.</p>
                <p className="mt-2 select-text font-mono text-xl font-semibold tracking-widest text-text-primary">{code.code}</p>
              </div>
              <Button type="button" variant="secondary" size="sm" icon={<Copy className="h-4 w-4" />} className="w-24" onClick={() => { void copyTerminalText(code.code).then(() => setCopied(true)); }}>{copied ? 'Copied' : 'Copy'}</Button>
              <Button type="button" size="sm" icon={<ArrowUpRight className="h-4 w-4" />} onClick={() => void reportActionFailure('Could not open the page', window.electronAPI?.openExternal(code.url))}>Open GitHub</Button>
            </div>
          )}
          {problem && <p role="alert" className="text-sm text-status-error">Not signed in: {problem}</p>}
        </>}>
        {signedIn ? <Button type="button" variant="secondary" size="sm" onClick={() => void stop()}>Sign out</Button>
          : waiting ? <Button type="button" variant="secondary" size="sm" onClick={() => void stop()}>Cancel</Button>
            : <Button type="button" size="sm" disabled={!address.trim()} onClick={() => void start()}>Sign in with GitHub</Button>}
      </SettingRow>
      <SettingRow settingId="pane-cloud-default" label="Sessions in no group" description="A group has its own rule, on its page. New groups start with this one.">
        <SaveRuleMenu group={null} to={cloud.noGroup} className="text-sm text-text-secondary" />
      </SettingRow>
      {ask && (
        <SettingRow settingId="pane-cloud-ask" label="Waiting for your yes" description={`Your rules save ${ask.sessions.length === 1 ? 'a Session' : `${ask.sessions.length} Sessions`} on this computer to ${organizationLabel(ask.organization)}. Nothing of ${ask.sessions.length === 1 ? 'it' : 'them'} is sent until you say yes.`}>
          <Button type="button" variant="secondary" size="sm" onClick={() => void askToStart(ask)}>Review</Button>
        </SettingRow>
      )}
    </SettingsSection>
  );
}
