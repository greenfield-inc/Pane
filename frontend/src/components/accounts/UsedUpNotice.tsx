import { useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { accountsToAsk, accountsToGoOn, accountUsage, newestStop } from '../../../../shared/accountLimits';
import { plainProfileAgent } from '../../../../shared/agentProfiles';
import { ACCOUNT_VENDOR_INFO, ACCOUNT_VENDORS, accountTitle, isOriginalAccount, type AccountVendor, type AgentAccount, type StoppedSession } from '../../../../shared/types/agentAccounts';
import { accountLabel, accountsAnswer, defaultAccount, orShowFailure, useAccountsStore, useFreshStatuses } from '../../stores/accountsStore';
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
 * until when, and one button that goes on with the other agent or with another account of the person's.
 * Nothing moves without that click. It sits at the top, so it never covers what the person is typing. With no
 * account added and nothing to go on with, the chat's own words say all there is.
 */
export function UsedUpNotice({ suppressed }: { suppressed: boolean }) {
  const { accounts, answers, stopped, notNow } = useAccountsStore();
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const profiles = useConfigStore(state => isProfilesEnabled(state.config));
  const [moving, setMoving] = useState(false);
  const now = useNow();

  const sessionOf = (id: string) => sessions.find(session => session.id === id);
  const group = newestStop(stopped.filter(({ sessionId, account, at, person }) => {
    const session = sessionOf(sessionId);
    if (session && isArchivedOrchestrationSession(session)) return false;
    // After Not now, only the person's own next message to a Session brings it back.
    const quietSince = notNow[account];
    return quietSince === undefined || (person === true && at > quietSince);
  }), now);
  const shown = !suppressed && group.length > 0;
  const otherVendors = ACCOUNT_VENDORS.filter(id => id !== group[0]?.vendor);
  const accountOf = (sessionId: string, of: AccountVendor) => sessionOf(sessionId)?.accounts?.[of] ?? defaultAccount(accounts, of);
  // The other agent is a switch of profile, which needs Settings › Advanced › Profiles.
  const own = profiles ? otherVendors.flatMap(of => group.map(({ sessionId }) => accountOf(sessionId, of))) : [];
  const others = shown ? accountsToAsk(accounts, { used: { id: group[0].account, vendor: group[0].vendor }, own }) : [];
  useFreshStatuses(others.map(account => account.id));
  if (!shown) return null;

  const { vendor, account: usedId } = group[0];
  const { choices, checking } = accountsToGoOn(others, answers, stopped, { used: { id: usedId, vendor }, own }, now);
  const first = checking ? undefined : choices[0];
  if (!first && !accounts.some(account => !account.removed && !isOriginalAccount(account.id))) return null;
  // The latest of them: a Session can stop at the 5-hour limit and the next at the weekly one.
  const resets = group.map(session => session.resetsAt === undefined ? undefined : Date.parse(session.resetsAt));
  const until = resets.every(at => at !== undefined) ? untilText(Math.max(...resets), now) : undefined;
  const nameOf = (session: StoppedSession) => sessionOf(session.sessionId)?.name ?? session.name;
  const names = group.map(nameOf);
  /** Those that `choice` can take over: where the vendor's terms allow no other account at a limit, the Sessions that use it already. */
  const takes = (choice: AgentAccount) => ACCOUNT_VENDOR_INFO[choice.vendor].anotherAtLimit ? group : group.filter(({ sessionId }) => accountOf(sessionId, choice.vendor) === choice.id);

  const what = (choice: AgentAccount): string => {
    const taken = takes(choice);
    const profileStays = taken.some(({ sessionId }) => { const ref = sessionOf(sessionId)?.agentProfile?.ref; return ref !== undefined && !plainProfileAgent(ref); });
    // Their other chats that stopped too, such as their workers'.
    const tabs = taken.reduce((sum, session) => sum + (session.others ?? 0), 0);
    const moreTabs = (one: string, several: string) => tabs === 0 ? '' : tabs === 1 ? ` 1 more stopped tab ${one}.` : ` ${tabs} more stopped tabs ${several}.`;
    const left = group.filter(session => !taken.includes(session)).map(nameOf);
    const rest = left.length === 0 ? '' : ` ${left.join(', ')} ${left.length === 1 ? 'stays: it uses' : 'stay: they use'} another ${ACCOUNT_VENDOR_INFO[choice.vendor].label} account.`;
    if (choice.vendor !== vendor) return `Starts a new chat in ${ACCOUNT_VENDOR_INFO[choice.vendor].tool} that reads the old one first.${rest}${profileStays ? ' The profile stays behind.' : ''}${moreTabs('stays as it is', 'stay as they are')}`;
    const usage = accountUsage(answers[choice.id], now);
    return `${usage ? `${usageText(usage, now, true)}. ` : ''}The chat goes on there, or in a new one that reads it first.${moreTabs('goes along', 'go along')}`;
  };
  const otherTools = otherVendors.map(id => ACCOUNT_VENDOR_INFO[id].tool).join(' or ');
  const nothing = `Nothing else can go on now. ${profiles ? 'Send a message once this account works again.' : `To go on with ${otherTools}, turn on Profiles in Settings › Advanced.`}`;
  const goOn = (choice: AgentAccount) => {
    setMoving(true);
    // Going on with an account asks for it again: its own limit is news.
    useAccountsStore.setState(state => ({ notNow: { ...state.notNow, [choice.id]: undefined } }));
    const picked = takes(choice).map(({ sessionId, at }) => ({ sessionId, at }));
    void orShowFailure('Could not go on', (async () => {
      const results = await accountsAnswer(window.electronAPI?.accounts?.continueOn(picked, choice.id));
      const failed = results.flatMap(({ sessionId, error }) => error ? [`${sessionOf(sessionId)?.name ?? 'A Session'}: ${error}`] : []);
      if (failed.length > 0) throw new Error(failed.join('\n'));
    })().finally(() => { setMoving(false); void useAccountsStore.getState().loadStopped(); }));
  };
  // The newest stop's own time, not this window's: another computer's clock may have stamped it.
  const newest = group.reduce((latest, { at }) => at > latest ? at : latest, '');
  const dismiss = () => useAccountsStore.setState(state => ({ notNow: { ...state.notNow, [usedId]: newest } }));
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
        {checking ? 'Checking what can go on…' : first ? what(first) : nothing}
      </p>
      <div className="mt-2 flex items-center justify-end gap-1">
        {first || checking
          ? <Button type="button" size="sm" className="min-w-0" disabled={!first} loading={moving} loadingText="Going on…" onClick={() => { if (first) goOn(first); }}>
              <span className="min-w-0 truncate">{first ? `Go on with ${accountTitle(first.vendor, first.name)}` : 'Go on'}</span>
            </Button>
          : <Button type="button" size="sm" variant="secondary" onClick={openAccounts}>Open Accounts</Button>}
        {first && choices.length > 1 && (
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
