import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import {
  accountIdSchema, ACCOUNTS_OWN_COMPUTER_CODE, accountSignInSchema, agentAccountsSchema, agentAccountStatusSchema,
  type AccountAction, type AccountId, type AccountSignIn, type AgentAccount, type AgentAccountStatus,
} from '../../../shared/types/agentAccounts';
import type { AccountStatuses } from '../../../shared/accountLimits';
import { LOCAL_MACHINE_ID, type MachineReadChannel, type MachineState } from '../../../shared/types/machineConnections';
import { getActiveRemoteHostId } from '../../../shared/types/remoteDaemon';
import { machineLetter } from '../../../shared/utils/machineMarks';
import { preferredMachineColorSlot } from '../../../shared/utils/machineColor';
import { boundary, decodeBoundary, type BoundarySchema, type JsonObject, type JsonValue } from '../../../shared/validation/boundaryDecoder';
import { ipcErrorCode, ipcErrorMessage } from '../utils/ipcErrorMessage';
import { answerFromMachine } from '../utils/machineRowActions';
import { withoutStale } from './accountsStore';
import { useAllMachinesStore } from './allMachinesStore';
import { useConfigStore } from './configStore';

/*
 * The accounts on each of the person's computers, for Settings > Accounts (docs/ACCOUNTS.md), whichever
 * computer the window shows. Held in memory while the page is open: who an account is signed in as is shown, never saved.
 */

/** Runs a sign-in somewhere. `read` answers with a refusal instead of throwing it: a throw is the connection's, and is tried again. */
export interface SignInHost {
  start: (id: AccountId, elsewhere: boolean) => Promise<AccountSignIn>;
  read: (run: string, from: number) => Promise<{ success: boolean; data?: AccountSignIn; error?: string }>;
  type: (run: string, data: string) => Promise<object>;
  stop: (run: string, keep?: boolean) => Promise<object>;
}

/** What the page may do with a computer: change it (`full`), only show it (`older`), or say why it can't show it. */
export type AccountsAccess = 'loading' | 'full' | 'older' | 'offline' | 'view' | 'not-mine' | 'refused' | 'failed';

interface ComputerRead {
  access: AccountsAccess;
  accounts: AgentAccount[];
  /** With `failed`: why. */
  problem?: string;
}

interface ComputerAccountsState {
  machines: MachineState[];
  reads: Record<string, ComputerRead>;
  statuses: Record<string, AccountStatuses>;
}

export const useComputerAccountsStore = create<ComputerAccountsState>(() => ({ machines: [], reads: {}, statuses: {} }));

const answerSchema = <Value>(data: BoundarySchema<Value>) => boundary.union(
  boundary.object({ success: boundary.literal(true), data }),
  boundary.object({ success: boundary.literal(false), error: boundary.string }),
);

async function read<Value>(machineId: string, channel: MachineReadChannel, args: JsonValue[], schema: BoundarySchema<Value>): Promise<Value> {
  const answer = decodeBoundary((await window.electronAPI.machines.read(machineId, channel, args)).data, answerSchema(schema));
  if (!answer.success) throw new Error(answer.error);
  return answer.data;
}

/** One change on one of the person's computers; throws what that computer said when it refuses. */
async function act<Value>(machineId: string, action: AccountAction, request: JsonObject, schema: BoundarySchema<Value>): Promise<Value> {
  return (await answerFromMachine(machineId, { type: 'account', action, request }, boundary.object({ data: schema }))).data;
}

const nothing = boundary.object({});
const changedSchema = boundary.object({ id: accountIdSchema });

export const accountsOn = (machineId: string) => ({
  add: (vendor: AgentAccount['vendor'], name: string, id?: AccountId) => act(machineId, 'add', id ? { vendor, name, id } : { vendor, name }, changedSchema),
  rename: (id: AccountId, name: string) => act(machineId, 'rename', { id, name }, changedSchema),
  remove: (id: AccountId) => act(machineId, 'remove', { id }, changedSchema),
  setDefault: (id: AccountId) => act(machineId, 'set-default', { id }, changedSchema),
  leftBehind: (id: AccountId) => act(machineId, 'left-behind', { id }, boundary.array(accountIdSchema)),
});

/** The sign-in dialog's calls on one of the person's computers. */
export const signInOn = (machineId: string): SignInHost => ({
  start: (id, elsewhere) => act(machineId, 'sign-in-start', { id, elsewhere }, accountSignInSchema),
  read: async (run, from) => decodeBoundary((await window.electronAPI.machines.run(machineId, { type: 'account', action: 'sign-in-read', request: { run, from } })).data, answerSchema(accountSignInSchema)),
  type: (run, data) => act(machineId, 'sign-in-type', { run, data }, nothing),
  stop: (run, keep = false) => act(machineId, 'sign-in-stop', { run, keep }, nothing),
});

