import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowUpRight, CheckCircle2, CircleAlert, Clock, Copy, Loader2, Monitor, SquareTerminal } from 'lucide-react';
import { agentConfig } from '../../../shared/agents';
import { ACCOUNT_VENDOR_INFO, accountVendor, SIGN_IN_TERMINAL, type AccountId, type AccountSignIn, type AccountVendor, type AgentAccount } from '../../../shared/types/agentAccounts';
import { useTheme } from '../contexts/ThemeContext';
import { useCommittedRef } from '../hooks/useCommittedRef';
import { accountLabel, accountsAnswer, openAccountSignIn, orShowFailure, useAccountsStore, useLinkedComputer, useThisComputer } from '../stores/accountsStore';
import type { SignInHost } from '../stores/computerAccountsStore';
import { useConfigStore } from '../stores/configStore';
import { reportActionFailure } from '../stores/errorStore';
import { cn } from '../utils/cn';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import { createPaneTerminal } from '../utils/paneTerminal';
import { desktopTerminalHost, useDesktopTerminalKeyboard } from '../utils/paneTerminalDesktop';
import { afterLeavingSettings } from '../utils/settingsExit';
import { copyTerminalText } from '../utils/terminalClipboard';
import { appPasteRequest, pasteFromApp } from '../utils/terminalPaste';
import { buildTerminalFontFamily, DEFAULT_TERMINAL_FONT_FAMILY, getTerminalTheme } from '../utils/terminalTheme';
import { AccountMark } from './ui/AccountMark';
import { Button } from './ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from './ui/Modal';
import '@xterm/xterm/css/xterm.css';

const ASK_EVERY_MS = 350;

/**
 * Signs in to an account where the person is, with no tab (docs/ACCOUNTS.md). The vendor's own tool does
 * it; this shows how far it is. There is no field for a code here: one is typed into the tool's own prompt.
 */
export function AccountSignInDialog() {
  const id = useAccountsStore(state => state.signingIn);
  const [attempt, setAttempt] = useState(0);
  return id && <SignIn key={`${id}:${attempt}`} id={id} onAgain={() => setAttempt(number => number + 1)} />;
}

/** The computer this window shows. */
const SHOWN_COMPUTER: SignInHost = {
  start: (id, elsewhere) => accountsAnswer(window.electronAPI?.accounts?.startSignIn(id, elsewhere)),
  read: async (run, from) => await window.electronAPI?.accounts?.readSignIn(run, from) ?? { success: false },
  type: async (run, data) => await window.electronAPI?.accounts?.typeInSignIn(run, data) ?? {},
  stop: (run, keep) => accountsAnswer(window.electronAPI?.accounts?.stopSignIn(run, keep)),
};

/**
 * Runs the sign-in on `host` while the dialog is open, asking how it is going. `output` is everything the
 * tool printed. `ended` runs once the tool has, and `cancelled` once a sign-in that was still going is stopped.
 */
export function useSignIn(host: SignInHost, id: AccountId, elsewhere: boolean, on: { ended?: (view: AccountSignIn) => void; cancelled?: () => Promise<void> }) {
  const heard = useCommittedRef(on);
  const [view, setView] = useState<AccountSignIn | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    let closed = false;
    let running = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (answer: AccountSignIn) => {
      if (closed) return;
      setView(current => ({ ...answer, output: (current?.run === answer.run ? current.output : '') + answer.output }));
      running = ['starting', 'waiting', 'checking'].includes(answer.state);
      if (running) timer = setTimeout(() => void ask(answer), ASK_EVERY_MS);
      else heard.current.ended?.(answer);
    };
    const ask = async (last: AccountSignIn) => {
      try {
        const response = await host.read(last.run, last.next);
        if (response.data) show(response.data);
        else if (!closed) setFailure(response.error ?? 'Pane did not say why.');
      } catch {
        // The link to that computer dropped for a moment. It ends the sign-in itself if nobody asks for a while.
        if (!closed) timer = setTimeout(() => void ask(last), ASK_EVERY_MS * 4);
      }
    };
    // After this tick: React's development double mount would open the person's browser twice.
    const started = Promise.resolve().then(() => closed ? undefined : host.start(id, elsewhere));
    started.then(answer => { if (answer) show(answer); }, error => { if (!closed) setFailure(ipcErrorMessage(error, 'Pane did not say why.')); });
    return () => {
      closed = true;
      clearTimeout(timer);
      void started.then(async answer => {
        if (!answer) return;
        await host.stop(answer.run);
        if (running) await heard.current.cancelled?.();
      }).catch(() => undefined);
    };
  }, [host, id, elsewhere, heard]);
  return { view, failure };
}

