import { plainProfileAgents, plainProfileRef } from '../../../../shared/agentProfiles';
import { agentLabel } from '../../../../shared/agents';
import type { AppConfig } from '../../../../shared/types/config';
import type { OrchestrationSessionRecord, SessionUsageLimit } from '../../../../shared/types/orchestrationSession';
import type { NotifyQueue } from '../notify/notifyQueue';
import type { OrchestrationSessionManager } from '../orchestrationSessionManager';
import { profilesEnabled } from '../agentFarm/profilesFeature';

interface Host {
  sessions: Pick<OrchestrationSessionManager, 'get' | 'watchUsageLimits' | 'settleUsageLimit' | 'switchProfile'>;
  queue: Pick<NotifyQueue, 'ask'>;
  settings(): AppConfig;
  alwaysSwitch(): Promise<void>;
  available(): Promise<string[]>;
  replying(panelId: string): boolean;
  toChat(panelId: string): Promise<string>;
}

interface Task {
  controller: AbortController;
  timer?: NodeJS.Timeout;
}

const ALWAYS = 'Always switch automatically';

function eligible(session: OrchestrationSessionRecord, limit: SessionUsageLimit, config: AppConfig) {
  if (session.archived || session.move || session.paused || session.runtime === 'wsl' || !profilesEnabled(config) || !config.chatTabsEnabled) return false;
  if (limit.previous) return session.agentProfile?.ref === limit.fallback && config.usageLimitReturn !== 'off';
  return limit.pending && session.agent === limit.agent && session.panelIds[session.agent] === limit.panelId && config.usageLimitMode !== 'off'
    && (!limit.resetAt || limit.resetAt > Date.now());
}

/** One decision and one reset timer per limit. Session writes can arrive while a card is open. */
export function startUsageHandoffs(host: Host): () => void {
  const active = new Map<string, Task>();

  function sync(session: OrchestrationSessionRecord) {
    const keep = new Set<string>();
    for (const limit of session.usageLimits ?? []) {
      if (session.archived || session.move) continue;
      const expired = !!limit.resetAt && limit.resetAt <= Date.now();
      const key = `${session.id}:${limit.agent}:${limit.detectedAt}:${!!limit.pending}:${expired}`;
      keep.add(key);
      if (active.has(key)) continue;
      // A return waits for the fallback's next idle transition.
      if (expired && limit.previous && host.replying(session.panelIds[session.agent])) continue;
      const task: Task = { controller: new AbortController() };
      active.set(key, task);
      if (!expired && limit.resetAt) {
        task.timer = setTimeout(() => {
          active.delete(key);
          task.controller.abort();
          void host.sessions.get({ sessionId: session.id }).then(sync).catch(warn);
        }, Math.min(limit.resetAt - Date.now(), 2_147_483_647));
      }
      if (expired || limit.pending) {
        void decide(session.id, limit, task.controller.signal).catch(warn);
      }
    }
    for (const [key, task] of active) {
      if (key.startsWith(session.id + ':') && !keep.has(key)) {
        clearTimeout(task.timer);
        task.controller.abort();
        active.delete(key);
      }
    }
  }

  async function decide(sessionId: string, limit: SessionUsageLimit, signal: AbortSignal) {
    const { sessions, queue } = host;
    const read = () => sessions.get({ sessionId });
    let session = await read();
    const returning = !!limit.previous;
    const config = host.settings();
    const source = { name: session.name, paneId: session.internalSessionId, panelId: session.panelIds[session.agent], agent: 'Pane' };
    try {
      if (signal.aborted || !eligible(session, limit, config)) return;
      const available = await host.available();
      const agent = returning ? limit.agent : (config.usageLimitFallbacks ?? plainProfileAgents()).find(candidate =>
        candidate !== session.agent && available.includes(candidate) && !session.usageLimits?.some(item => item.agent === candidate && (!item.resetAt || item.resetAt > Date.now())));
      if (!agent || !available.includes(agent) || signal.aborted) return;
      const ref = limit.previous ?? plainProfileRef(agent);
      if (!ref) return;
      const target = agentLabel(agent);
      const current = agentLabel(session.agent);
      const reset = limit.resetAt ? ` (resets ${new Date(limit.resetAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })})` : '';
      const mode = returning ? config.usageLimitReturn : config.usageLimitMode;
      let always = false;
      if (mode !== 'auto') {
        const label = returning ? `Switch back to ${target}` : `Switch to ${target}`;
        const result = await queue.ask({ source, question: {
          ui: 'options', optionsOnly: true,
          title: returning ? `${target}'s limit has reset. Return this Session to ${target}?` : `${current} hit its usage limit${reset}. Continue this Session in ${target}?`,
          compact: { headline: `${label}?`, subhead: returning ? `${target}'s limit has reset.` : `${current} hit its usage limit${reset}.` },
          context: `${session.terminalLead ? 'Pane moves this terminal to chat first. ' : ''}${target} gets the conversation transcript. Its tools and skills may differ.`,
          choices: [
            { label, short: 'Switch', recommended: true, detail: 'Continue in a new conversation in this Session.' },
            { label: returning ? `Stay with ${current}` : 'Wait for reset', short: returning ? 'Stay' : 'Wait', detail: `Keep the current conversation in ${current}.` },
            ...returning ? [] : [{ label: ALWAYS, short: 'Always', detail: 'Switch now and at future limits in all Sessions on this computer. Keep the separate switch-back setting.' }],
          ],
        } }, signal);
        if (signal.aborted || !('answer' in result)) return;
        always = !returning && result.answer === ALWAYS;
        if (!always && result.answer !== label) return;
      }
      session = await read();
      if (signal.aborted || !eligible(session, limit, host.settings()) || !(await host.available()).includes(agent)) return;
      if (session.terminalLead) {
        const chat = await host.toChat(source.panelId);
        session = await read();
        if (session.panelIds[session.agent] !== chat || session.agent !== limit.agent || session.terminalLead) return;
      }
      if (signal.aborted || (limit.resetAt && !returning && limit.resetAt <= Date.now())) return;
      await sessions.switchProfile({ sessionId }, { ref, agent, newConversation: true, expectedRevision: session.revision }, 'user', limit);
      if (always) await host.alwaysSwitch();
    } catch (error) {
      warn(error);
      await queue.ask({ source, question: { ui: 'info', title: 'Check the Session handoff', context: error instanceof Error ? error.message : 'Open the Session and check its current agent.' } });
    } finally {
      if (!signal.aborted) await sessions.settleUsageLimit(sessionId, limit);
    }
  }

  const stop = host.sessions.watchUsageLimits(sync);
  return () => {
    stop();
    for (const task of active.values()) {
      clearTimeout(task.timer);
      task.controller.abort();
    }
    active.clear();
  };
}

const warn = console.warn.bind(console, '[Sessions] Usage limit handoff failed:');
