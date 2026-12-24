import { useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { accountsToGoOn, accountUsage, newestStop } from '../../../../shared/accountLimits';
import { plainProfileAgent } from '../../../../shared/agentProfiles';
import { ACCOUNT_VENDOR_INFO, accountTitle, type AgentAccount } from '../../../../shared/types/agentAccounts';
import { accountLabel, accountsAnswer, orShowFailure, useAccountsStore, useFreshStatuses } from '../../stores/accountsStore';
import { isProfilesEnabled, useConfigStore } from '../../stores/configStore';
import { isArchivedOrchestrationSession, useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { requestOpenSettings } from '../../utils/openSettings';
import { useNow } from '../notify/useNow';
import { AccountMark } from '../ui/AccountMark';
import { Button, IconButton } from '../ui/Button';
import { Dropdown } from '../ui/Dropdown';
import { untilText, usageText } from './AccountUsage';

/**
 * One notice for every Session that stopped because an account is used up (docs/ACCOUNTS.md): which account,
 * until when, and one button that goes on with another account of the person's or with the other agent.
 * Nothing moves without that click. It sits at the top, so it never covers what the person is typing.
 */
export function UsedUpNotice({ suppressed }: { suppressed: boolean }) {
  const { accounts, statuses, stopped, notNow } = useAccountsStore();
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const selectedId = useOrchestrationSessionStore(state => state.selectedSessionId);
  const profiles = useConfigStore(state => isProfilesEnabled(state.config));
  const [moving, setMoving] = useState(false);
  const now = useNow();

  const sessionOf = (id: string) => sessions.find(session => session.id === id);
  const group = newestStop(stopped.filter(({ sessionId, account, at }) => {
    const session = sessionOf(sessionId);
    if (session && isArchivedOrchestrationSession(session)) return false;
    // After Not now, only a Session the person asked again themselves brings it back.
    const quietSince = notNow[account];
    return quietSince === undefined || (sessionId === selectedId && at > quietSince);
  }), now);
  const shown = !suppressed && group.length > 0;
  // The other agent is a switch of profile, which needs Settings › Advanced › Profiles.
  const others = shown ? accounts.filter(account => !account.removed && account.id !== group[0].account && (account.vendor === group[0].vendor || (profiles && account.isDefault))) : [];
  useFreshStatuses(others.map(account => account.id));
  if (!shown) return null;

  const { vendor, account: usedId } = group[0];
  const checking = others.some(account => !statuses[account.id]);
  const choices = checking ? [] : accountsToGoOn(others, statuses, { id: usedId, vendor }, now);
  const first = choices[0];
  // The latest of them: a Session can stop at the 5-hour limit and the next at the weekly one.
  const resets = group.map(session => session.resetsAt === undefined ? undefined : Date.parse(session.resetsAt));
  const until = resets.every(at => at !== undefined) ? untilText(Math.max(...resets), now) : undefined;
  const names = group.map(session => sessionOf(session.sessionId)?.name ?? session.name);
  const profileStays = group.some(({ sessionId }) => { const ref = sessionOf(sessionId)?.agentProfile?.ref; return ref !== undefined && !plainProfileAgent(ref); });

  const what = (choice: AgentAccount): string => {
    if (choice.vendor !== vendor) return `Starts a new chat in ${ACCOUNT_VENDOR_INFO[choice.vendor].tool}, which reads this one first.${profileStays ? ' The profile stays behind.' : ''}`;
    const usage = accountUsage(statuses[choice.id], now);
    return `${usage ? `${usageText(usage, now, true)}. ` : ''}The conversation goes on there.`;
  };
  const goOn = (choice: AgentAccount) => {
    setMoving(true);
    const picked = group.map(({ sessionId, at }) => ({ sessionId, at }));
    void orShowFailure('Could not go on', (async () => {
      const results = await accountsAnswer(window.electronAPI?.accounts?.continueOn(picked, choice.vendor === vendor ? { account: choice.id } : { agent: choice.vendor }));
      const failed = results.flatMap(({ sessionId, error }) => error ? [`${sessionOf(sessionId)?.name ?? 'A Session'}: ${error}`] : []);
      if (failed.length > 0) throw new Error(failed.join('\n'));
    })().finally(() => { setMoving(false); void useAccountsStore.getState().loadStopped(); }));
  };
  const dismiss = () => useAccountsStore.setState(state => ({ notNow: { ...state.notNow, [usedId]: new Date().toISOString() } }));
  const openAccounts = () => requestOpenSettings({ category: 'accounts' });

  return (
    <section
      aria-labelledby="used-up-title"
      aria-live="polite"
      data-testid="used-up-notice"
      className="fixed right-4 top-14 z-fixed w-[380px] max-w-[calc(100vw-2rem)] pane-glass p-3 text-text-primary"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 id="used-up-title" className="flex min-w-0 items-center gap-2 pt-1 text-sm font-semibold">
          <AccountMark vendor={vendor} size="h-4 w-4" />
          <span className="min-w-0 break-words">{accountLabel(accounts, vendor, usedId)} is used up{until && ` until ${until}`}</span>
        </h2>
        <IconButton aria-label="Not now" title="Not now" size="sm" variant="ghost" icon={<X className="h-4 w-4" />} onClick={dismiss} />
      </div>
      <p className="mt-1 text-[13px] text-text-secondary">
        {names.length === 1 ? <><b className="font-medium text-text-primary">{names[0]}</b> stopped before it was finished.</>
          : <>{names.length} Sessions stopped before they were finished: <b className="font-medium text-text-primary">{names.join(', ')}</b>.</>}
      </p>
      <p className="mt-2 min-h-8 text-xs text-text-secondary" data-testid="used-up-what">
        {checking ? 'Checking your other accounts…' : first ? what(first) : `None of your other accounts can go on now.${until ? '' : ' Send a message once this one works again.'}`}
      </p>
      <div className="mt-2 flex items-center justify-end gap-1">
        {first || checking
          ? <Button type="button" size="sm" className="min-w-0" disabled={!first} loading={moving} loadingText="Going on…" onClick={() => { if (first) goOn(first); }}>
              <span className="min-w-0 truncate">{first ? `Go on with ${accountTitle(first.vendor, first.name)}` : 'Go on'}</span>
            </Button>
          : <Button type="button" size="sm" variant="secondary" onClick={openAccounts}>Open Accounts</Button>}
        {choices.length > 1 && (
          <Dropdown
            position="bottom-right"
            width="lg"
            menuLabel="Go on with"
            header="Go on with"
            trigger={<IconButton aria-label="Other choices" size="sm" variant="secondary" disabled={moving} icon={<ChevronDown className="h-4 w-4" />} />}
            items={[
              ...choices.map(choice => ({ id: choice.id, label: accountTitle(choice.vendor, choice.name), description: what(choice), leading: <AccountMark vendor={choice.vendor} size="h-4 w-4" />, onClick: () => goOn(choice) })),
              { id: 'accounts', label: 'Manage accounts…', separatorBefore: true, onClick: openAccounts },
            ]}
          />
        )}
      </div>
    </section>
  );
}
