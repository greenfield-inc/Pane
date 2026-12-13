import { CONFIGURED_AGENT_IDS } from '@shared/agents';
import type { FirstMessageTarget } from '@shared/newSession/firstMessageDelivery';
import { chosenTo, launchAgent, sessionLaunch, type SessionLaunch } from '@shared/newSession/newSession';
import { sessionChoices, type SessionChoice } from '@shared/newSession/sessionChoices';
import type { AgentFarmProfileList } from '@shared/types/agentFarmProfiles';
import type { SessionRuntimes } from '@shared/types/orchestrationSession';
import { DEFAULT_PANE_CHAT_AGENT } from '@shared/types/paneChat';
import type { RemotePwaAffordances, RemotePwaSessionAgents } from '@shared/types/remoteDaemon';

/** Older hosts do not report their agents; the host still rejects one it cannot run. */
export const ALL_AGENTS: RemotePwaSessionAgents = { agents: [...CONFIGURED_AGENT_IDS], defaultAgent: DEFAULT_PANE_CHAT_AGENT };

/** One read of the picked computer: still going, its answer, or that it has none to give. */
export type MachineRead<T> = { data: T } | 'loading' | 'unavailable';

export interface SessionMachine {
  name: string;
  agents: RemotePwaSessionAgents;
  /** `unavailable` on a computer from before profiles, or when the read failed. */
  profiles: MachineRead<AgentFarmProfileList>;
  runtimes: MachineRead<SessionRuntimes>;
  /** Profiles pinned there, which lead the profiles. Absent from a computer that doesn't say: they keep their own order. */
  pins?: readonly string[];
}

/** Whether the Session starts pinned: as the person set it here, else that computer's default, else not. */
export function startsPinned(chosen: boolean | undefined, affordances: Pick<RemotePwaAffordances, 'defaultSessionPinned'> | undefined): boolean {
  return chosen ?? affordances?.defaultSessionPinned ?? false;
}

export interface SessionOptions {
  choices: SessionChoice[];
  to: SessionChoice | undefined;
  /** Why there are no profiles to pick, or that they are still being read; null when that needs no words. */
  profilesNote: string | null;
  launch: SessionLaunch;
  target: FirstMessageTarget;
}

/**
 * What New Session offers on the picked computer, by the desktop page's rules. A computer too old to
 * list profiles, or with them off, offers its agents only. `toKey` outlives a change of computer: a
 * profile the new one doesn't have gives way to that computer's default agent there, and comes back
 * with the first computer.
 */
export function sessionOptions({ machine, toKey, wslDistribution, launchCommand, hasMessage }: {
  machine: SessionMachine;
  toKey: string | null;
  wslDistribution: string;
  /** The launch command the person typed or picked; null leaves the agent's default. */
  launchCommand: string | null;
  hasMessage: boolean;
}): SessionOptions {
  const { agents, profiles, runtimes, pins } = machine;
  const wsl = wslDistribution !== '';
  const runtimesRead: FirstMessageTarget['runtimes'] = runtimes === 'loading' ? null : runtimes === 'unavailable' ? {} : runtimes.data;
  const list = typeof profiles === 'object' ? profiles.data : undefined;
  const profilesUnavailable = wsl ? 'Profiles run in chat tabs, which don\'t run in WSL. Set Run agent in to Windows in Session options to start one.'
    : runtimesRead?.chatTabs === false ? `Profiles run in chat tabs, which are off. Turn on Chat tabs in Settings › AI & Agents on ${machine.name} to start one.`
      : undefined;
  const choices = sessionChoices({ agents: agents.agents, profiles: list?.profiles ?? [], profilesUnavailable, pins });
  const to = chosenTo({ choices, toKey, defaultAgent: agents.defaultAgent, profilesLoading: profiles === 'loading' && !profilesUnavailable });
  // The phone can't read the host's Settings, so a command of its own has no resume template.
  const edited = launchCommand === null ? undefined : { launchCommand, customResume: null };
  const launch = sessionLaunch({ to, edited, hasMessage });
  return {
    choices, to, launch,
    profilesNote: profiles === 'loading' ? `Reading ${machine.name}'s profiles…`
      : list?.error && !choices.some(choice => choice.group === 'profiles') ? `${machine.name}: ${list.error}`
        : null,
    target: {
      here: false, imagesAnywhere: true, machineName: machine.name, runtimes: runtimesRead, chatTabsHere: false, wsl,
      agent: launchAgent(to, agents.defaultAgent), profile: !!to?.profileRef, launchCommand: launch.launchCommand ?? '', customResume: null,
    },
  };
}
