import { useMemo, useState, type ReactNode } from 'react';
import { CheckCircle2, TriangleAlert } from 'lucide-react';
import { ACCOUNT_VENDOR_INFO, accountVendor, isOriginalAccount, type AccountId, type AccountSignIn } from '../../../../shared/types/agentAccounts';
import { orShowFailure } from '../../stores/accountsStore';
import { accountsOn, loadStatuses, signInOn, type AccountsComputer, type SignInHost } from '../../stores/computerAccountsStore';
import { cn } from '../../utils/cn';
import { InstallGuide, isRunning, SignInMark, SignInNotice, SignInProgress, signInState, useSignIn } from '../AccountSignInDialog';
import { MachineMark } from '../machines/MachineMark';
import { Button } from '../ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';
import { ThisComputerNote } from './ThisComputerNote';

/** One account to sign in to, on `first` and then, with `all`, on each computer of `on` that is left. */
export interface ComputersSignIn {
  id: AccountId;
  name: string;
  on: string[];
  first: string;
  all: boolean;
}

/** Signs in to one account on several of the person's computers, one after another. Each computer's own tool does it. */
export function SignInOnComputersDialog({ signIn: { id, name, on, first, all }, computers, onClose }: { signIn: ComputersSignIn; computers: readonly AccountsComputer[]; onClose: () => void }) {
  const vendor = accountVendor(id);
  const { tool, company } = ACCOUNT_VENDOR_INFO[vendor];
  const listed = on.flatMap(machineId => computers.find(computer => computer.id === machineId) ?? []);
  const [ended, setEnded] = useState<Record<string, 'in' | 'skipped'>>(() =>
    Object.fromEntries(listed.filter(computer => computer.id !== first && computer.statuses[id]?.state === 'signed-in').map(computer => [computer.id, 'in'])));
  const [current, setCurrent] = useState<string | null>(first);
  const [attempt, setAttempt] = useState(0);
  const [last, setLast] = useState<AccountSignIn['status']>();
  const waiting = listed.filter(computer => computer.id !== current && !ended[computer.id] && computer.access === 'full');
  const signedIn = listed.filter(computer => ended[computer.id] === 'in').length;

  const go = (machineId: string | null) => { setCurrent(machineId); setAttempt(number => number + 1); };
  const finish = (how: 'in' | 'skipped', status?: AccountSignIn['status']) => {
    if (!current) return;
    if (status) setLast(status);
    setEnded(before => ({ ...before, [current]: how }));
    go(all ? waiting[0]?.id ?? null : null);
  };

  return (
    <Modal isOpen onClose={onClose} size="md" closeOnOverlayClick={false}>
      <ModalHeader title={`Sign in to ${tool}: ${name}`} className="pr-14" icon={<SignInMark vendor={vendor} />} />
      <ModalBody>
        <div className="space-y-4" data-testid="computers-sign-in-dialog">
          {!current && (
            <SignInNotice tone={signedIn === listed.length ? 'success' : 'info'} icon={<CheckCircle2 className="h-4 w-4" />}
              title={signedIn < listed.length ? `Signed in on ${signedIn} of ${listed.length} computers` : listed.length === 1 ? `Signed in on ${listed[0].name}` : `Signed in on ${listed.length === 2 ? 'both' : `all ${listed.length}`} computers`}
              text={<>
                {last?.login && <strong className="font-semibold text-text-primary">{last.login.email}</strong>}{last?.login && last.plan && ' · '}{last?.plan && `${last.plan} plan`}
                {signedIn < listed.length && `${last?.login || last?.plan ? '. ' : ''}Sign in on the rest now, or later from this page.`}
              </>} />
          )}
          <ul className="divide-y divide-border-primary overflow-hidden rounded-lg border border-border-primary">
            {listed.map(computer => {
              const now = computer.id === current;
              const how = ended[computer.id];
              return (
                <li key={computer.id} data-testid="sign-in-step" data-computer={computer.id}>
                  <div className="flex min-h-10 items-center gap-2 px-3 py-1 text-[13px]">
                    <MachineMark letters={computer.letters} slot={computer.slot} size="sm" />
                    <span className={cn('min-w-0 truncate', now || how === 'in' ? 'text-text-primary' : 'text-text-secondary', now && 'font-medium')}>{computer.name}</span><ThisComputerNote computer={computer} />
                    <span className="ml-auto flex-none text-xs text-text-tertiary">{
                      how === 'in' ? <span className="inline-flex items-center gap-1 text-status-success"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />Signed in</span>
                        : now ? <span className="font-medium text-text-primary">Now</span>
                          : computer.access !== 'full' ? 'Offline'
                            : !current ? <Button type="button" variant="secondary" size="sm" aria-label={`Sign in on ${computer.name}`} onClick={() => go(computer.id)}>Sign in</Button>
                              : how === 'skipped' ? 'Skipped' : !all ? 'Not signed in' : computer === waiting[0] ? 'Next' : 'Later'
                    }</span>
                  </div>
                  {now && <Step key={attempt} id={id} name={name} computer={computer} others={listed} onAgain={() => setAttempt(number => number + 1)} onSignedIn={status => finish('in', status)} />}
                </li>
              );
            })}
          </ul>
          {current && <p className="text-xs leading-relaxed text-text-tertiary">{tool} signs in on {company}'s own page and keeps the login on that computer. Pane never keeps it.</p>}
        </div>
      </ModalBody>
      <ModalFooter>
        {current && all && waiting.length > 0 && <Button type="button" variant="ghost" size="sm" className="-ml-3 mr-auto" onClick={() => finish('skipped')}>Skip {listed.find(computer => computer.id === current)?.name}</Button>}
        {current ? <Button type="button" variant="secondary" onClick={onClose}>{all && listed.length > 1 ? 'Finish later' : 'Cancel'}</Button> : <Button type="button" onClick={onClose}>Done</Button>}
      </ModalFooter>
    </Modal>
  );
}

/** The sign-in on one computer. It moves on by itself once the tool says the account is signed in, unless that is another login than elsewhere. */
function Step({ id, name, computer, others, onAgain, onSignedIn }: {
  id: AccountId; name: string; computer: AccountsComputer; others: readonly AccountsComputer[]; onAgain: () => void; onSignedIn: (status: AccountSignIn['status']) => void;
}) {
  const vendor = accountVendor(id);
  const { tool, site } = ACCOUNT_VENDOR_INFO[vendor];
  const machineId = computer.id;
  const host = useMemo((): SignInHost => {
    const there = signInOn(machineId);
    // Its name may not have reached that computer yet. The first login's name never does: each computer has its own.
    return isOriginalAccount(id) ? there : { ...there, start: async (account, elsewhere) => { await accountsOn(machineId).add(vendor, name, account); return there.start(account, elsewhere); } };
  }, [machineId, id, vendor, name]);
  const [workedBefore] = useState(computer.statuses[id]?.state === 'signed-in');
  /** The computer that has this account on a different login. */
  const [differs, setDiffers] = useState<{ name: string; email: string } | null>(null);
  const { view, failure } = useSignIn(host, id, !computer.here, {
    ended: answer => {
      void loadStatuses(machineId);
      if (answer.state !== 'done') return;
      const email = answer.status?.login?.email.toLowerCase();
      const other = email && !isOriginalAccount(id) ? others.find(item => item.id !== machineId && item.statuses[id]?.login && item.statuses[id].login.email.toLowerCase() !== email) : undefined;
      const theirs = other?.statuses[id]?.login?.email;
      if (other && theirs) setDiffers({ name: other.name, email: theirs });
      else onSignedIn(answer.status);
    },
    cancelled: () => loadStatuses(machineId),
  });
  const state = signInState(view, failure);
  const strong = (text: ReactNode) => <strong className="font-semibold text-text-primary">{text}</strong>;
  const keep = () => {
    if (state === 'same-login') void orShowFailure('Could not use this login', host.stop(view?.run ?? '', true));
    onSignedIn(view?.status);
  };
  return (
    <div className="space-y-4 px-3 pb-3.5 pt-0.5" data-testid="account-sign-in" data-state={differs ? 'other-login' : state}>
      {differs
        ? <SignInNotice tone="warning" icon={<TriangleAlert className="h-4 w-4" />} title={`That's a different login from ${differs.name}`}
          text={<>{tool} signed in as {strong(view?.status?.login?.email)}. On {differs.name} this account is {strong(differs.email)}. Sign out on {site}, or use a private window, then try again.</>} />
        : <SignInProgress host={host} id={id} accounts={computer.accounts} computer={computer.name} elsewhere={!computer.here} workedBefore={workedBefore} view={view} failure={failure} />}
      {!isRunning(state) && (state !== 'done' || differs) && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={onAgain}>{state === 'not-installed' ? 'Check again' : 'Try again'}</Button>
          {(differs || state === 'same-login') && <Button type="button" variant="secondary" size="sm" onClick={keep}>Keep it anyway</Button>}
          {state === 'not-installed' && <InstallGuide vendor={vendor} />}
        </div>
      )}
    </div>
  );
}