function SignIn({ id, onAgain }: { id: AccountId; onAgain: () => void }) {
  const { accounts, statuses } = useAccountsStore();
  const linked = useLinkedComputer();
  const here = useThisComputer();
  const vendor = accountVendor(id);
  const { tool, company } = ACCOUNT_VENDOR_INFO[vendor];
  const { view, failure } = useSignIn(SHOWN_COMPUTER, id, linked !== null, {
    // The page underneath shows what the tool says now.
    ended: () => void useAccountsStore.getState().loadStatuses(),
    // It may have finished just before it was cancelled.
    cancelled: () => useAccountsStore.getState().loadStatuses(account => account.vendor === vendor),
  });
  const [workedBefore] = useState(statuses[id]?.state === 'signed-in');
  const state = signInState(view, failure);
  const running = isRunning(state);
  const account = accounts.find(item => item.id === id);

  const close = () => useAccountsStore.setState({ signingIn: null, cancelled: running ? id : null });
  /** Says the accounts changed, so a Session stopped for this account starts on the login. Closing in any other way doesn't. */
  const keep = () => {
    void orShowFailure('Could not use this login', SHOWN_COMPUTER.stop(view?.run ?? '', true));
    close();
  };
  const inTab = () => {
    close();
    afterLeavingSettings(() => void orShowFailure('Could not open the sign-in', openAccountSignIn(id)));
  };
  const title = state === 'not-installed' ? `${tool} isn't on ${linked ?? here}`
    : `${view?.earlier ? `Sign in again: ${accountLabel(accounts, vendor, id)}` : `Sign in to ${tool}: ${account?.name ?? id.split('/')[1]}`}${linked ? ` on ${linked}` : ''}`;

  return (
    <Modal isOpen onClose={close} size="md" closeOnOverlayClick={false}>
      <ModalHeader title={title} className="pr-14" icon={<SignInMark vendor={vendor} />} />
      <ModalBody>
        <div className="space-y-4" data-testid="account-sign-in-dialog" data-state={state}>
          <SignInProgress host={SHOWN_COMPUTER} id={id} accounts={accounts} computer={linked ?? here} elsewhere={linked !== null} workedBefore={workedBefore} view={view} failure={failure} />
          <p className="text-xs leading-relaxed text-text-tertiary">{tool} signs in by itself, on {company}'s own page in your browser, and keeps the login in its own folder on {linked ?? here}. Pane never keeps it.</p>
        </div>
      </ModalBody>
      <ModalFooter>
        {(running || state === 'too-long' || state === 'failed') && <Button type="button" variant="ghost" size="sm" className="-ml-3 mr-auto" onClick={inTab}>Do it in a terminal tab</Button>}
        {state === 'not-installed' && <InstallGuide vendor={vendor} className="-ml-3 mr-auto" />}
        {running && <Button type="button" variant="secondary" onClick={close}>Cancel</Button>}
        {state === 'done' && !account?.isDefault && <Button type="button" variant="secondary" onClick={() => { close(); void orShowFailure('Could not change the default account', accountsAnswer(window.electronAPI?.accounts?.setDefault(id))); }}>Make it {linked ? `${linked}'s` : `${here}'s`} default</Button>}
        {state === 'done' && <Button type="button" onClick={close}>Done</Button>}
        {!running && state !== 'done' && <>
          <Button type="button" variant="secondary" onClick={state === 'same-login' ? keep : close}>{state === 'same-login' ? 'Keep it anyway' : 'Close'}</Button>
          <Button type="button" onClick={onAgain}>{state === 'not-installed' ? 'Check again' : 'Try again'}</Button>
        </>}
      </ModalFooter>
    </Modal>
  );
}

export const signInState = (view: AccountSignIn | null, failure: string | null): AccountSignIn['state'] => failure ? 'failed' : view?.state ?? 'starting';
export const isRunning = (state: AccountSignIn['state']) => state === 'starting' || state === 'waiting' || state === 'checking';
const open = (url: string) => void reportActionFailure('Could not open the page', window.electronAPI?.openExternal(url));

export function SignInMark({ vendor }: { vendor: AccountVendor }) {
  return <span className="flex h-7 w-7 flex-none items-center justify-center rounded-lg border border-border-primary bg-surface-secondary text-text-primary"><AccountMark vendor={vendor} size="h-4 w-4" /></span>;
}

export function InstallGuide({ vendor, className }: { vendor: AccountVendor; className?: string }) {
  return <Button type="button" variant="ghost" size="sm" className={className} onClick={() => open(agentConfig(vendor)?.install.url ?? '')}>Open {ACCOUNT_VENDOR_INFO[vendor].company}'s install guide</Button>;
}

