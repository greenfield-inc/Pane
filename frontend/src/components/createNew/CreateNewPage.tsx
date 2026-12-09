import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, ChevronDown, ChevronLeft, FileImage, Folder, Loader2, Monitor, Plus, SlidersHorizontal, X } from 'lucide-react';
import { CONFIGURED_AGENT_IDS, agentConfig, agentLabel, isConfiguredAgent } from '../../../../shared/agents';
import { plainProfileAgent } from '../../../../shared/agentProfiles';
import type { AgentFarmProfileList } from '../../../../shared/types/agentFarmProfiles';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { nextOrchestrationSessionName, type OrchestrationSessionCreateInput, type SessionRuntimes } from '../../../../shared/types/orchestrationSession';
import type { ProjectEnvironment } from '../../../../shared/types/panels';
import { DEFAULT_SESSION_PROFILE } from '../../../../shared/types/sessionProfile';
import { DEFAULT_PANE_CHAT_AGENT, newSessionFirstMessagePrompt } from '../../../../shared/types/paneChat';
import { useMachineStates } from '../../hooks/useMachineStates';
import { useConfigStore } from '../../stores/configStore';
import { useNavigationStore } from '../../stores/navigationStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useErrorStore } from '../../stores/errorStore';
import { coverWorkspace } from '../../stores/hotkeyStore';
import { leaveApprovalsFor } from '../approvals/approvalsNavigation';
import type { AppConfig } from '../../types/config';
import type { CreateSessionRequest } from '../../types/session';
import { visibleAgentPresets } from '../../utils/agentPresets';
import { cn } from '../../utils/cn';
import type { MachineOs } from '../../utils/machineList';
import { rememberOnMachine } from '../../utils/machineRowActions';
import {
  createPaneOn,
  createSessionOn,
  newMachines,
  readBranches,
  readProfiles,
  readRepositories,
  readRuntimes,
  readSessionNames,
  rememberNewMachine,
  startingNewMachineId,
  type NewMachine,
  type RepositoryOption,
} from '../../utils/newOnMachine';
import { openAfterSwitch, openCreatedSession } from '../../utils/openAfterSwitch';
import { modelDisplayName, sessionChoiceInput, sessionChoices, type SessionChoice } from '../../utils/sessionChoices';
import { formatTimeAgo } from '../../utils/timestampUtils';
import { PortalContainerProvider } from '../../contexts/PortalContainerContext';
import { ProfileAvatar } from '../profiles/ProfileAvatar';
import { useMainAreaHost } from './mainAreaHostStore';
import { profileDisplayName } from '../../utils/profileAvatar';
import { defaultLaunch } from '../CreateOrchestrationSessionDialog';
import { rememberedLaunchDefaults, settingsResume } from './sessionResume';
import { CreatePaneForm, type CreatePaneFooterState } from '../CreateSessionDialog';
import type { NewDialogProps } from '../NewDialog';
import { SessionLaunchFields } from '../SessionLaunchFields';
import { openPaneTarget } from '../terminal/openPaneLink';
import { Button } from '../ui/Button';
import { Input, Textarea } from '../ui/Input';
import { Toggle } from '../ui/Toggle';
import {
  ATTACHABLE_IMAGE_TYPES,
  formatSize,
  isAttachableImage,
  readImageAttachment,
  rememberMode,
  rememberTo,
  rememberedMode,
  rememberedTo,
  type CreateNewMode,
  type ImageAttachment,
} from './createNewMemory';
import { ToField } from './ToField';
import { imagesBlocked, opensInChat, textBlocked, type FirstMessageTarget } from './firstMessageDelivery';
import { changePick, pickerControls, rememberedModelPick, rememberModelPick, type ModelPick } from './sessionModel';
import { ChatModelMenu } from '../chatTab/ChatComposerControls';
import type { AgentModelChoices } from '../../../../shared/types/chatTab';
import { MAX_IMAGE_BYTES } from '../chatTab/chatAttachments';
import { addDraftAttachment } from '../chatTab/chatDrafts';
import { chatTabViewer } from '../../../../shared/chatTabViewer';
import { usePinnedProfiles } from '../profiles/profilePins';

const ENVIRONMENT_BY_OS = { macOS: 'macos', Windows: 'windows', Linux: 'linux' } satisfies Record<MachineOs, ProjectEnvironment>;

/** The agents a Session can run on that machine: every one in WSL, else those its OS offers. */
function availableAgents(environment: ProjectEnvironment | undefined, wsl: boolean): string[] {
  if (wsl) return [...CONFIGURED_AGENT_IDS];
  const visible = new Set(visibleAgentPresets(environment).map(preset => preset.id));
  return CONFIGURED_AGENT_IDS.filter(id => visible.has(id));
}

type ProfilesRead = { machineId: string; list?: AgentFarmProfileList; error?: string };

/** The machine's Agent Farm profiles, read when Run on picks it; another machine's over its connection. */
function useMachineProfiles(machine: NewMachine | undefined): ProfilesRead | null {
  const [read, setRead] = useState<ProfilesRead | null>(null);
  const machineId = machine?.id;
  const machineName = machine?.name;
  const current = machine?.current;
  useEffect(() => {
    if (!machineId || !machineName) return;
    let live = true;
    setRead({ machineId });
    const request = current
      ? window.electronAPI?.chatTab?.profiles?.() ?? Promise.resolve<AgentFarmProfileList>({ profiles: [] })
      : readProfiles({ id: machineId, name: machineName });
    request.then(
      list => { if (live) setRead({ machineId, list }); },
      (cause: unknown) => { if (live) setRead({ machineId, error: cause instanceof Error ? cause.message : `Pane could not read ${machineName}'s profiles.` }); },
    );
    return () => { live = false; };
  }, [machineId, machineName, current]);
  return read?.machineId === machineId ? read : null;
}

/**
 * The Run on machine's runtimes: its WSL distributions, which More options offers as Run agent in,
 * and how its Sessions take a first message. null while being read; `{ distributions: [] }` when
 * the machine couldn't say.
 */
function useMachineRuntimes(machine: NewMachine | undefined): SessionRuntimes | null {
  const [read, setRead] = useState<{ machineId: string; runtimes: SessionRuntimes } | null>(null);
  const machineId = machine?.id;
  const machineName = machine?.name;
  const current = machine?.current;
  useEffect(() => {
    if (!machineId || !machineName) return;
    let live = true;
    const request = current
      ? window.electronAPI?.orchestrationSessions?.runtimes?.() ?? Promise.resolve({ success: true, data: { distributions: [] } })
      : readRuntimes({ id: machineId, name: machineName });
    request.then(
      result => { if (live) setRead({ machineId, runtimes: result.success && result.data ? result.data : { distributions: [] } }); },
      () => { if (live) setRead({ machineId, runtimes: { distributions: [] } }); },
    );
    return () => { live = false; };
  }, [machineId, machineName, current]);
  return read && read.machineId === machineId ? read.runtimes : null;
}