async function readComputer(machine: MachineState): Promise<ComputerRead> {
  const without = (access: AccountsAccess, problem?: string): ComputerRead => ({ access, accounts: [], problem });
  if (machine.access === 'read') return without('view');
  if (machine.kind === 'remote' && machine.mine !== true) return without('not-mine');
  if (machine.status !== 'online') return without(machine.status === 'offline' ? 'offline' : 'loading');
  try {
    return { access: 'full', accounts: await read(machine.id, 'accounts:own:list', [], agentAccountsSchema) };
  } catch (error) {
    const code = ipcErrorCode(error);
    if (code === ACCOUNTS_OWN_COMPUTER_CODE) return without('refused');
    if (code !== 'ERR_UNKNOWN_CHANNEL') return without('failed', ipcErrorMessage(error, 'Pane could not read the accounts.'));
  }
  // A Pane from before this page can only be looked at, and one from before accounts has none to show.
  return { access: 'older', accounts: await read(machine.id, 'accounts:list', [], agentAccountsSchema).catch(() => []) };
}

/** The latest read of each computer: an older one that answers late is dropped. */
const latest = new Map<string, symbol>();

async function loadComputer(machine: MachineState): Promise<void> {
  const mine = Symbol(machine.id);
  latest.set(machine.id, mine);
  const answer = await readComputer(machine);
  if (latest.get(machine.id) !== mine) return;
  useComputerAccountsStore.setState(state => ({ reads: { ...state.reads, [machine.id]: answer } }));
  await loadStatuses(machine.id);
}

/** Asks a computer's tools again about each of its accounts. */
export async function loadStatuses(machineId: string): Promise<void> {
  const { reads } = useComputerAccountsStore.getState();
  const due = reads[machineId]?.accounts.filter(account => !account.removed) ?? [];
  const channel = reads[machineId]?.access === 'older' ? 'accounts:status' : 'accounts:own:status';
  const set = (change: (statuses: AccountStatuses) => AccountStatuses) =>
    useComputerAccountsStore.setState(state => ({ statuses: { ...state.statuses, [machineId]: change(state.statuses[machineId] ?? {}) } }));
  set(statuses => withoutStale(statuses, due));
  await Promise.all(due.map(async ({ id }) => {
    const status = await read(machineId, channel, [{ id }], agentAccountStatusSchema)
      .catch((error): AgentAccountStatus => ({ state: 'unknown', detail: ipcErrorMessage(error, 'Pane could not ask the tool.') }));
    set(statuses => ({ ...statuses, [id]: status }));
  }));
}

/** Keeps every computer's accounts current while the page is open. */
export function useComputerAccountsRefresh(): void {
  useEffect(() => {
    let live = true;
    const reload = (machineId: string) => {
      const machine = useComputerAccountsStore.getState().machines.find(item => item.id === machineId);
      if (machine) void loadComputer(machine);
    };
    const show = (machines: MachineState[]) => {
      const before = new Map(useComputerAccountsStore.getState().machines.map(machine => [machine.id, machine]));
      useComputerAccountsStore.setState({ machines });
      for (const machine of machines) {
        const known = before.get(machine.id);
        if (known?.status !== machine.status || known.mine !== machine.mine || known.access !== machine.access) reload(machine.id);
      }
    };
    const stop = window.electronAPI.machines.onEvent(event => {
      if (event.type === 'machines') show(event.machines);
      else if (event.type === 'resync' || event.channel === 'accounts:changed') reload(event.machineId);
    });
    void window.electronAPI.machines.list().then(machines => { if (live) show(machines); }, () => undefined);
    return () => {
      live = false;
      stop();
      latest.clear();
      useComputerAccountsStore.setState({ machines: [], reads: {}, statuses: {} });
    };
  }, []);
}

/** A computer as the page and the Session menu name it. */
export interface NamedComputer {
  id: string;
  name: string;
  letters: string;
  slot: number;
  /** The one the person sits at. */
  here: boolean;
}

type MachineEntries = ReturnType<typeof useAllMachinesStore.getState>['entries'];

/** Named and coloured as in the computer menu. */
function namedComputer(id: string, label: string, entries: MachineEntries): NamedComputer {
  const entry = entries.find(candidate => candidate.id === id);
  const name = entry?.name ?? label;
  return { id, name, letters: entry?.letters ?? machineLetter(name), slot: entry?.slot ?? preferredMachineColorSlot(name), here: id === LOCAL_MACHINE_ID };
}

export interface AccountsComputer extends NamedComputer, ComputerRead {
  statuses: AccountStatuses;
}

/** Every computer the page shows, this one first. */
export function useAccountsComputers(): AccountsComputer[] {
  const { machines, reads, statuses } = useComputerAccountsStore();
  const entries = useAllMachinesStore(state => state.entries);
  return useMemo(() => machines.map(machine => ({
    ...namedComputer(machine.id, machine.label, entries),
    ...(reads[machine.id] ?? { access: 'loading', accounts: [] }),
    statuses: statuses[machine.id] ?? {},
  })), [machines, reads, statuses, entries]);
}

/** The computer this window shows; null while there is only one. */
export function useShownComputer(): NamedComputer | null {
  const client = useConfigStore(state => state.config?.remoteDaemon?.client);
  const shown = useConfigStore(state => state.config ? getActiveRemoteHostId(state.config.remoteDaemon) : null);
  const entries = useAllMachinesStore(state => state.entries);
  if (!client?.computers.length) return null;
  return namedComputer(shown ?? LOCAL_MACHINE_ID, client.computers.find(computer => computer.id === shown)?.label ?? 'This computer', entries);
}