/** How far a sign-in on `computer` is, its link, and the tool's own prompt. `elsewhere`: the person's browser is on another computer than the tool. */
export function SignInProgress({ host, id, accounts, computer, elsewhere, workedBefore, view, failure }: {
  host: SignInHost; id: AccountId; accounts: readonly AgentAccount[]; computer: string; elsewhere: boolean; workedBefore: boolean; view: AccountSignIn | null; failure: string | null;
}) {
  const vendor = accountVendor(id);
  const { label: service, tool, company, site, codeGoesInTool } = ACCOUNT_VENDOR_INFO[vendor];
  const label = accountLabel(accounts, vendor, id);
  const [opened, setOpened] = useState(false);
  const [copied, setCopied] = useState(false);
  const state = signInState(view, failure);
  const running = isRunning(state);
  const terminalShown = (running && (opened || elsewhere)) || (state === 'failed' && !!view?.output);
  const email = view?.status?.login?.email;
  // The page Claude Code opens comes back by itself; the one it prints ends in a code for its prompt.
  const unfoldForCode = () => { if (codeGoesInTool) setOpened(true); };
  const copyLink = async () => {
    await copyTerminalText(view?.link ?? '');
    setCopied(true);
  };

  const strong = (text: string) => <strong className="font-semibold text-text-primary">{text}</strong>;
  const notice = ((): Notice => {
    const spinner = <Loader2 className="h-4 w-4 animate-spin" />;
    switch (state) {
      case 'starting': return { tone: 'info', icon: spinner, title: `Starting ${tool}'s sign-in…`, text: elsewhere ? 'Its link shows here in a moment.' : 'Your browser opens in a moment.' };
      case 'checking': return { tone: 'info', icon: spinner, title: `Checking with ${tool}…`, text: 'This takes a few seconds.' };
      case 'waiting':
        if (elsewhere) return { tone: 'info', icon: <Monitor className="h-4 w-4" />, title: `${tool} runs on ${computer}, your browser is here`, text: codeGoesInTool
          ? `Sign in, then paste the code ${site} shows into ${tool} below.`
          : `Open the page, sign in to ${service}, and type the code ${tool} shows below.` };
        if (view?.earlier && !workedBefore) return { tone: 'warning', icon: spinner, title: `${tool}'s login for ${label} has ended`, text: <>Sign in {view.earlier.email && <>with {strong(view.earlier.email)} </>}again in your browser. Same folder: its settings and conversations stay.</> };
        return { tone: 'info', icon: spinner, title: 'Waiting for your browser…', text: `Finish on ${site}. This changes by itself when ${tool} says you're signed in.` };
      case 'done': return { tone: 'success', icon: <CheckCircle2 className="h-4 w-4" />, title: `Signed in: ${label}`, text: <>{email && strong(email)}{email && view?.status?.plan && ' · '}{view?.status?.plan && `${view.status.plan} plan`}{(email || view?.status?.plan) && '. '}Agents on {computer} can use it now.</> };
      case 'same-login': {
        const same = view?.sameAs ? accountLabel(accounts, vendor, view.sameAs) : 'another account';
        return { tone: 'warning', icon: <AlertTriangle className="h-4 w-4" />, title: `That's the login ${same} already uses`, text: <>{tool} signed in as {strong(email ?? 'the same person')}, the same as {same}. Your browser remembered it. Sign out on {site}, or use a private window, then try again.</> };
      }
      case 'too-long': return { tone: 'warning', icon: <Clock className="h-4 w-4" />, title: 'No answer from your browser for 10 minutes', text: `Pane stopped ${tool}'s sign-in. Nothing changed for ${label}.` };
      case 'not-installed': return { tone: 'error', icon: <CircleAlert className="h-4 w-4" />, title: `Pane signs in through ${tool} itself, and can't find it`, text: `Install ${tool} from ${company}, then check again. Pane looked in the same PATH your terminal tabs use.` };
      case 'unchecked': return { tone: 'warning', icon: <AlertTriangle className="h-4 w-4" />, title: `Pane couldn't check ${label}`, text: `${tool} finished, but Pane couldn't ask it who is signed in${view?.detail ? `: ${view.detail}` : '.'}` };
      case 'failed': return { tone: 'error', icon: <CircleAlert className="h-4 w-4" />, title: `${tool} didn't sign in`, text: failure ?? view?.detail ?? `It stopped before it was done. What it said is below.` };
    }
  })();

  return (
    <>
      <SignInNotice {...notice} />
      {state === 'waiting' && view?.link && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={() => { open(view.link!); unfoldForCode(); }}><ArrowUpRight className="mr-1.5 h-3.5 w-3.5" />{elsewhere ? 'Open sign-in in this browser' : 'Open browser again'}</Button>
          <Button type="button" variant="secondary" size="sm" onClick={() => { void orShowFailure('Could not copy the link', copyLink()); unfoldForCode(); }}><Copy className="mr-1.5 h-3.5 w-3.5" />{copied ? 'Copied' : 'Copy sign-in link'}</Button>
          {!terminalShown && <Button type="button" variant="ghost" size="sm" className="-ml-3" onClick={() => setOpened(true)}><SquareTerminal className="mr-1.5 h-3.5 w-3.5" />{codeGoesInTool ? 'Paste a code instead' : `Show what ${tool} says`}</Button>}
        </div>
      )}
      {state === 'same-login' && <Button type="button" variant="secondary" size="sm" onClick={() => open(`https://${site}`)}><ArrowUpRight className="mr-1.5 h-3.5 w-3.5" />Open {site} to sign out</Button>}
      {terminalShown && view && (
        <div className="overflow-hidden rounded-lg border border-border-primary">
          <p className="flex items-center gap-2 border-b border-border-primary bg-surface-secondary px-3 py-1.5 text-xs text-text-tertiary"><SquareTerminal className="h-3.5 w-3.5" aria-hidden="true" /><span><strong className="font-semibold text-text-secondary">{tool}</strong> · its own sign-in, {running ? 'running' : 'which ran'} on {computer}</span></p>
          <SignInTerminal host={host} run={view.run} output={view.output} live={running} label={`${tool}'s own sign-in`} />
        </div>
      )}
      {terminalShown && running && codeGoesInTool && !elsewhere && <p className="text-xs leading-relaxed text-text-tertiary">If {site} shows a code, paste it into {tool} above. Pane has no box of its own for it.</p>}
    </>
  );
}

