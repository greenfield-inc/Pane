import { useEffect } from 'react';
import { create } from 'zustand';
import { accountTitle, isAccountId, originalAccount, type AccountId, type AccountVendor, type AgentAccount, type AgentAccountStatus, type StoppedSession } from '../../../shared/types/agentAccounts';
import { accountUsage } from '../../../shared/accountLimits';
import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { getActiveRemoteHostId } from '../../../shared/types/remoteDaemon';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import { isMac } from '../utils/platformUtils';
import { useConfigStore } from './configStore';
import { showActionError } from './errorStore';
import { useNavigationStore } from './navigationStore';
import { useOrchestrationSessionStore } from './orchestrationSessionStore';
import { usePanelStore } from './panelStore';
import { useSessionStore } from './sessionStore';

/** A switch the person just made, while its notice shows. */
interface AccountSwitch {
  /** A new switch starts the notice's time over. */
  key: number;
  message: string;
  detail?: string;
  undo: () => void;
}

interface AccountsState {
  /** The accounts on the computer this window shows. */
  accounts: AgentAccount[];
  loaded: boolean;
  /** What each account's tool last said; absent until it has answered. */
  statuses: Partial<Record<AccountId, AgentAccountStatus>>;
  /** The same, but the last answer stays while an account is asked again. */
  answers: Partial<Record<AccountId, AgentAccountStatus>>;
  error: string | null;
  /** The account the sign-in dialog is open for, and the last one it was cancelled for. */
  signingIn: AccountId | null;
  cancelled: AccountId | null;
  switched: AccountSwitch | null;
  /** The Sessions whose lead chat stopped at a usage limit. */
  stopped: StoppedSession[];
  /** When the person pressed Not now on the notice about each account (ISO). */
  notNow: Partial<Record<AccountId, string>>;
  load: () => Promise<void>;
  loadStopped: () => Promise<void>;
  /** Asks the tools again, about every account or those `asks` names. Only what shows the answers calls it. */
  loadStatuses: (asks?: (account: AgentAccount) => boolean) => Promise<void>;
}

/** An IPC answer's data, or its error thrown in words. */
export async function accountsAnswer<T>(answer: Promise<{ success: boolean; data?: T; error?: string }> | undefined): Promise<T> {
  const response = await answer;
  if (!response) throw new Error('This Pane has no accounts yet. Update Pane on that computer.');
  if (!response.success || response.data === undefined) throw new Error(response.error ?? 'Pane could not read the accounts.');
  return response.data;
}

/** Shows why `action` failed, under `title`. */
export async function orShowFailure(title: string, action: Promise<object | void>): Promise<void> {
  try {
    await action;
  } catch (error) {
    showActionError(title, error);
  }
}

/** Counts the computers the window has shown: account ids are the same on each, so a late answer from the last one must not land here. */
let computer = 0;

/** When each account's tool was last asked. */
const askedAt = new Map<AccountId, number>();
/** The accounts being asked because a chat stopped there: what stops meanwhile gets that answer too. */
const askingAfterStop = new Set<AccountId>();
/** Just over the time main keeps an answer, so asking again gets a new one before the last is too old to show. */
const ASK_AGAIN_MS = 5.5 * 60_000;

