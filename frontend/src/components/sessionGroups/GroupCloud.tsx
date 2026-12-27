import { useEffect, useState } from 'react';
import { Cloud, CloudAlert, CloudOff } from 'lucide-react';
import type { PaneCloudState } from '../../../../shared/types/paneCloud';
import type { SessionGroup } from '../../../../shared/types/sessionGroups';
import { useConfigStore } from '../../stores/configStore';
import { useNavigationStore } from '../../stores/navigationStore';
import { askToStart, offerToDelete, setSaveRule, stoppedBy, useOrganizationName } from '../../stores/paneCloudStore';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { toggleCloud, useCloudHere } from '../paneCloud/cloudNavigation';
import { SignInCode } from '../paneCloud/SignInCode';
import { usePaneCloudSignIn } from '../paneCloud/usePaneCloudSignIn';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { Toggle } from '../ui/Toggle';
import { BesidePanel } from './BesidePanel';
import { useListedSessions } from './useGroupCounts';

type Listed = ReturnType<typeof useListedSessions>;
const NOTE = 'text-[13px] leading-snug text-text-tertiary';
const CARD = 'mt-5 rounded-lg border border-border-secondary bg-bg-primary p-4';
const LINK = 'text-interactive hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive';
const count = (many: number) => `${many} Session${many === 1 ? '' : 's'}`;

/** The row's words: whether a group is saved, where, and what keeps it from being. */
export function cloudSummary(to: string | null, name: string, cloud: Pick<PaneCloudState, 'signedIn' | 'signIn' | 'unreachable'>, sessions: Listed): string {
  if (!to) return 'Not saved';
  if (!cloud.signedIn && !(cloud.signIn && 'checking' in cloud.signIn)) return `Sign in to save to ${name}`;
  if (cloud.unreachable) return `Saved to ${name}, which can’t be reached now`;
  const state = (...states: string[]) => sessions.filter(({ session }) => session.cloud && states.includes(session.cloud.state)).length;
  const [saved, waiting, out] = [state('saved', 'sending'), state('waiting'), state('off')];
  return [`Saved to ${name}`, (saved > 0 || sessions.length === 0) && count(saved), waiting > 0 && `${waiting} waiting`, out > 0 && `${out} left out`].filter(Boolean).join(', ');
}