/**
 * The model and effort choices this computer's chats last offered for `agent` (T-203), which New
 * Session's model menu offers; null until read, or when no chat with that agent has run here yet.
 */
function useAgentModelChoices(agent: string | undefined): AgentModelChoices | null {
  const [read, setRead] = useState<{ agent: string; choices: AgentModelChoices | null } | null>(null);
  useEffect(() => {
    const ask = window.electronAPI?.chatTab?.modelChoices;
    if (!agent || !ask) return;
    let live = true;
    ask(agent).then(choices => { if (live) setRead({ agent, choices: choices ?? null }); }, () => { if (live) setRead({ agent, choices: null }); });
    return () => { live = false; };
  }, [agent]);
  return read && read.agent === agent ? read.choices : null;
}

/** Opens the first new Pane once it is listed; one still being set up opens itself when it arrives. */
async function openCreatedPane(createdIds: readonly string[]): Promise<void> {
  const { sessions } = useSessionStore.getState();
  const paneId = createdIds.find(id => sessions.some(session => session.id === id && !session.archived));
  if (paneId) await openPaneTarget({ paneId });
  else useNavigationStore.getState().navigateToSessions();
}

/** The old Create Session dialog's settings, now behind More options. */
interface SessionSettings {
  goal: string;
  startPinned: boolean;
  launchCommand: string;
  profile: string;
  /** Run agent in: a WSL distribution of the machine it was picked on; another machine runs natively. */
  wsl: { machineId: string; distribution: string } | null;
}

function initialSettings(config: AppConfig | null): SessionSettings {
  return {
    goal: '',
    startPinned: config?.defaultSessionPinned ?? false,
    launchCommand: defaultLaunch(config, config?.defaultOrchestratorAgent ?? DEFAULT_PANE_CHAT_AGENT).launchCommand,
    profile: config?.defaultSessionProfile ?? DEFAULT_SESSION_PROFILE,
    wsl: null,
  };
}

const SCREEN_TITLES = { session: { main: 'New Session', options: 'Session options' }, pane: { main: 'New Pane', options: 'Pane options' } } as const;
const CREATE_LABELS = { session: 'Create session', pane: 'Create pane' } satisfies Record<CreateNewMode, string>;
const MODE_LABELS = { session: 'Session', pane: 'Pane' } satisfies Record<CreateNewMode, string>;
/** The main screen's heading: a greeting rather than a form title (round 6 polish). */
const MAIN_GREETINGS = { session: 'What should we work on?', pane: 'Start a new Pane' } satisfies Record<CreateNewMode, string>;

/** The composer's ring while you type the message. */
const COMPOSER_TYPING_RING = 'has-[:is(input[type=text],textarea):focus]:ring-2 has-[:is(input[type=text],textarea):focus]:ring-[color:color-mix(in_srgb,var(--color-interactive-primary)_45%,transparent)]';
/** A select in Pane's current control style (as on main), until the theme design pass (T-160). */
const CONTROL_SELECT = 'h-8 min-w-0 max-w-[16rem] rounded-md border border-border-primary bg-bg-primary pl-2 pr-7 text-sm text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive';
/** The soft surface the composer and its cards sit on: a large radius and a shadow instead of a border. */
const SOFT_SURFACE = 'rounded-[20px] bg-surface-primary shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_28px_rgba(0,0,0,0.07)] ring-1 ring-border-secondary';

/** How many recent Sessions the page shows under the composer. */
const RECENT_SESSIONS = 3;

/** Sidebar rows (by `data-sidebar-key`) that open something in the main area, so leave the page. */
const SIDEBAR_DESTINATION = /^(session-|pane-|machine-session-|machine-pane-|profile:|(profiles|todos|autopilot|loops|approvals|mission-control)$)/;

/**
 * The New Session page (T-63 round 6, behind the Profiles switch): a page in the main area, not a
 * dialog. To → message, sent with Enter or the composer's round arrow; Run on sits under it (build 17).
 * With no name, Pane names the Session from its first message; More options holds an optional Name
 * (build 18), whether to create a Session or a Pane (remembered) and every setting the old dialogs had. No hotkey hints and no Session/Pane toggle on the main screen; Esc
 * leaves the page.
 */
export function CreateNewPage(props: NewDialogProps) {
  const host = useMainAreaHost(state => state.host);
  // What the page covers can't take focus or clicks meanwhile: a chat that loads underneath would
  // otherwise take focus from To, as the dialog's focus trap used to prevent. Each covered view is
  // also its own stacking context, so nothing in it (a Session's approval column is z-30) paints over
  // the page (QA #1809, build 17). A view that mounts underneath later (leaving Approvals swaps the
  // main view) is covered too.
  useEffect(() => {
    const parent = host?.parentElement;
    if (!host || !parent) return;
    const covered = new Map<HTMLElement, string>();
    const cover = () => {
      for (const element of parent.children) {
        if (element === host || !(element instanceof HTMLElement) || element.hasAttribute('inert')) continue;
        covered.set(element, element.style.isolation);
        element.setAttribute('inert', '');
        element.style.isolation = 'isolate';
      }
    };
    cover();
    const observer = new MutationObserver(cover);
    observer.observe(parent, { childList: true });
    return () => {
      observer.disconnect();
      covered.forEach((isolation, element) => {
        element.removeAttribute('inert');
        element.style.isolation = isolation;
      });
    };
  }, [host]);
  // Inert stops clicks, not shortcuts: the covered Pane's tab and terminal commands wait too (#1809 F-7).
  useEffect(() => coverWorkspace(), []);
  // The main area's host is there from the first commit; until then there's nowhere to draw.
  return host ? createPortal(<CreateNewPageContent {...props} />, host) : null;
}

