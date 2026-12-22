import { useEffect } from 'react';
import { create } from 'zustand';
import { accountTitle, originalAccount, type AccountId, type AccountVendor, type AgentAccount, type AgentAccountStatus } from '../../../shared/types/agentAccounts';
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

interface AccountsState {
  /** The accounts on the computer this window shows. */
  accounts: AgentAccount[];
  loaded: boolean;
  /** What each account's tool last said; absent until it has answered. */
  statuses: Partial<Record<AccountId, AgentAccountStatus>>;
  error: string | null;
  /** The account the sign-in dialog is open for, and the last one it was cancelled for. */
  signingIn: AccountId | null;
  cancelled: AccountId | null;
  load: () => Promise<void>;
  /** Asks the tools again, all or one vendor's. Only a page or menu that shows the answers calls it. */
  loadStatuses: (vendor?: AccountVendor) => Promise<void>;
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

export const useAccountsStore = create<AccountsState>((set, get) => ({
  accounts: [],
  loaded: false,
  statuses: {},
  error: null,
  signingIn: null,
  cancelled: null,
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
  loadStatuses: async vendor => {
    const asked = computer;
    await Promise.all(get().accounts.filter(account => !account.removed && (!vendor || account.vendor === vendor)).map(async ({ id }) => {
      let status: AgentAccountStatus;
      try {
        status = await accountsAnswer(window.electronAPI?.accounts?.status(id));
      } catch (error) {
        status = { state: 'unknown', detail: ipcErrorMessage(error, 'Pane could not ask the tool.') };
      }
      if (asked === computer) set(state => ({ statuses: { ...state.statuses, [id]: status } }));
    }));
  },
}));

/** Keeps the list current for the Session menus and the title bar, and starts over when the window shows another computer. */
export function useAccountsRefresh(): void {
  const hostId = useConfigStore(state => state.config ? getActiveRemoteHostId(state.config.remoteDaemon) : undefined);
  useEffect(() => {
    computer += 1;
    useAccountsStore.setState({ accounts: [], loaded: false, statuses: {}, signingIn: null, cancelled: null });
    void useAccountsStore.getState().load();
    return window.electronAPI?.events?.onAccountsChanged?.(() => void useAccountsStore.getState().load());
  }, [hostId]);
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
