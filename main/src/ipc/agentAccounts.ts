import os from 'os';
import type { IpcMain } from 'electron';
import { isRemotePaneCommand, ownerDevicePaneCaller, paneCommandCaller, teammatePaneCaller, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import { PaneError, paneErrorText, reasonOf } from '../../../shared/paneError';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import {
  agentAccountVendor,
  ACCOUNT_ACTIONS,
  ACCOUNT_VENDOR_INFO,
  accountIdSchema,
  accountNameProblem,
  ACCOUNT_VENDORS,
  ACCOUNTS_CHANGED_EVENT,
  ACCOUNTS_OWN_COMPUTER_CODE,
  accountTitle,
  accountVendor,
  isOriginalAccount,
  originalAccount,
  type AccountId,
  type AccountSignIn,
  type AccountVendor,
} from '../../../shared/types/agentAccounts';
import { accountSignInOf, type TerminalPanelState } from '../../../shared/types/panels';
import { getPaneEventSink } from '../core/runtime';
import { AccountSignIns } from '../services/accountSignIn';
import { accountName, accountsLeftBehind, forgetAccountStatus, listAccounts, prepareAccountFolder, readAccountStatus, tabAccounts } from '../services/agentAccounts';
import { resolveAgentTypeFromCommand } from '../services/agents/agentIdentity';
import { getChatTabManager } from '../services/chatTabs';
import { panelManager } from '../services/panelManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import type { AppConfig } from '../types/config';

const CHANNELS = ['accounts:list', 'accounts:status', 'accounts:add', 'accounts:rename', 'accounts:remove', 'accounts:set-default', 'accounts:sign-in',
  'accounts:sign-in-start', 'accounts:sign-in-read', 'accounts:sign-in-type', 'accounts:sign-in-stop', 'accounts:for-tab', 'accounts:left-behind'] as const;

/** Also answered as `accounts:own:<name>`, to the owner's own computers alone: Settings › Accounts there shows and changes this one's. */
const OWN_COMPUTER_CHANNELS: ReadonlySet<string> = new Set(['list', 'status', ...ACCOUNT_ACTIONS].map(name => `accounts:${name}`));

/** Whether the caller may hear who an account is signed in as: this computer, or another one proved to be its owner's, and no agent there. */
const hearsWho = () => !isRemotePaneCommand() || (ownerDevicePaneCaller() && !paneCommandCaller());

/** A sign-in as its caller may see it. */
function signInFor(view: AccountSignIn): AccountSignIn {
  if (hearsWho()) return view;
  return { ...view, ...(view.earlier && { earlier: {} }), ...(view.status && { status: { ...view.status, login: undefined } }) };
}

/** "Work laptop" → `work-laptop`, with a number where another account already has the folder. */
function newAccountId(vendor: AccountVendor, name: string, config: AppConfig): AccountId {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'account';
  for (let number = 1; ; number += 1) {
    const id: AccountId = `${vendor}/${number === 1 ? slug : `${slug}-${number}`}`;
    const known = config.agentAccounts?.[id];
    // An account added again under its name gets its folder back, with whatever its tool kept there.
    if (!isOriginalAccount(id) && (!known || known.removed)) return id;
  }
}

/** Settings › Accounts, the Session menu's Account, the sign-in dialog and the sign-in tab (docs/ACCOUNTS.md). The owner's only. */
export function registerAgentAccountHandlers(ipcMain: IpcMain, services: AppServices, commandRegistry: PaneCommandRegistry): void {
  const { configManager, sessionManager } = services;
  const changed = () => getPaneEventSink().send(ACCOUNTS_CHANGED_EVENT);
  const shown = (config: AppConfig) => JSON.stringify([config.agentAccounts, config.agentAccountDefaults, config.agentAccountOriginalNames]);
  let last = shown(configManager.getConfig());
  configManager.on('config-updated', (config: AppConfig) => {
    if (shown(config) === last) return;
    last = shown(config);
    changed();
  });
  const register = (channel: typeof CHANNELS[number], handler: (input: PaneCommandValue, data?: PaneCommandValue) => object | Promise<object>) => {
    const answer = async (input: PaneCommandValue, data?: PaneCommandValue) => {
      try {
        if (teammatePaneCaller()) throw new PaneError('ERR_ACCOUNTS_OWNER_REQUIRED', 'Only this computer\'s owner can see or change its accounts, so nothing was read or changed.', 'Ask the owner.');
        return { success: true, data: await handler(input, data) };
      } catch (error) {
        return { success: false, error: error instanceof PaneError ? paneErrorText(error) : reasonOf(error) };
      }
    };
    commandRegistry.register(channel, answer);
    commandRegistry.bindChannel(ipcMain, channel);
    if (!OWN_COMPUTER_CHANNELS.has(channel)) return;
    commandRegistry.register(channel.replace('accounts:', 'accounts:own:'), (input: PaneCommandValue, data?: PaneCommandValue) => {
      // Thrown, so the page that asked reads the code. A Pane from before these commands doesn't have them.
      if (!hearsWho()) {
        throw new PaneError(ACCOUNTS_OWN_COMPUTER_CODE, 'Only its owner\'s own computers with full access can see or change this computer\'s accounts, so nothing was read or changed.',
          'If both are yours, open Settings › Remote Access › Computers on this computer, expand the other one and choose This is my computer.');
      }
      return answer(input, data);
    });
  };
  const idOf = (input: PaneCommandValue) => {
    const { id } = decodeBoundary(input, boundary.object({ id: accountIdSchema }));
    if (!listAccounts(configManager.getConfig()).some(account => account.id === id)) throw new PaneError('ACCOUNT_UNKNOWN', 'That account is no longer in Pane, so nothing changed.', 'Open Settings > Accounts again.');
    return id;
  };
  const checkName = (vendor: AccountVendor, name: string, except?: AccountId) => {
    const taken = listAccounts(configManager.getConfig()).filter(account => account.vendor === vendor && account.id !== except && !account.removed).map(account => account.name);
    const problem = accountNameProblem(name, taken);
    if (problem) throw new PaneError('ACCOUNT_NAME', `The account was not saved. ${problem}`, 'Type another name.');
    return name.trim();
  };
  const later = (at: number | undefined) => Math.max(Date.now(), (at ?? 0) + 1);

  register('accounts:list', () => listAccounts(configManager.getConfig()));
  register('accounts:status', async input => {
    const status = await readAccountStatus(idOf(input));
    return hearsWho() ? status : { ...status, login: undefined };
  });
  register('accounts:add', async input => {
    const { vendor, name: typed, id } = decodeBoundary(input, boundary.object({ vendor: boundary.enumeration(...ACCOUNT_VENDORS), name: boundary.string, id: boundary.optional(accountIdSchema) }));
    const known = hearsWho() ? id : undefined;
    if (known) {
      // Added on another of the person's computers just now: the same account here, ahead of the sync that brings its name.
      const problem = accountNameProblem(typed, []);
      if (problem || accountVendor(known) !== vendor || isOriginalAccount(known)) throw new PaneError('ACCOUNT_NAME', `The account was not saved. ${problem ?? 'Its id is another account\'s.'}`, 'Add it again.');
      await configManager.updateConfigWith(config => {
        const current = config.agentAccounts?.[known];
        return current && !current.removed ? {} : { agentAccounts: { ...config.agentAccounts, [known]: { name: typed.trim(), changedAt: later(current?.changedAt) } } };
      });
      prepareAccountFolder(known);
      return { id: known };
    }
    const name = checkName(vendor, typed);
    let added = newAccountId(vendor, name, configManager.getConfig());
    await configManager.updateConfigWith(config => {
      added = newAccountId(vendor, name, config);
      return { agentAccounts: { ...config.agentAccounts, [added]: { name, changedAt: later(config.agentAccounts?.[added]?.changedAt) } } };
    });
    prepareAccountFolder(added);
    return { id: added };
  });
  register('accounts:rename', async input => {
    const id = idOf(input);
    const vendor = accountVendor(id);
    const name = checkName(vendor, decodeBoundary(input, boundary.object({ name: boundary.string })).name, id);
    await configManager.updateConfigWith(config => isOriginalAccount(id)
      ? { agentAccountOriginalNames: { ...config.agentAccountOriginalNames, [vendor]: name } }
      : { agentAccounts: { ...config.agentAccounts, [id]: { name, changedAt: later(config.agentAccounts?.[id]?.changedAt) } } });
    return { id };
  });
  // Only the name goes. The folder and the login in it stay where they are; the page says where.
  register('accounts:remove', async input => {
    const id = idOf(input);
    if (isOriginalAccount(id)) throw new PaneError('ACCOUNT_ORIGINAL', `This is the login ${ACCOUNT_VENDOR_INFO[accountVendor(id)].tool} already had, so Pane keeps it in the list.`, 'Rename it instead.');
    await configManager.updateConfigWith(config => {
      const { [accountVendor(id)]: current, ...others } = config.agentAccountDefaults ?? {};
      const update: Partial<AppConfig> = {
        agentAccounts: { ...config.agentAccounts, [id]: { name: accountName(config, id), changedAt: later(config.agentAccounts?.[id]?.changedAt), removed: true } },
      };
      if (current === id) update.agentAccountDefaults = others;
      return update;
    });
    return { id };
  });
  register('accounts:set-default', async input => {
    const id = idOf(input);
    if (listAccounts(configManager.getConfig()).find(account => account.id === id)?.removed) throw new PaneError('ACCOUNT_REMOVED', 'That account was removed, so the default stays as it is.', 'Choose another account.');
    await configManager.updateConfigWith(config => ({ agentAccountDefaults: { ...config.agentAccountDefaults, [accountVendor(id)]: id } }));
    return { id };
  });

  /** The sign-in dialog. Only its caller hears about a run: an event would carry the link to every connected client. */
  const signIns = new AccountSignIns(changed);
  const runSchema = boundary.object({ run: boundary.nonEmptyString });
  register('accounts:sign-in-start', input => signInFor(signIns.start(idOf(input), decodeBoundary(input, boundary.object({ elsewhere: boundary.boolean })).elsewhere)));
  register('accounts:sign-in-read', input => signInFor(signIns.read(decodeBoundary(input, runSchema).run, decodeBoundary(input, boundary.object({ from: boundary.number })).from)));
  // Shaped like `terminal:input`, so a linked computer gets the keys in order (shared/remoteInputQueue.ts).
  register('accounts:sign-in-type', (run, data) => {
    signIns.type(decodeBoundary(run, boundary.nonEmptyString), decodeBoundary(data, boundary.string));
    return {};
  });
  register('accounts:sign-in-stop', input => {
    signIns.stop(decodeBoundary(input, runSchema).run, decodeBoundary(input, boundary.object({ keep: boundary.optional(boundary.boolean) })).keep);
    return {};
  });
  /** The account a tab's agent starts on; none for an agent that has no accounts in Pane. */
  register('accounts:for-tab', input => {
    const panel = panelManager.getPanel(decodeBoundary(input, boundary.object({ panelId: boundary.nonEmptyString })).panelId);
    const state = decodeOptionalBoundary(panel?.state.customState, boundary.object({
      agent: boundary.optional(boundary.string), agentType: boundary.optional(boundary.string), initialCommand: boundary.optional(boundary.string), orchestrationSessionId: boundary.optional(boundary.string),
    }));
    const vendor = agentAccountVendor(state?.agent ?? state?.agentType ?? resolveAgentTypeFromCommand(state?.initialCommand));
    if (!panel || !vendor) return {};
    return { id: tabAccounts({ paneId: panel.sessionId, orchestrationSessionId: state?.orchestrationSessionId }).ids[vendor] ?? originalAccount(vendor) };
  });

  /** After a switch: the accounts that running agents of the Session, or of the default, stay on until they are restarted. */
  register('accounts:left-behind', input => {
    const { sessionId } = decodeBoundary(input, boundary.object({ sessionId: boundary.optional(boundary.nonEmptyString) }));
    return accountsLeftBehind(idOf(input), sessionId, [...terminalPanelManager.runningAccounts(), ...getChatTabManager().runningAccounts()]);
  });

  /** A tab running the vendor's own sign-in, in the Pane or Session the person is in, else the one they last used. */
  register('accounts:sign-in', async input => {
    const id = idOf(input);
    const { paneId } = decodeBoundary(input, boundary.object({ paneId: boundary.optional(boundary.nonEmptyString) }));
    const panes = sessionManager.getAllSessions().filter(session => !session.archived);
    const sessions = (await services.orchestrationSessionManager?.list())?.sessions ?? [];
    const pane = (paneId ? sessionManager.getSession(paneId)?.id : undefined)
      ?? sessions.find(session => !session.archived)?.internalSessionId
      ?? panes[0]?.id;
    if (!pane) throw new PaneError('ACCOUNT_NO_PANE', 'The sign-in runs in a tab, and there is no Session or Pane to open one in yet.', 'Start a Session, then press Sign in again.');
    const vendor = accountVendor(id);
    const running = panelManager.getPanelsForSession(pane).find(panel => accountSignInOf(panel) === id && terminalPanelManager.isCommandLive(panel.id));
    if (running) return { paneId: pane, panelId: running.id };
    prepareAccountFolder(id);
    forgetAccountStatus(id);
    const state: TerminalPanelState = { command: { line: ACCOUNT_VENDOR_INFO[vendor].signIn }, accountSignIn: id };
    const panel = await panelManager.createPanel({
      sessionId: pane,
      type: 'terminal',
      title: `Sign in · ${accountTitle(vendor, accountName(configManager.getConfig(), id))}`,
      initialState: state,
      announceActivation: false,
    });
    // It signs in on this computer, not in a WSL Pane's own Linux.
    await terminalPanelManager.startCommand(panel.id, undefined, os.homedir(), null);
    return { paneId: pane, panelId: panel.id };
  });

  terminalPanelManager.on('command-ended', (panelId: string) => {
    const panel = panelManager.getPanel(panelId);
    const id = panel && accountSignInOf(panel);
    if (!id) return;
    forgetAccountStatus(id);
    void readAccountStatus(id).then(async status => {
      // Signed in: the tab has done its job. Otherwise it stays, with the tool's own words on it.
      if (status.state === 'signed-in' && panelManager.getPanel(panelId)) await panelManager.deletePanel(panelId);
    }).catch(error => console.warn('[Accounts] Could not check a sign-in that ended:', error instanceof PaneError ? error.code : 'the check failed')).finally(changed);
  });
}