export const useAccountsStore = create<AccountsState>((set, get) => ({
  accounts: [],
  loaded: false,
  statuses: {},
  answers: {},
  error: null,
  signingIn: null,
  cancelled: null,
  switched: null,
  stopped: [],
  notNow: {},
  loadStopped: async () => {
    const asked = computer;
    // An older Pane on the computer doesn't say.
    const stopped = await accountsAnswer(window.electronAPI?.accounts?.stopped?.()).catch((): StoppedSession[] => []);
    if (asked !== computer) return;
    set({ stopped });
    // An answer from before an account ran out still says there is some left. One new answer does for every chat that stopped with it.
    const now = Date.now();
    const ranOut = new Map<AccountId, number>();
    for (const { account, at, resetsAt } of stopped) {
      // It is the same limit until that resets. Without a reset time, what shows the account has asked again by itself since.
      const same = resetsAt === undefined ? now - Date.parse(at) < ASK_AGAIN_MS : Date.parse(resetsAt) > now;
      if (same) ranOut.set(account, Math.min(ranOut.get(account) ?? Infinity, Date.parse(at)));
    }
    const { statuses } = get();
    const old = new Set([...ranOut].filter(([id, at]) => !askingAfterStop.has(id) && (askedAt.get(id) ?? Infinity) < at && accountUsage(statuses[id], now)?.state !== 'blocked').map(([id]) => id));
    if (old.size === 0) return;
    old.forEach(id => askingAfterStop.add(id));
    void get().loadStatuses(account => old.has(account.id)).finally(() => old.forEach(id => askingAfterStop.delete(id)));
  },
  load: async () => {
    const asked = computer;
    try {
      const accounts = await accountsAnswer(window.electronAPI?.accounts?.list());
      if (asked === computer) set({ accounts, loaded: true, error: null });
    } catch (error) {
      if (asked !== computer) return;
      set({ accounts: [], loaded: true, error: ipcErrorMessage(error, 'Pane could not read the accounts.') });
    }
  },
  loadStatuses: async asks => {
    const asked = computer;
    const due = get().accounts.filter(account => !account.removed && (!asks || asks(account)));
    // Without a number that still holds, a signed-in account is being checked, not unknown.
    set(({ statuses }) => ({ statuses: { ...statuses, ...Object.fromEntries(due.filter(({ id }) => statuses[id]?.state === 'signed-in' && !accountUsage(statuses[id], Date.now())).map(({ id }) => [id, undefined])) } }));
    await Promise.all(due.map(async ({ id }) => {
      const at = Date.now();
      askedAt.set(id, at);
      let status: AgentAccountStatus;
      try {
        status = await accountsAnswer(window.electronAPI?.accounts?.status(id));
      } catch (error) {
        status = { state: 'unknown', detail: ipcErrorMessage(error, 'Pane could not ask the tool.') };
      }
      // A later ask knows better, whichever answer comes first.
      if (asked === computer && askedAt.get(id) === at) set(state => ({ statuses: { ...state.statuses, [id]: status }, answers: { ...state.answers, [id]: status } }));
    }));
  },
}));

/** Keeps the list current for the Session menus and the title bar, and starts over when the window shows another computer. */
export function useAccountsRefresh(): void {
  const hostId = useConfigStore(state => state.config ? getActiveRemoteHostId(state.config.remoteDaemon) : undefined);
  useEffect(() => {
    computer += 1;
    askedAt.clear();
    askingAfterStop.clear();
    useAccountsStore.setState({ accounts: [], loaded: false, statuses: {}, answers: {}, signingIn: null, cancelled: null, switched: null, stopped: [], notNow: {} });
    void useAccountsStore.getState().load();
    void useAccountsStore.getState().loadStopped();
    const stops = [
      window.electronAPI?.events?.onAccountsChanged?.(() => void useAccountsStore.getState().load()),
      window.electronAPI?.events?.onAccountsStopped?.(() => void useAccountsStore.getState().loadStopped()),
    ];
    return () => stops.forEach(stop => stop?.());
  }, [hostId]);
}

/** Keeps the numbers of accounts on screen for long, as in the title bar, from growing too old to show. */
export function useFreshStatuses(ids: readonly AccountId[]): void {
  const shown = ids.join();
  useEffect(() => {
    if (!shown) return;
    const ask = () => {
      const due = shown.split(',').filter(isAccountId).filter(id => Date.now() - (askedAt.get(id) ?? 0) > ASK_AGAIN_MS);
      if (due.length > 0 && !document.hidden) void useAccountsStore.getState().loadStatuses(account => due.includes(account.id));
    };
    ask();
    const timer = window.setInterval(ask, 60_000);
    document.addEventListener('visibilitychange', ask);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', ask); };
  }, [shown]);
}

