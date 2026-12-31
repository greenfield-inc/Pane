import { DEFAULT_PANE_CHAT_AGENT } from '../types/paneChat';
import type { OrchestrationSessionCreateInput } from '../types/orchestrationSession';
import { profileDisplayName } from '../profileAvatar';
import { filesBlocked, imagesBlocked, optionsPage, textBlocked, type FirstMessageTarget } from './firstMessageDelivery';
import { sessionChoiceInput, type SessionChoice } from './sessionChoices';

/** The rules of New Session, shared by the desktop page and the phone screen. */

export type SessionLaunch = Pick<OrchestrationSessionCreateInput, 'launchCommand' | 'customResume'>;

/**
 * Who the Session is to: the picked or remembered choice when this machine can start it, else the
 * default agent, else the first usable one. While the profiles are still being read, a remembered
 * profile shows as itself; its agent comes from the profile when the Session is created.
 */
export function chosenTo({ choices, toKey, defaultAgent, profilesLoading }: {
  choices: readonly SessionChoice[];
  toKey: string | null;
  defaultAgent: string | undefined;
  /** The profiles are being read and could start here once they are. */
  profilesLoading: boolean;
}): SessionChoice | undefined {
  const usable = (choice: SessionChoice | undefined) => choice && !choice.disabledReason ? choice : undefined;
  const picked = usable(choices.find(choice => choice.key === toKey));
  if (picked) return picked;
  if (profilesLoading && toKey?.startsWith('profile:')) {
    const ref = toKey.slice('profile:'.length);
    return { key: toKey, group: 'profiles', label: profileDisplayName(ref), detail: ref, agent: '', profileRef: ref };
  }
  return usable(choices.find(choice => choice.key === `agent:${defaultAgent ?? ''}` || (!choice.profileRef && choice.agent === defaultAgent)))
    ?? choices.find(choice => !choice.disabledReason);
}

/**
 * The launch the create sends. A profile brings its own. Settings left alone are the chosen agent's
 * defaults, which the host fills in; with a first message a default custom resume is left out, since
 * a resumed conversation can't take one. `edited` is a launch the person changed.
 */
export function sessionLaunch({ to, edited, hasMessage }: {
  to: SessionChoice | undefined;
  edited: SessionLaunch | undefined;
  hasMessage: boolean;
}): SessionLaunch {
  if (to?.profileRef) return { launchCommand: '', customResume: null };
  return edited ?? (hasMessage ? { customResume: null } : {});
}

/** Why Create can't run yet, or undefined. The draft stays as it is until it can all be delivered. */
export function createBlockedReason({ machineUnavailable, readingImages, hasImages, hasFiles = false, hasText, to, launch, target }: {
  machineUnavailable: string | undefined;
  readingImages: boolean;
  hasImages: boolean;
  /** Files other than images, which only the phone attaches here. */
  hasFiles?: boolean;
  hasText: boolean;
  to: SessionChoice | undefined;
  launch: SessionLaunch;
  target: FirstMessageTarget;
}): string | undefined {
  if (machineUnavailable) return machineUnavailable;
  if (readingImages) return 'Reading the attached images…';
  const attachments = (hasImages ? imagesBlocked(target) : undefined) ?? (hasFiles ? filesBlocked(target) : undefined);
  if (attachments) return attachments;
  if (hasText && launch.customResume && !to?.profileRef) {
    return `A Session that resumes with a custom command can't take a first message. Its resume template comes from Settings › AI Agents: change the launch command in ${optionsPage(target)}, or remove the message.`;
  }
  return hasText && !hasImages && !hasFiles ? textBlocked(target) : undefined;
}

/** The agent a choice runs, for the checks above: a profile still being read has none yet. */
export function launchAgent(to: SessionChoice | undefined, defaultAgent: string | undefined): string {
  return to?.agent || (defaultAgent ?? DEFAULT_PANE_CHAT_AGENT);
}

/**
 * The create request, without its name. `profile` is the edited Session behavior. Without an
 * `instructionMode`, as from a phone, the computer uses the one saved in its Settings.
 */
export function sessionCreateInput({ to, startPinned, goal, launch, profile, instructionMode, wslDistribution }: {
  to: SessionChoice;
  startPinned: boolean;
  goal: string;
  launch: SessionLaunch;
  profile?: OrchestrationSessionCreateInput['profile'];
  instructionMode?: OrchestrationSessionCreateInput['instructionMode'];
  wslDistribution?: string;
}): Omit<OrchestrationSessionCreateInput, 'name'> {
  const input: Omit<OrchestrationSessionCreateInput, 'name'> = {
    ...sessionChoiceInput(to),
    isPinned: startPinned,
    goal: goal.trim() || undefined,
    ...launch,
  };
  if (profile !== undefined) input.profile = profile;
  if (instructionMode !== undefined) input.instructionMode = instructionMode;
  if (wslDistribution) {
    input.runtime = 'wsl';
    input.wslDistribution = wslDistribution;
  }
  return input;
}

/** How many recent Sessions New shows. */
const RECENT_SESSIONS = 3;

/** The last few Sessions: `count`, else three. */
export function recentSessions<Session extends { archived?: boolean; updatedAt: string }>(sessions: readonly Session[], count = RECENT_SESSIONS): Session[] {
  return sessions.filter(session => !session.archived)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, count);
}