/** Where a group's Sessions are saved, beside its page: on or off, the organization, signing in, and each Session. */
export function GroupCloud({ group, cloud, sessions, onClose, onLeave }: { group: SessionGroup; cloud: PaneCloudState; sessions: Listed; onClose: () => void; /** Goes to the organization's page. */ onLeave: () => void }) {
  const nameOf = useOrganizationName();
  const here = useCloudHere();
  const signIn = usePaneCloudSignIn(async paneCloudService => { await useConfigStore.getState().updateConfig({ paneCloudService }); return true; });
  const [picked, setPicked] = useState<string | null>(null);
  /** The switch was turned on while signed out: it goes on once they are signed in. */
  const [turningOn, setTurningOn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { signedIn } = cloud;
  const to = group.save?.to ?? null;
  const organizations = signedIn?.organizations ?? [];
  const organization = to ?? picked ?? organizations[0];
  const name = organization ? nameOf(organization) : 'your organization';
  const signedOut = !signedIn && !signIn.checking;
  const ask = cloud.asks?.find(one => one.organization === to);

  const save = async (next: string | null) => {
    setError(null);
    const stopped = stoppedBy(sessions, next);
    try {
      if (await setSaveRule(group, next)) offerToDelete(stopped);
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'Nothing was changed.'));
    }
  };
  const turn = (on: boolean) => {
    if (on && signedOut) setTurningOn(true);
    else void save(on ? organization : null);
  };
  useEffect(() => {
    if (!turningOn || !signedIn) return;
    setTurningOn(false);
    // With several, they pick one first.
    if (!to && signedIn.organizations.length === 1) void save(signedIn.organizations[0]);
    // oxlint-disable-next-line react/exhaustive-deps -- only when the sign-in ends
  }, [turningOn, signedIn]);

  const cancelSignIn = () => { setTurningOn(false); if (signIn.waiting) void signIn.stop(); };
  const seeSaved = () => {
    const { activeView, cloudOrganization } = useNavigationStore.getState();
    if (to && !(activeView === 'cloud' && cloudOrganization === to)) toggleCloud(to);
    onLeave();
  };

  return (
    <BesidePanel title="Pane Cloud" testId="group-cloud" onClose={onClose}>
      <div className="mt-2.5 flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-medium text-text-primary">Save this group’s Sessions to {name}</p>
          <p className={`mt-0.5 ${NOTE}`}>{to ? `Everyone in ${name} can read them: the conversations, the workers’ too, and the files.` : 'Off. They stay on your computers.'}</p>
        </div>
        <span className="needs-full-access mt-0.5 shrink-0">
          <Toggle size="sm" aria-label={`Save this group’s Sessions to ${name}`} checked={to !== null} disabled={!to && !signedOut && !organization} onChange={turn} />
        </span>
      </div>
      {error && <p role="alert" className="mt-3 text-[13px] text-status-error">{error}</p>}
      {signedIn && organizations.length > 1 && (
        <Select value={organization} onValueChange={next => { if (to) void save(next); else setPicked(next); }}>
          <SelectTrigger aria-label="Organization" className="needs-full-access mt-3"><SelectValue /></SelectTrigger>
          <SelectContent>{[...new Set([...organizations, ...to ? [to] : []])].map(key => <SelectItem key={key} value={key}>{nameOf(key)}</SelectItem>)}</SelectContent>
        </Select>
      )}
      {signIn.checking && <p className={`mt-4 ${NOTE}`}>Signed in. Waiting for Pane Cloud to say who you are and where you belong.</p>}
      {signedIn && organizations.length === 0 && <p className={`mt-4 ${NOTE}`}>You belong to no organization yet, so nothing can be saved. Ask whoever runs the service to add you.</p>}
      {signedIn && cloud.unreachable && <p role="status" className={`mt-4 ${NOTE}`}>Pane can’t reach Pane Cloud right now. It keeps trying, and what waits is sent then.</p>}
      {signedOut && (signIn.code
        ? <>
          <SignInCode code={signIn.code} next="The next step opens by itself." className="mt-5 bg-bg-primary" />
          <div className="mt-2 flex justify-end"><Button type="button" variant="ghost" size="sm" onClick={cancelSignIn}>Cancel</Button></div>
        </>
        : (to || turningOn || signIn.waiting) && (
          <form className={`needs-full-access ${CARD}`} aria-label="Sign in to Pane Cloud" onSubmit={event => { event.preventDefault(); void signIn.start(); }}>
            <p className="text-[14px] font-medium text-text-primary">{to ? 'Sign in to go on saving' : 'Sign in first'}</p>
            <p className={`mt-0.5 ${NOTE}`}>{to ? 'Nothing is sent from this computer until you do.' : 'Once on this computer. Other groups stay as they are.'}</p>
            <Input aria-label="Service address" placeholder="https://" helperText="Where your organization keeps its Sessions. Ask whoever runs it." value={signIn.address} disabled={signIn.waiting} onChange={event => signIn.setAddress(event.target.value)} className="mt-3 text-sm" fullWidth />
            {signIn.problem && <p role="alert" className="mt-2 text-[13px] text-status-error">Not signed in: {signIn.problem}</p>}
            <div className="mt-3 flex justify-end gap-2">
              {(!to || signIn.waiting) && <Button type="button" variant="ghost" size="sm" onClick={cancelSignIn}>Cancel</Button>}
              <Button type="submit" size="sm" disabled={!signIn.address.trim() || signIn.waiting}>Sign in with GitHub</Button>
            </div>
          </form>
        ))}
      {!to && !turningOn && !signIn.waiting && (signedOut || organizations.length > 0) && (
        <p className={`mt-4 ${NOTE}`}>{signedOut ? 'You sign in here first. Then Pane lists the Sessions and who can read them, before anything is sent.' : 'Before anything is sent, Pane lists the Sessions and who can read them.'}</p>
      )}
      {ask && (
        <div className={CARD}>
          <p className="text-[14px] font-medium text-text-primary">Waiting for your yes</p>
          <p className={`mt-0.5 ${NOTE}`}>{count(ask.sessions.length)} on this computer would be saved to {name}. Nothing of {ask.sessions.length === 1 ? 'it' : 'them'} is sent until you say yes.</p>
          <div className="mt-3 flex justify-end"><Button type="button" variant="secondary" size="sm" onClick={() => void askToStart(ask)}>Review</Button></div>
        </div>
      )}
      {to && <>
        {sessions.length > 0 && <SessionList sessions={sessions} />}
        {signedIn && <p className={`mt-5 ${NOTE}`}>
          {cloud.agreed.includes(group.id) ? 'Sessions you start here are saved too. Your other computers ask before they save theirs. ' : <>
            This was turned on on another computer, so Pane asks about each Session you start here.{' '}
            <button type="button" className={`needs-full-access ${LINK}`} onClick={() => void save(to)}>Save new ones without asking</button>.{' '}
          </>}
          {here && organizations.includes(to) && <button type="button" className={LINK} onClick={seeSaved}>See what {name} sees</button>}
        </p>}
      </>}
    </BesidePanel>
  );
}

const STATES = {
  saved: { Icon: Cloud, word: 'Saved' },
  sending: { Icon: Cloud, word: 'Saving' },
  waiting: { Icon: CloudAlert, word: 'Waiting' },
  off: { Icon: CloudOff, word: 'Not saved' },
} as const;

function SessionList({ sessions }: { sessions: Listed }) {
  return (
    <section aria-label="Sessions" className="mt-5">
      <h3 className="text-[12.5px] font-medium text-text-tertiary">Sessions</h3>
      <ul className="mt-1 divide-y divide-border-secondary">
        {sessions.map(({ session: { id, name, cloud }, machineId }) => {
          const { Icon, word } = STATES[cloud?.state ?? 'off'];
          return (
            <li key={`${machineId ?? ''}/${id}`} className="flex items-start gap-2.5 py-2">
              <Icon className="mt-[3px] h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] text-text-primary">{name}</span>
                {cloud?.reason && <span className={`block ${NOTE}`}>{cloud.state === 'off' ? 'Left out: ' : ''}{cloud.reason}</span>}
                {cloud?.missing?.length ? <span className={`block ${NOTE}`}>Not included: {cloud.missing.join(', ')}</span> : null}
              </span>
              <span className={`shrink-0 ${NOTE}`}>{word}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