/**
 * Says what a switch to `to` changed: always for the computer's default, and for a Session only while
 * agents of it still run on another account.
 */
export async function announceAccountSwitch(to: AgentAccount, undo: () => void, sessionId?: string): Promise<void> {
  const asked = computer;
  // An older Pane on the computer doesn't say.
  const left = await accountsAnswer(window.electronAPI?.accounts?.leftBehind(to.id, sessionId)).catch((): AccountId[] => []);
  if (asked !== computer) return;
  if (sessionId && left.length === 0) { useAccountsStore.setState({ switched: null }); return; }
  const name = new Set(left).size === 1 ? useAccountsStore.getState().accounts.find(account => account.id === left[0])?.name : undefined;
  const one = left.length === 1;
  useAccountsStore.setState({ switched: {
    key: Date.now(), undo, message: `New agents use ${to.name}`,
    ...(left.length > 0 && { detail: `${left.length} running ${one ? 'agent stays' : 'agents stay'} on ${name ?? (one ? 'its account' : 'their accounts')} until you restart ${one ? 'it' : 'them'}.` }),
  } });
}

/** "this Mac" for the Mac the person sits at. */
export function useThisComputer(): 'this Mac' | 'this computer' {
  const here = useConfigStore(state => !state.config || getActiveRemoteHostId(state.config.remoteDaemon) === null);
  return here && isMac() ? 'this Mac' : 'this computer';
}

/** The linked computer this window shows, by name; null while it shows the one the person sits at. */
export function useLinkedComputer(): string | null {
  return useConfigStore(state => {
    const id = state.config ? getActiveRemoteHostId(state.config.remoteDaemon) : null;
    return id && (state.config?.remoteDaemon?.client.computers.find(computer => computer.id === id)?.label ?? 'the other computer');
  });
}

/** Opens the sign-in dialog over whatever the person is looking at. */
export function startAccountSignIn(id: AccountId): void {
  useAccountsStore.setState({ signingIn: id, cancelled: null });
}

export function defaultAccount(accounts: readonly AgentAccount[], vendor: AccountVendor): AccountId {
  return accounts.find(account => account.vendor === vendor && account.isDefault)?.id ?? originalAccount(vendor);
}

export function accountLabel(accounts: readonly AgentAccount[], vendor: AccountVendor, id: AccountId): string {
  return accountTitle(vendor, accounts.find(account => account.id === id)?.name ?? id.split('/')[1]);
}

/** The account a Session's agents use in place of the computer's default; undefined while they use the default. */
export function sessionAccount(session: Pick<OrchestrationSessionSummary, 'accounts'> | undefined, accounts: readonly AgentAccount[], vendor: AccountVendor): AccountId | undefined {
  const chosen = session?.accounts?.[vendor];
  return chosen && chosen !== defaultAccount(accounts, vendor) ? chosen : undefined;
}

/** Opens a tab with the vendor's own sign-in, in the Pane or Session the person is in, and shows it. */
export async function openAccountSignIn(id: AccountId): Promise<void> {
  const sessions = useOrchestrationSessionStore.getState();
  const inSession = useNavigationStore.getState().activeView === 'pane-chat';
  const here = inSession
    ? sessions.sessions.find(session => session.id === sessions.selectedSessionId)?.internalSessionId
    : useSessionStore.getState().activeSessionId ?? undefined;
  const tab = await accountsAnswer(window.electronAPI?.accounts?.signIn(id, here));
  const session = useOrchestrationSessionStore.getState().sessions.find(item => item.internalSessionId === tab.paneId);
  if (session) {
    void useSessionStore.getState().setActiveSession(null);
    useNavigationStore.getState().navigateToPaneChat();
    await useOrchestrationSessionStore.getState().select({ sessionId: session.id });
  } else {
    useNavigationStore.getState().navigateToSessions();
    void useSessionStore.getState().setActiveSession(tab.paneId);
  }
  usePanelStore.getState().requestActivation({ sessionId: tab.paneId, panelId: tab.panelId });
}