const TONES = {
  info: { box: 'border-interactive/30 bg-interactive/10', icon: 'text-interactive' },
  success: { box: 'border-status-success/30 bg-status-success/10', icon: 'text-status-success' },
  warning: { box: 'border-status-warning/30 bg-status-warning/10', icon: 'text-status-warning' },
  error: { box: 'border-status-error/30 bg-status-error/10', icon: 'text-status-error' },
} as const;

interface Notice {
  tone: keyof typeof TONES;
  icon: ReactNode;
  title: string;
  text: ReactNode;
}

export function SignInNotice({ tone, icon, title, text }: Notice) {
  return (
    <div role="status" className={cn('flex gap-3 rounded-lg border px-4 py-3 text-sm', TONES[tone].box)}>
      <span className={cn('mt-0.5 flex-none', TONES[tone].icon)} aria-hidden="true">{icon}</span>
      <div className="min-w-0 break-words"><p className="font-medium text-text-primary">{title}</p><p className="mt-0.5 leading-relaxed text-text-secondary">{text}</p></div>
    </div>
  );
}

/** The tool's own prompt. Keys and pastes go straight to it; nothing here reads them. */
function SignInTerminal({ host, run, output, live, label }: { host: SignInHost; run: string; output: string; live: boolean; label: string }) {
  const container = useRef<HTMLDivElement>(null);
  const terminal = useRef<{ write: (output: string) => void } | null>(null);
  const keyboard = useCommittedRef(useDesktopTerminalKeyboard());
  const fontFamily = useConfigStore(state => state.config?.terminalFontFamily) || DEFAULT_TERMINAL_FONT_FAMILY;
  const { theme } = useTheme();
  const typing = useCommittedRef(live);
  useEffect(() => {
    if (!container.current) return;
    const type = (data: string) => { if (typing.current) void host.type(run, data).catch(() => undefined); };
    const screen = createPaneTerminal({ ...SIGN_IN_TERMINAL, fontSize: 12, fontFamily: buildTerminalFontFamily(fontFamily), theme: getTerminalTheme(), scrollback: 500 }, keyboard.current, {
      ...desktopTerminalHost(),
      state: () => ({ shortcutsEnabled: true, isTuiActive: false, isCliPanel: false, findOpen: false }),
      copySelection: text => void copyTerminalText(text),
      paste: () => pasteFromApp(appPasteRequest(), () => undefined),
      clear: () => undefined,
      sendInput: type,
    });
    screen.open(container.current);
    if (screen.textarea) screen.textarea.ariaLabel = label;
    screen.onData(type);
    if (typing.current) screen.focus();
    let written = 0;
    terminal.current = { write: all => { screen.write(all.slice(written)); written = all.length; } };
    return () => { terminal.current = null; screen.dispose(); };
  }, [host, run, fontFamily, theme, label, keyboard, typing]);
  useEffect(() => terminal.current?.write(output));
  return <div ref={container} className="bg-[var(--color-terminal-bg)] p-1" data-testid="account-sign-in-terminal" />;
}