function CreateNewPageContent({ projects, defaultProjectId, machines: entries, onSwitchMachine, onClose, initialMode, fromProject }: NewDialogProps) {
  const formId = useId();
  const nameId = useId();
  const messageId = useId();
  const toRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const config = useConfigStore(state => state.config);
  const updateConfig = useConfigStore(state => state.updateConfig);
  const [mode, setMode] = useState<CreateNewMode>(() => initialMode ?? rememberedMode());
  const [screen, setScreen] = useState<'main' | 'options'>('main');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  // Already open, the + beside Sessions switches the page to a Session and keeps the draft.
  useEffect(() => {
    if (!initialMode) return;
    setMode(initialMode);
    setScreen('main');
  }, [initialMode]);
  // Open with To first (a Pane's own fields take focus themselves). With no field to take it, the
  // page itself does, so Esc still reaches it (#1809 F-5).
  const pageRef = useRef<HTMLDivElement>(null);
  // Opened from a maximized sidebar, the page can take focus only once the main area is back (QA #1809 F-6).
  const sidebarMaximized = useNavigationStore(state => state.maximizedRegion === 'sidebar');
  useEffect(() => {
    if (sidebarMaximized || document.activeElement?.closest('[data-testid="create-new-page"]')) return;
    if (mode === 'session' && screen === 'main') toRef.current?.focus();
    else pageRef.current?.focus({ preventScroll: true });
  }, [mode, screen, sidebarMaximized]);
  // The Sidebar hands a new onClose each render; the subscription below keeps the latest.
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  // A create runs past the page: it may finish after you left, or after New was opened again (#1809 F-1).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const creating = useRef(false);
  // Read by the window's Esc, which outlives a render.
  const escapeBlocked = useRef(false);
  useEffect(() => { escapeBlocked.current = busy || branchDropdownOpen; }, [busy, branchDropdownOpen]);

  // The page covers whatever the main area showed; going anywhere else from the sidebar leaves it.
  useEffect(() => {
    const where = () => {
      const navigation = useNavigationStore.getState();
      return [navigation.activeView, navigation.activeProjectId, useSessionStore.getState().activeSessionId, useOrchestrationSessionStore.getState().selectedSessionId].join('|');
    };
    let opened = where();
    // New leaves Approvals, as going anywhere else does, rather than opening beside its queue (T-63
    // build 17, item 1). The page stays while the view and Pane Approvals was opened from come back.
    let leavingApprovals = useNavigationStore.getState().activeView === 'notify';
    let live = true;
    if (leavingApprovals) {
      void leaveApprovalsFor({ restorePlace: false }).catch(() => undefined).finally(() => {
        leavingApprovals = false;
        if (!live) return;
        opened = where();
        // The view that came back may have taken focus as it mounted, before it was covered.
        if (!document.activeElement?.closest('[data-testid="create-new-page"]')) (toRef.current ?? pageRef.current)?.focus({ preventScroll: true });
      });
    }
    // A create selects the Session it made; the page stays until that create has finished with it.
    const leaveOnMove = () => {
      if (creating.current || leavingApprovals) { opened = where(); return; }
      if (where() !== opened) closeRef.current();
    };
    const unsubscribe = [useNavigationStore.subscribe(leaveOnMove), useSessionStore.subscribe(leaveOnMove), useOrchestrationSessionStore.subscribe(leaveOnMove)];
    return () => {
      live = false;
      unsubscribe.forEach(stop => stop());
    };
  }, []);
  // A sidebar row for what's already shown changes nothing above, so its click leaves the page too
  // (QA #1809: the selected Session's own row). Rows that only expand, and New and Search, don't.
  // Home and the compact rail's destinations carry data-sidebar-destination (#1809 F-4).
  useEffect(() => {
    const leaveOnRow = (event: MouseEvent) => {
      const row = event.target instanceof Element ? event.target.closest('[data-focus-region="sidebar"] :is([data-sidebar-key], [data-sidebar-destination])') : null;
      if (row && (row.hasAttribute('data-sidebar-destination') || SIDEBAR_DESTINATION.test(row.getAttribute('data-sidebar-key') ?? ''))) closeRef.current();
    };
    document.addEventListener('click', leaveOnRow);
    return () => document.removeEventListener('click', leaveOnRow);
  }, []);
  // Esc with focus in the sidebar (or nowhere) leaves the page too, unless a field, menu or dialog
  // takes it. It's read before the sidebar's own Esc, which would move focus into the covered main
  // area; the page's own Esc is handled on the page (#1809 F-5).
  useEffect(() => {
    const leaveOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || escapeBlocked.current) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target && target !== document.body && !target.closest('[data-focus-region="sidebar"]')) return;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', leaveOnEscape, true);
    return () => window.removeEventListener('keydown', leaveOnEscape, true);
  }, []);

  // Run on: the machine you created on last, while it can take a create; else this computer.
  const states = useMachineStates();
  const currentId = entries.find(entry => entry.active)?.id ?? LOCAL_MACHINE_ID;
  const machines = useMemo(() => newMachines(states ?? [], entries, currentId), [states, entries, currentId]);
  // A project's + opens on this computer, where that project is.
  const [pickedId, setPickedId] = useState<string | null>(() => fromProject ? currentId : null);
  // The draft stays on the machine it was shown with: once the list is known, the default is fixed,
  // and a machine that drops offline holds Create until it is back or another is picked (F-1).
  const startingId = startingNewMachineId(machines);
  useEffect(() => {
    if (pickedId === null && states !== null && startingId) setPickedId(startingId);
  }, [pickedId, states, startingId]);
  const machine = machines.find(candidate => candidate.id === (pickedId ?? startingId));
  const machineUnavailable = machine && !machine.current && machine.status !== 'online'
    ? `${machine.name} is ${machine.status === 'connecting' ? 'reconnecting' : 'offline'}. Create waits for it, or pick another machine in Run on.`
    : undefined;
  const orderedMachines = [...machines.filter(candidate => candidate.current), ...machines.filter(candidate => !candidate.current)];
  const onOtherMachine = machine !== undefined && !machine.current;

  // Session: To, message and images; More options holds the name and the old dialog's settings.
  const [settings, setSettings] = useState<SessionSettings>(() => initialSettings(config));
  const launchEdited = useRef(false);
  const runtimes = useMachineRuntimes(machine);
  const distributions = runtimes?.distributions ?? [];
  // A distribution picked on another machine, or one this machine no longer lists, runs natively.
  const wslDistribution = settings.wsl && settings.wsl.machineId === machine?.id && distributions.includes(settings.wsl.distribution) ? settings.wsl.distribution : '';
  const wsl = !!wslDistribution;
  const profilesRead = useMachineProfiles(machine);
  const environment = machine && !machine.current && machine.os ? ENVIRONMENT_BY_OS[machine.os] : undefined;
  const profilesUnavailable = wsl ? 'Profiles run in chat tabs, which don\'t run in WSL. Set Run in to Windows in More options to start one.'
    : !onOtherMachine && config && config.chatTabsEnabled !== true ? 'Profiles run in chat tabs, which are off. Turn on Chat tabs in Settings › AI & Agents to start one.'
      : undefined;
  // Profiles pinned in the Profiles tab lead To (T-63, build-6 feedback item 2).
  const pins = usePinnedProfiles();
  const choices = useMemo(() => sessionChoices({
    agents: availableAgents(environment, wsl),
    profiles: profilesRead?.list?.profiles ?? [],
    profilesUnavailable,
    pins,
  }), [environment, wsl, profilesRead, profilesUnavailable, pins]);
  const [toKey, setToKey] = useState<string | null>(() => rememberedTo());
  const startKey = `agent:${config?.defaultOrchestratorAgent ?? ''}`;
  const usable = (choice: SessionChoice | undefined) => choice && !choice.disabledReason ? choice : undefined;
  // While the profiles are still being read, a remembered profile shows as itself rather than
  // Claude; its agent comes from the profile when the Session is created.
  const profilesLoading = profilesRead === null || (!profilesRead.list && !profilesRead.error);
  const rememberedProfile: SessionChoice | undefined = profilesLoading && toKey?.startsWith('profile:') && !profilesUnavailable
    ? { key: toKey, group: 'profiles' as const, label: profileDisplayName(toKey.slice('profile:'.length)), detail: toKey.slice('profile:'.length), agent: '', profileRef: toKey.slice('profile:'.length) }
    : undefined;
  const to = usable(choices.find(choice => choice.key === toKey))
    ?? rememberedProfile
    ?? usable(choices.find(choice => choice.key === startKey || (!choice.profileRef && choice.agent === config?.defaultOrchestratorAgent)))
    ?? choices.find(choice => !choice.disabledReason);
  const profilesStatus = profilesRead === null || (!profilesRead.list && !profilesRead.error) ? `Reading ${machine?.current ? 'this computer' : machine?.name ?? 'the machine'}'s profiles…`
    : profilesRead.error ? `Profiles unavailable: ${profilesRead.error}`
      : profilesRead.list?.error && !choices.some(choice => choice.group === 'profiles') ? profilesRead.list.error
        : null;
  // Model: a profile decides its own, so only plain Claude or Codex shows one (T-63 build 17, item 2).
  const shownModel = to && !to.profileRef ? agentConfig(to.agent)?.chat?.profileModel : undefined;
  // The last few Sessions, under the composer; one that belongs to a to-do is shown with it, not here.
  const sessionList = useOrchestrationSessionStore(state => state.sessions);
  const recentSessions = useMemo(() => sessionList
    .filter(session => !session.archived && session.todoNumber === undefined)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, RECENT_SESSIONS), [sessionList]);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [readingImages, setReadingImages] = useState(0);
  const [dragging, setDragging] = useState(false);

  // The launch the create sends (F-5). A profile brings its own. Settings left alone are the chosen
  // agent's defaults, which main fills in; with a first message, a default custom resume is left
  // out, since a resumed conversation can't take one. An edited launch command takes its resume
  // template from Settings, as Create New has no resume options (build 8).
  const agent = to?.agent || (config?.defaultOrchestratorAgent ?? DEFAULT_PANE_CHAT_AGENT);
  const shownLaunch = { launchCommand: launchEdited.current ? settings.launchCommand : defaultLaunch(config, isConfiguredAgent(agent) ? agent : DEFAULT_PANE_CHAT_AGENT).launchCommand };
  const text = message.trim();
  const launch: Pick<OrchestrationSessionCreateInput, 'launchCommand' | 'customResume'> = to?.profileRef ? { launchCommand: '', customResume: null }
    : launchEdited.current ? { launchCommand: settings.launchCommand, customResume: settingsResume(config, settings.launchCommand) }
      : text || images.length > 0 ? { customResume: null } : {};
  const deliveryTarget: FirstMessageTarget = {
    here: !onOtherMachine, machineName: machine?.name ?? 'the machine', runtimes, chatTabsHere: config?.chatTabsEnabled === true, wsl, agent,
    profile: !!to?.profileRef, launchCommand: launch.launchCommand ?? shownLaunch.launchCommand, customResume: launch.customResume ?? null,
  };
  // Model (T-203): plain Claude or Codex starting in a chat on this computer picks from the model and
  // effort choices its chats offer, with the chat's own menu; a pick is remembered per agent. Elsewhere,
  // or in a terminal, the model shows as text. A profile sets its own model (D-511, D-514).
  const modelChoices = useAgentModelChoices(to && !to.profileRef && !onOtherMachine ? agent : undefined);
  const [modelPick, setModelPick] = useState<{ agent: string; pick: ModelPick } | null>(null);
  const pickedModel = modelPick?.agent === agent ? modelPick.pick : rememberedModelPick(agent);
  const modelControls = to && !to.profileRef && !onOtherMachine && modelChoices && opensInChat(deliveryTarget)
    ? pickerControls(modelChoices, pickedModel, shownModel) : undefined;
  // Images go with the first message through the new Session's chat; text rides on the create.
  const attachBlocked = imagesBlocked(deliveryTarget);
  const createBlocked = machineUnavailable
    ?? (readingImages > 0 ? 'Reading the attached images…' : undefined)
    ?? (images.length > 0 ? attachBlocked : undefined)
    ?? (text && launch.customResume && !to?.profileRef ? 'A Session that resumes with a custom command can\'t take a first message. Its resume template comes from Settings › AI Agents: change the launch command in More options, or remove the message.' : undefined)
    ?? (text && images.length === 0 ? textBlocked(deliveryTarget) : undefined);

  // Pane: a project on the Run on machine, then CreatePaneForm's own fields.
  const [chosenRepository, setChosenRepository] = useState<{ machineId: string; id: number; name: string } | null>(null);
  const [otherRepositories, setOtherRepositories] = useState<{ machineId: string; list?: RepositoryOption[]; error?: string } | null>(null);
  const machineId = machine?.id;
  const machineName = machine?.name;
  useEffect(() => {
    if (mode !== 'pane' || !onOtherMachine || !machineId || !machineName) return;
    let live = true;
    setOtherRepositories({ machineId });
    readRepositories({ id: machineId, name: machineName }).then(
      list => { if (live) setOtherRepositories({ machineId, list }); },
      (cause: unknown) => { if (live) setOtherRepositories({ machineId, error: cause instanceof Error ? cause.message : `Could not read ${machineName}'s repositories.` }); },
    );
    return () => { live = false; };
  }, [mode, onOtherMachine, machineId, machineName]);
  const switchEntry = entries.find(entry => entry.id === machineId);
  const switchTo = switchEntry ? () => onSwitchMachine(switchEntry) : null;
  const otherMachine = useMemo(() => onOtherMachine && machineId && machineName ? {
    listBranches: (projectId: number) => readBranches({ id: machineId, name: machineName }, projectId),
    create: async (request: CreateSessionRequest) => {
      const { reply, createdIds, stop } = await createPaneOn({ id: machineId }, request);
      if (reply.success) {
        rememberNewMachine(machineId);
        const entry = entries.find(candidate => candidate.id === machineId);
        void openAfterSwitch(machineName, entry ? () => onSwitchMachine(entry) : null, () => openCreatedPane(createdIds)).finally(stop);
      }
      return reply;
    },
  } : undefined, [onOtherMachine, machineId, machineName, entries, onSwitchMachine]);
  const repositories: RepositoryOption[] | undefined = !onOtherMachine ? projects
    : otherRepositories?.machineId === machineId ? otherRepositories?.list : undefined;
  const repository = repositories && (
    (chosenRepository?.machineId === machineId ? repositories.find(item => item.id === chosenRepository?.id) : undefined)
    ?? (chosenRepository ? repositories.find(item => item.name === chosenRepository.name) : undefined)
    ?? (!onOtherMachine ? repositories.find(item => item.id === defaultProjectId) : undefined)
    ?? repositories[0]);
  const repositoriesError = otherRepositories?.machineId === machineId ? otherRepositories?.error : undefined;

  const addImages = async (files: readonly File[]) => {
    if (attachBlocked) { setError(attachBlocked); return; }
    const refused = files.filter(file => !isAttachableImage(file));
    // The chat's own limit, checked before anything is read.
    const tooLarge = files.filter(file => isAttachableImage(file) && file.size > MAX_IMAGE_BYTES);
    const accepted = files.filter(file => isAttachableImage(file) && file.size <= MAX_IMAGE_BYTES);
    const reasons = [
      refused.length ? `${refused.map(file => file.name).join(', ')} ${refused.length === 1 ? 'isn\'t' : 'aren\'t'} attached: a Session's first message takes PNG, JPEG, WebP or GIF images.` : '',
      tooLarge.length ? `${tooLarge.map(file => file.name).join(', ')} ${tooLarge.length === 1 ? 'isn\'t' : 'aren\'t'} attached: larger than ${formatSize(MAX_IMAGE_BYTES)}, the most a chat sends as an image. Attach ${tooLarge.length === 1 ? 'it' : 'them'} in the Session's chat, which sends a larger file as a file.` : '',
    ].filter(Boolean);
    if (accepted.length === 0) { setError(reasons.length ? reasons.join(' ') : null); return; }
    // Create waits for these reads, so nothing is left out of the first message (F-2).
    setReadingImages(count => count + 1);
    try {
      const read = await Promise.all(accepted.map(readImageAttachment));
      setImages(current => [...current, ...read]);
      setError(reasons.length ? reasons.join(' ') : null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'An image could not be read. Attach it again.');
    } finally {
      setReadingImages(count => count - 1);
    }
  };

  const createSession = async () => {
    if (busy || !machine) return;
    if (!to) { setError('Pick who the Session is to: an agent or a profile.'); toRef.current?.focus(); return; }
    // The draft stays as it is until it can all be delivered (F-1, F-2, F-4).
    if (createBlocked) { setError(createBlocked); return; }
    setBusy(true);
    creating.current = true;
    setError(null);
    const typedName = name.trim();
    const sendImages = images.length > 0;
    const input: Omit<OrchestrationSessionCreateInput, 'name'> = {
      ...sessionChoiceInput(to),
      isPinned: settings.startPinned,
      goal: settings.goal.trim() || undefined,
      ...launch,
      profile: settings.profile,
    };
    if (wsl) {
      input.runtime = 'wsl';
      input.wslDistribution = wslDistribution;
    }
    // What the model label shows is what the Session starts on (#1990 review): the pick, or with none the
    // label's own default. A choice the agent no longer offers is left out when its chat starts (ifOffered).
    const pick = modelControls ? { model: modelControls.model?.currentValue, effort: modelControls.effort?.currentValue } : undefined;
    if (pick && isConfiguredAgent(agent)) input.initialChoices = { agent, ...(pick.model && { model: pick.model }), ...(pick.effort && { effort: pick.effort }) };
    // A message with images goes through the chat once it's open; text alone rides with the create.
    const opening = sendImages ? undefined : newSessionFirstMessagePrompt(text);
    if (opening) input.openingPrompt = opening;
    try {
      if (onOtherMachine) {
        const sessionName = typedName || nextOrchestrationSessionName(await readSessionNames(machine));
        const sessionId = await createSessionOn(machine, { ...input, name: sessionName, nameFromFirstMessage: !typedName });
        rememberNewMachine(machine.id);
        rememberTo(to.key);
        await rememberOnMachine(machine.id, { kind: 'session', id: sessionId, name: sessionName }).catch(() => undefined);
        // Left meanwhile: you went elsewhere, and New may be open again with another draft.
        if (!mounted.current) return;
        onClose();
        void openAfterSwitch(machine.name, switchTo, () => openCreatedSession(sessionId));
        return;
      }
      if (!window.electronAPI?.orchestrationSessions) throw new Error('This host does not support Sessions.');
      const store = useOrchestrationSessionStore.getState();
      await store.load();
      const sessionName = typedName || nextOrchestrationSessionName(useOrchestrationSessionStore.getState().sessions);
      const view = await store.create({ ...input, name: sessionName, nameFromFirstMessage: !typedName });
      rememberNewMachine(machine.id);
      rememberTo(to.key);
      // Remembered only once someone has picked, so an unpicked label keeps following the agent's own model.
      if (pick && pickedModel) rememberModelPick(agent, pick);
      // As the old dialog did: an agent picked on its own, and launch settings you changed, become the defaults.
      const defaults: Partial<AppConfig> = {};
      if (!to.profileRef && input.agent && config?.defaultOrchestratorAgent !== input.agent) defaults.defaultOrchestratorAgent = input.agent;
      // The command and the template it started with are saved together (#1762 F-1).
      const launch = launchEdited.current ? rememberedLaunchDefaults(config, settings.launchCommand, input.customResume ?? null) : null;
      if (launch) Object.assign(defaults, launch);
      if (Object.keys(defaults).length > 0) void updateConfig(defaults).catch(() => undefined);
      if (sendImages) {
        const chat = window.electronAPI.chatTab;
        try {
          if (view.panel.type !== 'chat') throw new Error('the Session started in a terminal, which takes no images');
          await chat.send(view.panel.id, { operationId: crypto.randomUUID(), text, images: images.map(image => ({ mimeType: image.mimeType, data: image.data })) });
        } catch (cause) {
          // The draft isn't lost: in a chat it waits, unsent, in the Session's composer.
          const kept = view.panel.type === 'chat';
          if (kept) {
            chatTabViewer(chat, view.panel.id).setDraft(text);
            await Promise.all(images.map(image => addDraftAttachment(chat, view.panel.id, image.file))).catch(() => undefined);
          }
          useErrorStore.getState().showError({
            title: 'Session created; first message not sent',
            error: `The Session was created, but its first message wasn't sent: ${cause instanceof Error ? cause.message : 'Pane did not say why'}. ${kept ? 'It is waiting, unsent, in the Session\'s chat: send it from there.' : `Send it from the Session: ${text || 'your images'}`}`,
          });
        }
      }
      // Left meanwhile: you went elsewhere, and New may be open again with another draft.
      if (!mounted.current) return;
      void useSessionStore.getState().setActiveSession(null);
      useNavigationStore.getState().navigateToPaneChat();
      onClose();
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : 'Pane could not create the Session and gave no reason. Try again.';
      creating.current = false;
      // The page is gone, so its error line is too: say it where you are.
      if (!mounted.current) { useErrorStore.getState().showError({ title: 'Session not created', error: reason }); return; }
      setError(reason);
      setBusy(false);
    }
  };

  const title = SCREEN_TITLES[mode][screen];
  // The main screen greets; the options screen has Back and its title. Esc, Close or the sidebar leaves the page.
  const header = screen === 'main' ? (
    <h1 className="mb-8 truncate text-center text-[30px] font-medium leading-tight tracking-[-0.015em] text-text-primary">{MAIN_GREETINGS[mode]}</h1>
  ) : (
    <div className="mb-6 flex items-center gap-2">
      <button type="button" onClick={() => setScreen('main')} aria-label="Back" disabled={busy}
        className="-ml-2 inline-flex h-8 w-8 items-center justify-center rounded-md text-text-tertiary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
        <ChevronLeft className="h-5 w-5" />
      </button>
      <h1 className="min-w-0 flex-1 truncate text-[24px] font-medium leading-tight tracking-[-0.01em] text-text-primary">{title}</h1>
    </div>
  );
  const closeButton = (
    <button type="button" aria-label="Close" title="Close (Esc)" onClick={onClose} disabled={busy}
      className="absolute right-4 top-4 z-10 inline-flex h-8 w-8 items-center justify-center rounded text-text-tertiary transition-colors hover:bg-surface-hover hover:text-text-secondary disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
      <X className="h-[18px] w-[18px]" aria-hidden="true" />
    </button>
  );

  // Run on, as a quiet text chip under the composer (like Claude's "Project or folder"); Enter on it creates the Session.
  const runOn = (
    <label className="relative inline-flex h-8 min-w-0 items-center rounded-lg text-[13px] text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-interactive">
      <Monitor className="pointer-events-none absolute left-2 h-3.5 w-3.5" aria-hidden="true" />
      <select
        aria-label="Run on"
        title="Run on"
        data-testid="create-new-run-on"
        value={machine?.id ?? ''}
        disabled={busy}
        onChange={event => { setPickedId(event.target.value); setError(null); }}
        onKeyDown={event => { if (event.key === 'Enter' && mode === 'session' && screen === 'main') { event.preventDefault(); void createSession(); } }}
        className="h-full min-w-0 max-w-[18rem] cursor-pointer appearance-none truncate rounded-lg border-0 bg-transparent pl-7 pr-7 text-[13px] text-inherit focus:outline-none"
      >
        {orderedMachines.map(candidate => {
          const note = candidate.current ? ' (this computer)' : candidate.status === 'offline' ? ' (offline)' : candidate.status === 'connecting' ? ' (connecting)' : '';
          return <option key={candidate.id} value={candidate.id} disabled={!candidate.current && candidate.status !== 'online'}>{candidate.name}{note}</option>;
        })}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 h-3.5 w-3.5" aria-hidden="true" />
    </label>
  );

  // Create a Pane: Pane's primary button. A Session sends from the composer's round arrow instead.
  const createPaneButton = (submit: { type: 'button'; onClick: () => void } | { type: 'submit'; form: string }, disabled: boolean, loading: boolean, blocked?: string) => (
    <Button {...submit} disabled={disabled} loading={loading} loadingText="Creating…" title={blocked} data-testid="create-new-submit" className="h-9 flex-none whitespace-nowrap">
      {CREATE_LABELS.pane}
    </Button>
  );
  // The composer's send: a small round arrow inside it, as in Claude's input; Enter in the message does the same.
  const sendDisabled = busy || !machine || !!createBlocked;
  const sendButton = (
    <button type="button" data-testid="create-new-submit" aria-label={CREATE_LABELS.session} title={createBlocked ?? CREATE_LABELS.session}
      disabled={sendDisabled} aria-busy={busy || undefined} onClick={() => void createSession()}
      className="inline-flex h-8 w-8 flex-none items-center justify-center rounded-full bg-interactive text-text-on-interactive transition-[background-color,opacity] enabled:hover:bg-interactive-hover disabled:cursor-not-allowed disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary">
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ArrowUp className="h-4 w-4" strokeWidth={2.25} aria-hidden="true" />}
    </button>
  );

  // More options: what to create (a Session or a Pane, remembered) above that kind's settings.
  const modeSwitch = screen === 'options' && (
    <div className="mb-4 flex items-center gap-3 px-1">
      <span id={`${formId}-mode`} className="text-sm font-medium text-text-primary">Create</span>
      <div role="radiogroup" aria-labelledby={`${formId}-mode`} className="inline-flex rounded-lg bg-surface-secondary p-0.5 text-sm">
        {(['session', 'pane'] as const).map(id => (
          <label key={id} className={cn('cursor-pointer rounded-md px-3 py-1 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-interactive',
            mode === id ? 'bg-surface-primary text-text-primary shadow-sm' : 'text-text-secondary hover:text-text-primary')}>
            <input type="radio" name={`${formId}-mode`} className="sr-only" checked={mode === id} disabled={busy}
              onChange={() => { setMode(id); rememberMode(id); setError(null); }} />
            {MODE_LABELS[id]}
          </label>
        ))}
      </div>
    </div>
  );

  // More options, beside the chips under the composer (main screen only).
  const moreOptions = screen === 'main' && (
    <Button type="button" variant="ghost" size="sm" className="gap-1.5" disabled={busy} onClick={() => { setScreen('options'); setError(null); }}>
      <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />More options
    </Button>
  );

  const handleMessageKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void createSession();
    }
  };
  const onPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    void addImages(files);
  };
  const dropProps = mode === 'session' && screen === 'main' ? {
    onDragOver: (event: ReactDragEvent) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true); } },
    onDragLeave: (event: ReactDragEvent) => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false); },
    onDrop: (event: ReactDragEvent) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      setDragging(false);
      void addImages([...event.dataTransfer.files]);
      messageRef.current?.focus();
    },
  } : {};

  const pickTo = (choice: SessionChoice) => { setToKey(choice.key); setError(null); };
  // The model: plain Claude or Codex picks it with the chat's own menu where it can (T-203), else shows it
  // as quiet text; a profile's model shows read-only, since the profile sets it (D-511, D-514).
  const shownProfileModel = to?.profileRef && to.model ? modelDisplayName(to.model) : undefined;
  const modelChip = to && (modelControls && modelChoices ? (
    <div className="agent-chat chat-tab" style={{ background: 'transparent' }}>
      <ChatModelMenu arranged={modelControls} disabled={busy} position="bottom-right" testId="create-new-model"
        title={`The model and effort ${agentLabel(to.agent)} starts on`}
        configure={(id, value) => setModelPick({ agent, pick: changePick(modelControls, id, value, modelChoices) })} />
    </div>
  ) : shownProfileModel ? (
    <span data-testid="create-new-model" data-readonly="true" title={`${to.label}'s profile sets its model. Change it in the profile.`} className="inline-flex h-8 cursor-default items-center px-2 text-[13px] text-text-tertiary">
      {[shownProfileModel, to.effort && to.effort.charAt(0).toUpperCase() + to.effort.slice(1)].filter(Boolean).join(' · ')}
    </span>
  ) : shownModel && (
    <span data-testid="create-new-model" title={`${agentLabel(to.agent)} runs ${modelDisplayName(shownModel)}`} className="inline-flex h-8 items-center px-2 text-[13px] text-text-tertiary">
      {modelDisplayName(shownModel)}
    </span>
  ));

  const sessionMain = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5 px-1" data-testid="create-new-picker-row">
        <ToField ref={toRef} variant="chip" minListWidth={640} choices={choices} value={to} disabled={busy} profilesStatus={profilesStatus}
          onPick={pickTo} onPicked={() => messageRef.current?.focus()} />
      </div>
      {/* The composer: the message with its images, then attach and send. No name here: the first message names the
          Session, and More options takes a name for anyone who wants one (build 18). */}
      {/* Typing the message shows a tinted ring (QA #1809 polish, finding 1); Run on and Create show their own
          focus. `color:` keeps tailwind-merge from reading the colour as a ring width and dropping ring-2. A dragged image
          shows the full accent. */}
      <div data-testid="create-new-composer" className={cn(SOFT_SURFACE, 'transition-shadow', COMPOSER_TYPING_RING, dragging && 'ring-2 ring-interactive')}>
        <label htmlFor={messageId} className="sr-only">Message</label>
        {/* Grows with its text from about three lines to 60% of the window, then scrolls (build 17). */}
        <textarea id={messageId} ref={messageRef} value={message} disabled={busy} rows={3} data-testid="create-new-message"
          onChange={event => setMessage(event.target.value)} onKeyDown={handleMessageKeyDown} onPaste={onPaste}
          placeholder="What should this Session do?"
          className="block max-h-[60vh] min-h-[calc(3lh+1.125rem)] w-full resize-none overflow-y-auto bg-transparent px-5 pt-[1.125rem] text-[15px] leading-relaxed text-text-primary [field-sizing:content] placeholder:text-text-tertiary focus:outline-none" />
        {images.length > 0 && (
          <ul aria-label="Attachments" className="flex flex-wrap gap-1.5 px-5 pt-1">
            {images.map(image => (
              <li key={image.id} className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-surface-secondary py-1 pl-2 pr-1 text-xs text-text-secondary">
                <FileImage className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
                <span className="truncate text-text-primary">{image.name}</span>
                <span>{formatSize(image.size)}</span>
                <button type="button" aria-label={`Remove ${image.name}`} onClick={() => setImages(current => current.filter(item => item.id !== image.id))}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
                  <X className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-1.5 px-3 pb-3 pt-2">
          {/* After send in the Tab order (message → send → attach), drawn at the bottom left as in Claude's input. */}
          <span className="flex-1" />
          {sendButton}
          <button type="button" onClick={() => fileRef.current?.click()} disabled={busy || !!attachBlocked} title={attachBlocked ?? 'Attach images'} aria-label="Attach"
            className="order-first inline-flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
            <Plus className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
          <input ref={fileRef} type="file" multiple hidden accept={ATTACHABLE_IMAGE_TYPES.join(',')}
            onChange={event => { void addImages([...(event.target.files ?? [])]); event.target.value = ''; messageRef.current?.focus(); }} />
        </div>
      </div>
      {/* Under the composer, quiet: Run on at the left; the model (plain agents only) and More options at the right. */}
      <div className="flex items-center gap-1 px-1" data-testid="create-new-under-row">
        {runOn}
        <span className="flex-1" />
        {modelChip}
        {moreOptions}
      </div>
      {settings.startPinned && <p className="px-1 text-xs text-text-tertiary">Starts pinned. Change it in More options.</p>}
      {error ? <p role="alert" className="px-1 text-sm text-status-error">{error}</p>
        : createBlocked && <p role="status" data-testid="create-new-blocked" className="px-1 text-sm text-text-secondary">{createBlocked}</p>}
      {recentSessions.length > 0 && (
        <section aria-labelledby={`${formId}-recent`} className="pt-10">
          <h2 id={`${formId}-recent`} className="mb-1.5 px-3 text-[13px] font-medium text-text-tertiary">Recent Sessions</h2>
          <ul className="space-y-0.5">
            {recentSessions.map(session => (
              <li key={session.id} className="min-w-0">
                <button type="button" disabled={busy} data-testid={`create-new-recent-${session.id}`}
                  onClick={() => { onClose(); void openCreatedSession(session.id); }}
                  className="flex w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-surface-hover focus:outline-none focus-visible:bg-surface-hover focus-visible:ring-1 focus-visible:ring-border-hover">
                  <ProfileAvatar profileRef={session.agentProfile?.ref} agent={session.agent} size={28} />
                  <span className="flex min-w-0 flex-1 flex-col leading-[1.35]">
                    <span className="truncate text-[14px] font-medium text-text-primary">{session.name}</span>
                    {(session.report?.summary || session.goal) && <span className="truncate text-[12.5px] text-text-secondary">{session.report?.summary || session.goal}</span>}
                  </span>
                  <span className="flex-none whitespace-nowrap text-[12px] text-text-tertiary">
                    {session.agentProfile?.ref && !plainProfileAgent(session.agentProfile.ref) ? profileDisplayName(session.agentProfile.ref) : agentLabel(session.agent)} · {formatTimeAgo(session.updatedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );

  // The first change to the launch starts from what the fields showed: the chosen agent's defaults.
  const editLaunch = (patch: Partial<Pick<SessionSettings, 'launchCommand'>>) => {
    const base = launchEdited.current ? {} : shownLaunch;
    launchEdited.current = true;
    setSettings(current => ({ ...current, ...base, ...patch }));
  };

  const sessionOptions = (
    <div className={cn(SOFT_SURFACE, 'space-y-5 p-6')}>
      {/* Optional: with none, Pane names the Session from its first message (build 18). */}
      <Input id={nameId} label="Name" value={name} disabled={busy} autoComplete="off" fullWidth
        placeholder="Named from your first message" helperText="Optional. Rename it any time from its title or the sidebar."
        onChange={event => setName(event.target.value)} />
      <Textarea label="What is this Session for?" value={settings.goal} rows={2} fullWidth
        onChange={event => setSettings(current => ({ ...current, goal: event.target.value }))} />
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-text-primary">Start pinned</div>
          <div className="mt-0.5 text-xs text-text-secondary">Show this Session in the pinned section immediately.</div>
        </div>
        <Toggle checked={settings.startPinned} aria-label="Start pinned" size="sm" onChange={checked => setSettings(current => ({ ...current, startPinned: checked }))} />
      </div>
      {distributions.length > 0 && machine && (
        <div className="space-y-2">
          <label htmlFor={`${formId}-runtime`} className="text-label font-medium text-text-primary">Run agent in</label>
          <select id={`${formId}-runtime`} value={wslDistribution} onChange={event => {
            const distribution = event.target.value;
            setSettings(current => ({ ...current, wsl: distribution ? { machineId: machine.id, distribution } : null }));
          }}
            className="w-full rounded border border-border-primary bg-surface-primary px-3 py-2 text-sm text-text-primary focus:ring-2 focus:ring-interactive">
            <option value="">Windows</option>
            {distributions.map(distribution => <option key={distribution} value={distribution}>WSL · {distribution}</option>)}
          </select>
          {wslDistribution && <p className="text-xs text-text-secondary">The agent must be installed in this distribution.</p>}
        </div>
      )}
      <div className="space-y-3">
        <div className="text-sm font-medium text-text-primary">Launch command and behavior</div>
        <p className="text-xs text-text-secondary">For a Session that starts an agent on its own; a profile brings its own launch.</p>
        <p className="text-xs text-text-secondary" data-testid="create-new-resume-note">Pane resumes chat Sessions by itself. A custom command that needs a resume template takes it from Settings › AI Agents › Session defaults.</p>
        <SessionLaunchFields
          command={shownLaunch.launchCommand}
          profile={settings.profile}
          customCommands={config?.customCommands}
          onCommandChange={value => editLaunch({ launchCommand: value })}
          onProfileChange={value => setSettings(current => ({ ...current, profile: value }))}
        />
      </div>
    </div>
  );

  // A Pane's project, as a chip above its fields.
  const projectPicker = repositories && repository && (
    <div className="flex items-center gap-2 px-6 pt-5">
      <label className="flex min-w-0 items-center gap-2 text-sm">
        <Folder className="h-4 w-4 flex-none text-text-secondary" aria-hidden="true" />
        <select aria-label="Project" value={repository.id} disabled={busy} onChange={event => {
          const next = repositories.find(item => item.id === Number(event.target.value));
          setBranchDropdownOpen(false);
          if (next && machineId) setChosenRepository({ machineId, id: next.id, name: next.name });
        }} className={CONTROL_SELECT}>
          {repositories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
    </div>
  );
  // A Pane's footer: Run on, then Create; More options sits beside them on the main screen.
  const paneFooter = (create: React.ReactNode) => (
    <div className="flex items-center gap-1.5 px-3 pb-3 pt-2">
      {moreOptions}
      <span className="flex-1" />
      {runOn}
      {create}
    </div>
  );
  const paneCard = (children: React.ReactNode) => (
    <div className={cn(SOFT_SURFACE, 'overflow-hidden')}>{children}</div>
  );
  const paneNotice = (notice: string) => paneCard(<>
    <p className="px-6 py-5 text-sm text-text-secondary">{notice}</p>
    {paneFooter(screen === 'main' && createPaneButton({ type: 'button', onClick: () => undefined }, true, false, notice))}
  </>);

  // Esc leaves the page, unless an open list or menu takes it first, or a create is under way.
  const onPageKeyDown = (event: ReactKeyboardEvent) => {
    // To stops the Esc that closes its list, so a quick second Esc reaches here at once.
    if (event.key !== 'Escape' || event.defaultPrevented || busy || branchDropdownOpen) return;
    event.preventDefault();
    onClose();
  };

  return (
    // Over the main area, which stays mounted beneath; the whole page takes a dropped image for the first message.
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Esc anywhere on the page leaves it; the fields own every other key.
    <div ref={pageRef} tabIndex={-1} className="absolute inset-0 z-20 flex bg-bg-primary focus:outline-none" data-testid="create-new-page" data-mode={mode} role="region" aria-label={title} onKeyDown={onPageKeyDown} {...dropProps}>
      <PortalContainerProvider value={layer}>
        {closeButton}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[720px] px-8 pb-16 pt-[min(16vh,9rem)]">
            {header}
            {modeSwitch}
            {mode === 'session' ? (screen === 'main' ? sessionMain : sessionOptions)
              : !machine ? null
                : repositoriesError ? paneNotice(repositoriesError)
                  : !repositories ? paneNotice(`Reading ${machine.name}'s repositories…`)
                    : !repository ? paneNotice(onOtherMachine ? `${machine.name} has no repositories yet. Switch to ${machine.name} and add one with the + beside Projects.` : 'A Pane needs a repository. Add one with the + beside Projects.')
                      : paneCard(<CreatePaneForm key={machine.id} isOpen projectId={repository.id} projectName={repository.name} onClose={onClose}
                        header={<></>} repositoryPicker={projectPicker} optionsScreen={screen === 'options'}
                        otherMachine={otherMachine} onSessionCreated={() => rememberNewMachine(machine.id)}
                        onBranchDropdownOpenChange={setBranchDropdownOpen} onSubmittingChange={setBusy}
                        renderFooter={({ formId: paneFormId, submitting, blocked }: CreatePaneFooterState) => paneFooter(screen === 'main' && createPaneButton({ type: 'submit', form: paneFormId }, submitting || !!(machineUnavailable ?? blocked), submitting, machineUnavailable ?? blocked))} />)}
          </div>
        </div>
        {/* To's list floats in this layer, so the page neither clips it nor scrolls for it. */}
        <div ref={setLayer} className="pointer-events-none absolute inset-0 z-10" />
      </PortalContainerProvider>
    </div>
  );
}
