import os from 'os';
import type { IpcMain } from 'electron';
import { teammatePaneCaller, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import { PaneError, paneErrorText, reasonOf } from '../../../shared/paneError';
import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema } from '../../../shared/validation/boundaryDecoder';
import {
  agentAccountVendor,
  ACCOUNT_VENDOR_INFO,
  accountIdSchema,
  accountNameProblem,
  ACCOUNT_VENDORS,
  ACCOUNTS_CHANGED_EVENT,
  accountTitle,
  accountVendor,
  isOriginalAccount,
  originalAccount,
  type AccountId,
  type AccountVendor,
  type ContinuedSession,
} from '../../../shared/types/agentAccounts';
import { accountUsage } from '../../../shared/accountLimits';
import { accountSignInOf, type TerminalPanelState } from '../../../shared/types/panels';
import { getPaneEventSink } from '../core/runtime';
import { AccountSignIns } from '../services/accountSignIn';
import { accountName, accountsLeftBehind, forgetAccountStatus, listAccounts, prepareAccountFolder, readAccountStatus, tabAccounts } from '../services/agentAccounts';
import { resolveAgentTypeFromCommand } from '../services/agents/agentIdentity';
import { getChatTabManager } from '../services/chatTabs';
import { panelManager } from '../services/panelManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import type { AppConfig } from '../types/config';
import { refuseProfileChangeUnlessOwner } from './runpane';

const CHANNELS = ['accounts:list', 'accounts:status', 'accounts:add', 'accounts:rename', 'accounts:remove', 'accounts:set-default', 'accounts:sign-in',
  'accounts:sign-in-start', 'accounts:sign-in-read', 'accounts:sign-in-type', 'accounts:sign-in-stop', 'accounts:for-tab', 'accounts:left-behind', 'accounts:stopped', 'accounts:continue'] as const;

const continueSchema: BoundarySchema<{ sessions: Array<{ sessionId: string; at: string }>; account: AccountId }> = boundary.object({
  sessions: boundary.array(boundary.object({ sessionId: boundary.nonEmptyString, at: boundary.nonEmptyString })),
  account: accountIdSchema,
});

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

/** What going on after a limit asks before it moves a Session: a test answers in the tools' place. */
const ACCOUNT_CHECKS = { status: readAccountStatus, accountsOf: tabAccounts };

/** Settings › Accounts, the Session menu's Account, the sign-in dialog and the sign-in tab (docs/ACCOUNTS.md). The owner's only. */
export function registerAgentAccountHandlers(ipcMain: IpcMain, services: AppServices, commandRegistry: PaneCommandRegistry, checks = ACCOUNT_CHECKS): void {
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
    commandRegistry.register(channel, async (input: PaneCommandValue, data?: PaneCommandValue) => {
      try {
        if (teammatePaneCaller()) throw new PaneError('ERR_ACCOUNTS_OWNER_REQUIRED', 'Only this computer\'s owner can see or change its accounts, so nothing was read or changed.', 'Ask the owner.');
        return { success: true, data: await handler(input, data) };
      } catch (error) {
        return { success: false, error: error instanceof PaneError ? paneErrorText(error) : reasonOf(error) };
      }
    });
    commandRegistry.bindChannel(ipcMain, channel);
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
  register('accounts:status', input => readAccountStatus(idOf(input)));
  register('accounts:add', async input => {
    const { vendor, name: typed } = decodeBoundary(input, boundary.object({ vendor: boundary.enumeration(...ACCOUNT_VENDORS), name: boundary.string }));
    const name = checkName(vendor, typed);
    let id = newAccountId(vendor, name, configManager.getConfig());
    await configManager.updateConfigWith(config => {
      id = newAccountId(vendor, name, config);
      return { agentAccounts: { ...config.agentAccounts, [id]: { name, changedAt: later(config.agentAccounts?.[id]?.changedAt) } } };
    });
    prepareAccountFolder(id);
    return { id };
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
  register('accounts:sign-in-start', input => signIns.start(idOf(input), decodeBoundary(input, boundary.object({ elsewhere: boundary.boolean })).elsewhere));
  register('accounts:sign-in-read', input => signIns.read(decodeBoundary(input, runSchema).run, decodeBoundary(input, boundary.object({ from: boundary.number })).from));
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

  /** The Sessions that stopped at a usage limit, and a click on their notice. A move needs what Switch profile needs of its caller. */
  register('accounts:stopped', async () => await services.orchestrationSessionManager?.stoppedAtLimit() ?? []);
  register('accounts:continue', async input => {
    refuseProfileChangeUnlessOwner('Nothing was moved.');
    const { sessions, account } = decodeBoundary(input, continueSchema);
    const manager = services.orchestrationSessionManager;
    if (!manager) throw new PaneError('SESSIONS_UNAVAILABLE', 'Sessions aren\'t ready yet, so nothing was moved.', 'Try again in a moment.');
    // Asked before a chat stops: a move to an account that can't start would only trade one stop for another.
    const known = listAccounts(configManager.getConfig()).find(({ id }) => id === account);
    if (!known || known.removed) throw new PaneError('ACCOUNT_REMOVED', 'That account was removed, so nothing was moved.', 'Choose another account.');
    const name = accountTitle(known.vendor, known.name);
    const status = await checks.status(account);
    if (status.state !== 'signed-in') throw new PaneError('ACCOUNT_SIGNED_OUT', `${name} ${status.state === 'signed-out' ? 'isn\'t signed in on this computer' : 'can\'t be used now'}, so nothing was moved.`, 'Sign in to it in Settings > Accounts, or choose another.');
    if (accountUsage(status, Date.now())?.state === 'blocked') throw new PaneError('ACCOUNT_USED_UP', `${name} is used up too, so nothing was moved.`, 'Choose another, or wait for the reset.');
    /** Where the vendor's terms allow no other account at a limit, a Session whose own is used up isn't given one on its way back from the other agent either. */
    const refuseAnotherAtLimit = async (sessionId: string) => {
      const own = checks.accountsOf({ paneId: '', orchestrationSessionId: sessionId }).ids[known.vendor] ?? originalAccount(known.vendor);
      if (ACCOUNT_VENDOR_INFO[known.vendor].anotherAtLimit || own === account || accountUsage(await checks.status(own), Date.now())?.state !== 'blocked') return;
      throw new PaneError('ACCOUNT_LIMIT_TERMS', `This Session uses ${accountTitle(known.vendor, accountName(configManager.getConfig(), own))}, which is used up, and ${ACCOUNT_VENDOR_INFO[known.vendor].company}'s terms don't let another account take over, so it stays as it is.`, 'Choose another, or wait for the reset.');
    };
    const continued: ContinuedSession[] = [];
    for (const { sessionId, at } of sessions) {
      try {
        await refuseAnotherAtLimit(sessionId);
        await manager.continueAfterLimit(sessionId, at, account);
        continued.push({ sessionId });
      } catch (error) {
        continued.push({ sessionId, error: error instanceof PaneError ? paneErrorText(error) : reasonOf(error) });
      }
    }
    return continued;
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
