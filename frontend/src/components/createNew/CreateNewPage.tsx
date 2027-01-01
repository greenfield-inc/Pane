import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Check, ChevronDown, ChevronLeft, Folder, Loader2, Monitor, Pin, SlidersHorizontal, X } from 'lucide-react';
import { CONFIGURED_AGENT_IDS, agentConfig, agentLabel, isConfiguredAgent } from '../../../../shared/agents';
import { plainProfileAgent } from '../../../../shared/agentProfiles';
import type { AgentFarmProfileList } from '../../../../shared/types/agentFarmProfiles';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { nextOrchestrationSessionName, type SessionRuntimes } from '../../../../shared/types/orchestrationSession';
import type { ProjectEnvironment } from '../../../../shared/types/panels';
import { DEFAULT_SESSION_PROFILE, type SessionInstructionMode } from '../../../../shared/types/sessionProfile';
import { DEFAULT_PANE_CHAT_AGENT, newSessionFirstMessagePrompt } from '../../../../shared/types/paneChat';
import { useAsOpened } from '../../hooks/useAsOpened';
import { useCoveredMainArea, useLeaveMainAreaPage } from '../../hooks/useMainAreaPage';
import { useMachineStates } from '../../hooks/useMachineStates';
import { useConfigStore } from '../../stores/configStore';
import { useNavigationStore } from '../../stores/navigationStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { chosenGroupIdNow } from '../../stores/sessionGroupsStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useErrorStore } from '../../stores/errorStore';
import type { AppConfig } from '../../../../shared/types/config';
import { useRemotePaneCreation } from '../../hooks/useRemotePaneCreation';
import { visibleAgentPresets } from '../../utils/agentPresets';
import { cn } from '../../utils/cn';
import type { MachineOs } from '../../utils/machineList';
import { openHere, rememberOnMachine } from '../../utils/machineRowActions';
import {
  createSessionOn,
  lastNewMachineId,
  newMachines,
  readProfiles,
  readRepositories,
  readRuntimes,
  readSessionNames,
  rememberNewMachine,
  startingNewMachineId,
  type NewMachine,
  type RepositoryOption,
} from '../../utils/newOnMachine';
import { openAfterSwitch, openCreatedSession, watchCreateDestination } from '../../utils/openAfterSwitch';
import { modelDisplayName, sessionChoices, type SessionChoice } from '../../../../shared/newSession/sessionChoices';
import { formatTimeAgo } from '../../../../shared/utils/timestampUtils';
import { PortalContainerProvider } from '../../contexts/PortalContainerContext';
import { ProfileAvatar } from '../profiles/ProfileAvatar';
import { profileDisplayName } from '../../../../shared/profileAvatar';
import { defaultLaunch, settingsResume } from '../../../../shared/newSession/sessionResume';
import { chosenTo, createBlockedReason, launchAgent, recentSessions, sessionCreateInput, sessionLaunch } from '../../../../shared/newSession/newSession';
import { CreatePaneForm, type CreatePaneFooterState } from '../CreateSessionDialog';
import type { NewDialogProps } from '../NewDialog';
import { SessionLaunchFields } from '../SessionLaunchFields';
import { Button } from '../ui/Button';
import { Dropdown } from '../ui/Dropdown';
import { Input, Textarea } from '../ui/Input';
import { Toggle } from '../ui/Toggle';
import { ComposerTooltip } from '../agentChat/ComposerTooltip';
import { ComposerActions } from '../agentChat/AgentChatConfiguration';
import { handleUploadShortcut } from '../agentChat/useAttachmentInput';
import '../agentChat/agentChat.css';
import {
  ATTACHABLE_IMAGE_TYPES,
  formatSize,
  isAttachableImage,
  readImageAttachment,
  rememberDraft,
  rememberMode,
  rememberTo,
  rememberedDraft,
  rememberedMode,
  rememberedTo,
  type CreateNewMode,
  type ImageAttachment,
} from './createNewMemory';
import { ToField } from './ToField';
import { imagesBlocked, type FirstMessageTarget } from '../../../../shared/newSession/firstMessageDelivery';
import { keepUnshownDraft } from '../chatTab/useKeptDraft';
import { MAX_IMAGE_BYTES } from '../chatTab/chatAttachments';
import { uploadFileToHost } from '../../utils/hostUpload';
import { addDraftAttachment } from '../chatTab/chatDrafts';
import { chatTabViewer } from '../../../../shared/chatTabViewer';
import { usePinnedProfiles } from '../profiles/profilePins';
import { isImeComposing } from '../../utils/ime';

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

/** The old Create Session dialog's settings, now behind More options. */
interface SessionSettings {
  goal: string;
  startPinned: boolean;
  profile: string;
  instructionMode: SessionInstructionMode;
  /** Run agent in: a WSL distribution of the machine it was picked on; another machine runs natively. */
  wsl: { machineId: string; distribution: string } | null;
}

function initialSettings(config: AppConfig | null): SessionSettings {
  return {
    goal: '',
    startPinned: config?.defaultSessionPinned ?? false,
    profile: config?.defaultSessionProfile ?? DEFAULT_SESSION_PROFILE,
    instructionMode: config?.defaultSessionInstructionMode ?? 'standard',
    wsl: null,
  };
}

const SCREEN_TITLES = { session: { main: 'New Session', options: 'Session options' }, pane: { main: 'New Pane', options: 'Pane options' } } as const;
const CREATE_LABELS = { session: 'Create session', pane: 'Create pane' } satisfies Record<CreateNewMode, string>;
const MODE_LABELS = { session: 'Session', pane: 'Pane' } satisfies Record<CreateNewMode, string>;
/** The main screen's heading: a greeting rather than a form title (round 6 polish). */
const MAIN_GREETINGS = { session: 'What should we work on?', pane: 'Start a new Pane' } satisfies Record<CreateNewMode, string>;

/** A select in Pane's current control style (as on main), until the theme design pass (T-160). */
const CONTROL_SELECT = 'h-8 min-w-0 max-w-[16rem] rounded-md border border-border-primary bg-bg-primary pl-2 pr-7 text-sm text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive';
/** The cards for Pane creation and More options. */
const SOFT_SURFACE = 'rounded-[20px] bg-surface-primary shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_28px_rgba(0,0,0,0.07)] ring-1 ring-border-secondary';

/**
 * The New Session page (T-63, behind the Profiles switch). To → message → send, with Run on below.
 * More options holds the optional name, the choice between a Session and a Pane, and launch settings.
 * With no name, Pane names the Session from its first message.
 */
export function CreateNewPage(props: NewDialogProps) {
  const host = useCoveredMainArea();
  // The main area's host is there from the first commit; until then there's nowhere to draw.
  return host ? createPortal(<CreateNewPageContent {...props} />, host) : null;
}

type Submission =
  | { kind: 'editing' | 'left' }
  | { kind: 'pane'; request: NewDialogProps['request'] }
  | { kind: 'sending'; stayed: () => boolean };

function CreateNewPageContent({ projects, defaultProjectId, machines: entries, onSwitchMachine, onClose, initialMode, fromProject, request }: NewDialogProps) {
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
  // A second Send can arrive before React paints. Publish the same transition to both handlers and UI.
  const [submission, setSubmission] = useState<Submission>({ kind: 'editing' });
  const currentSubmission = useRef(submission);
  const transition = (next: Submission) => {
    currentSubmission.current = next;
    setSubmission(next);
  };
  const busy = submission.kind === 'sending' || submission.kind === 'pane';
  const [error, setError] = useState<string | null>(null);
  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const [runOnOpen, setRunOnOpen] = useState(false);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  // Already open, the + beside Sessions switches the page to a Session and keeps the draft, every
  // time it is pressed: More options may have switched the page since.
  useEffect(() => {
    if (!initialMode) return;
    setMode(initialMode);
    setScreen('main');
  }, [initialMode, request]);
  // Open with To first (a Pane's own fields take focus themselves). With no field to take it, the
  // page itself does, so Esc still reaches it (#1809 F-5).
  const pageRef = useRef<HTMLDivElement>(null);
  // Opened from a maximized sidebar, the page can take focus only once the main area is back (QA #1809 F-6).
  const sidebarMaximized = useNavigationStore(state => state.maximizedRegion === 'sidebar');
  useEffect(() => {
    if (busy || sidebarMaximized || document.activeElement?.closest('[data-testid="create-new-page"]')) return;
    if (mode === 'session' && screen === 'main') toRef.current?.focus();
    else pageRef.current?.focus({ preventScroll: true });
  }, [busy, mode, request, screen, sidebarMaximized]);
  const leave = () => {
    currentSubmission.current = { kind: 'left' };
    onClose();
  };
  useLayoutEffect(() => () => { currentSubmission.current = { kind: 'left' }; }, []);
  const [openedProjectId, renewProject] = useAsOpened(defaultProjectId);
  const [openedOnSessionId, renewSession] = useAsOpened(useOrchestrationSessionStore(state => state.selectedSessionId));
  useLeaveMainAreaPage({
    onClose: leave,
    escapeBlocked: busy || branchDropdownOpen || runOnOpen,
    onApprovalsLeft: () => {
      // Approvals showed the waiting question's own Pane; what you came from is back now.
      renewProject();
      renewSession();
      // The view that came back may have taken focus as it mounted, before it was covered.
      if (!document.activeElement?.closest('[data-testid="create-new-page"]')) (toRef.current ?? pageRef.current)?.focus({ preventScroll: true });
    },
  });

  // Run on: the machine you created on last, while it can take a create; else this computer.
  const states = useMachineStates();
  const currentId = entries.find(entry => entry.active)?.id ?? LOCAL_MACHINE_ID;
  const machines = useMemo(() => states ? newMachines(states, entries, currentId) : [], [states, entries, currentId]);
  // A project's + opens on this computer, where that project is.
  const [pickedId, setPickedId] = useState<string | null>(() => fromProject ? currentId : null);
  // The draft stays on the machine it was shown with: once the list is known, the default is fixed,
  // and a machine that drops offline holds Create until it is back or another is picked (F-1).
  // If the list failed, require an explicit local pick before replacing a remembered remote.
  const [lastId] = useState(lastNewMachineId);
  const startingId = states?.length === 0 && lastId && lastId !== currentId ? undefined : startingNewMachineId(machines);
  useEffect(() => {
    if (startingId) setPickedId(current => current ?? startingId);
  }, [startingId]);
  const machine = machines.find(candidate => candidate.id === (pickedId ?? startingId));
  const machineUnavailable = !machine ? (states ? 'Pick an available machine in Run on.' : 'Loading machines…')
    : !machine.current && machine.status !== 'online'
      ? `${machine.name} is ${machine.status === 'connecting' ? 'reconnecting' : 'offline'}. Create waits for it, or pick another machine in Run on.`
      : undefined;
  const orderedMachines = [...machines.filter(candidate => candidate.current), ...machines.filter(candidate => !candidate.current)];
  const onOtherMachine = machine !== undefined && !machine.current;

  // Session: To, message and images; More options holds the name and the old dialog's settings.
  const [settings, setSettings] = useState<SessionSettings>(() => initialSettings(config));
  const [commandEdit, setCommandEdit] = useState<{ key: string; command: string } | null>(null);
  const runtimes = useMachineRuntimes(machine);
  const distributions = runtimes?.distributions ?? [];
  // A distribution picked on another machine, or one this machine no longer lists, runs natively.
  const wslDistribution = settings.wsl && settings.wsl.machineId === machine?.id && distributions.includes(settings.wsl.distribution) ? settings.wsl.distribution : '';
  const wsl = !!wslDistribution;
  const profilesRead = useMachineProfiles(machine);
  const environment = machine && !machine.current && machine.os ? ENVIRONMENT_BY_OS[machine.os] : undefined;
  const profilesUnavailable = wsl ? 'Profiles run in chat tabs, which don\'t run in WSL. Set Run in to Windows in More options to start one.'
    : onOtherMachine && runtimes?.chatTabs === false ? `Profiles need chat tabs. Turn on Chat tabs in Settings › AI & Agents on ${machine.name}.`
      : !onOtherMachine && config && config.chatTabsEnabled !== true ? 'Profiles run in chat tabs, which are off. Turn on Chat tabs in Settings › AI & Agents to start one.'
        : undefined;
  // Profiles pinned in the Profiles tab lead To (T-63, build-6 feedback item 2).
  const pins = usePinnedProfiles();
  const choices = useMemo(() => sessionChoices({
    agents: availableAgents(environment, wsl),
    profiles: profilesRead?.list?.profiles ?? [],
    profilesUnavailable,
    pins,
    installedAgents: wsl ? undefined : runtimes?.installedAgents,
  }), [environment, wsl, profilesRead, profilesUnavailable, pins, runtimes?.installedAgents]);
  const [toKey, setToKey] = useState<string | null>(() => rememberedTo());
  const profilesLoading = profilesRead === null || (!profilesRead.list && !profilesRead.error);
  const to = chosenTo({ choices, toKey, defaultAgent: config?.defaultOrchestratorAgent, profilesLoading: profilesLoading && !profilesUnavailable });
  const profilesStatus = profilesLoading ? `Reading ${machine?.current ? 'this computer' : machine?.name ?? 'the machine'}'s profiles…`
    : profilesRead?.error ? `Profiles unavailable: ${profilesRead.error}`
      : profilesRead?.list?.error && !choices.some(choice => choice.group === 'profiles') ? profilesRead.list.error
        : null;
  // Model: a profile decides its own, so only plain Claude or Codex shows one (T-63 build 17, item 2).
  const shownModel = to && !to.profileRef ? agentConfig(to.agent)?.chat?.profileModel : undefined;
  // The last few Sessions, under the composer.
  const sessionList = useOrchestrationSessionStore(state => state.sessions);
  const recents = useMemo(() => recentSessions(sessionList), [sessionList]);
  const [name, setName] = useState('');
  const [message, setMessage] = useState(() => rememberedDraft().message);
  const [images, setImages] = useState(() => rememberedDraft().images);
  // New can be pressed again while the old request is still running. An idle draft stays put.
  useLayoutEffect(() => {
    if (currentSubmission.current.kind === 'sending') {
      setMessage('');
      setImages([]);
      setName('');
    }
    if (currentSubmission.current.kind !== 'editing') transition({ kind: 'editing' });
  }, [request]);
  useEffect(() => {
    if (currentSubmission.current.kind === 'editing') rememberDraft(message, images);
  }, [message, images]);
  const [readingImages, setReadingImages] = useState(0);
  const [dragging, setDragging] = useState(false);

  // The launch the create sends (F-5). A profile brings its own. Settings left alone are the chosen
  // agent's own defaults, which main fills in; with a first message, a default custom resume is left
  // out, since a resumed conversation can't take one. A launch command edited for the picked choice
  // keeps its edit while that choice is picked and takes its resume template from Settings, as
  // Create New has no resume options (build 8).
  const agent = launchAgent(to, config?.defaultOrchestratorAgent);
  const editedCommand = commandEdit && commandEdit.key === to?.key ? commandEdit.command : undefined;
  const shownCommand = editedCommand ?? defaultLaunch(config, isConfiguredAgent(agent) ? agent : DEFAULT_PANE_CHAT_AGENT).launchCommand;
  const text = message.trim();
  const launch = sessionLaunch({
    to, hasMessage: !!text || images.length > 0,
    edited: editedCommand !== undefined ? { launchCommand: editedCommand, customResume: settingsResume(config, editedCommand) } : undefined,
  });
  const deliveryTarget: FirstMessageTarget = {
    here: !onOtherMachine, machineName: machine?.name ?? 'the machine', runtimes, chatTabsHere: config?.chatTabsEnabled === true, wsl, agent,
    profile: !!to?.profileRef, launchCommand: launch.launchCommand ?? shownCommand, customResume: launch.customResume ?? null,
  };
  // Images go with the first message through the new Session's chat; text rides on the create.
  const attachBlocked = imagesBlocked(deliveryTarget);
  const checkingProfile = to?.profileRef && (profilesLoading || (onOtherMachine && !runtimes));
  const createBlocked = createBlockedReason({
    machineUnavailable: machineUnavailable ?? (checkingProfile ? 'Checking profile availability…' : undefined),
    readingImages: readingImages > 0, hasImages: images.length > 0, hasText: !!text, to, launch, target: deliveryTarget,
  });

  // Pane: a project on the Run on machine, then CreatePaneForm's own fields.
  const [chosenRepository, setChosenRepository] = useState<{ machineId: string; id: number; name: string } | null>(null);
  // A project's + pressed again starts over in that project, on this computer.
  useEffect(() => {
    if (!fromProject) return;
    setChosenRepository(null);
    setPickedId(currentId);
  }, [fromProject, request, currentId]);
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
  const otherMachine = useRemotePaneCreation(machine, entries, onSwitchMachine);
  const repositories: RepositoryOption[] | undefined = !onOtherMachine ? projects
    : otherRepositories?.machineId === machineId ? otherRepositories?.list : undefined;
  const repository = repositories && (
    (chosenRepository?.machineId === machineId ? repositories.find(item => item.id === chosenRepository?.id) : undefined)
    ?? (chosenRepository ? repositories.find(item => item.name === chosenRepository.name) : undefined)
    ?? (!onOtherMachine ? repositories.find(item => item.id === openedProjectId) : undefined)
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
    if (currentSubmission.current.kind !== 'editing' || !machine) return;
    if (!to) { setError('Pick who the Session is to: an agent or a profile.'); toRef.current?.focus(); return; }
    // The draft stays as it is until it can all be delivered (F-1, F-2, F-4).
    if (createBlocked) {
      if (!checkingProfile) setError(createBlocked);
      return;
    }
    const sending = { kind: 'sending', stayed: watchCreateDestination() } as const;
    const ownsPage = () => currentSubmission.current === sending;
    const opens = () => ownsPage() && sending.stayed();
    transition(sending);
    setError(null);
    // On its way: New opened again meanwhile starts empty.
    rememberDraft('', []);
    const typedName = name.trim();
    const sendImages = images.length > 0;
    const input = sessionCreateInput({
      to, startPinned: settings.startPinned, goal: settings.goal, launch, profile: settings.profile,
      instructionMode: settings.instructionMode, wslDistribution: wslDistribution || undefined,
    });
    // A message with images goes through the chat once it's open; text alone rides with the create.
    const opening = sendImages ? undefined : newSessionFirstMessagePrompt(text);
    if (opening) input.openingPrompt = opening;
    try {
      if (onOtherMachine) {
        const sessionName = typedName || nextOrchestrationSessionName(await readSessionNames(machine));
        const sessionId = await createSessionOn(machine, { ...input, name: sessionName, nameFromFirstMessage: !typedName, groupId: chosenGroupIdNow() ?? undefined });
        if (ownsPage()) {
          rememberNewMachine(machine.id);
          rememberTo(to.key);
        }
        if (opens()) await rememberOnMachine(machine.id, { kind: 'session', id: sessionId, name: sessionName }).catch(() => undefined);
        if (opens()) void openAfterSwitch(machine, entries, onSwitchMachine, () => openCreatedSession(sessionId));
        if (ownsPage()) onClose();
        return;
      }
      if (!window.electronAPI?.orchestrationSessions) throw new Error('This host does not support Sessions.');
      const store = useOrchestrationSessionStore.getState();
      const sessionName = typedName || nextOrchestrationSessionName(store.sessions);
      const result = await store.create({ ...input, name: sessionName, nameFromFirstMessage: !typedName }, { opens });
      if (result.kind === 'host-changed') {
        if (sendImages) {
          const waiting = rememberedDraft();
          if (!waiting.message && !waiting.images.length) rememberDraft(message, images);
          useErrorStore.getState().showError({
            title: 'Session created on the previous machine',
            error: 'The machine changed before Pane could send your images. Reopen the Session there to send them.',
          });
        }
        return;
      }
      const { view } = result;
      if (ownsPage()) {
        rememberNewMachine(machine.id);
        rememberTo(to.key);
        // An agent picked on its own becomes the default; a launch command edited here never does
        // (#2023): saved launch defaults change only in Settings › AI & Agents › Session defaults.
        const defaults: Partial<AppConfig> = {};
        if (!to.profileRef && input.agent && config?.defaultOrchestratorAgent !== input.agent) defaults.defaultOrchestratorAgent = input.agent;
        if (Object.keys(defaults).length > 0) void updateConfig(defaults).catch(() => undefined);
      }
      if (sendImages) {
        const chat = window.electronAPI.chatTab;
        try {
          if (view.panel.type !== 'chat') throw new Error('the Session started in a terminal, which takes no images');
          // Images past what one message carries go as files, as the chat's own composer sends them.
          let room = MAX_IMAGE_BYTES;
          const inside: ImageAttachment[] = [];
          const copied: ImageAttachment[] = [];
          for (const image of images) {
            const fits = image.file.size <= room;
            (fits ? inside : copied).push(image);
            if (fits) room -= image.file.size;
          }
          const paths = await Promise.all(copied.map(({ file }) => uploadFileToHost({ invoke: (channel, args) => window.electronAPI.invoke(channel, ...args), file, sessionId: view.panel.sessionId, keepName: true })));
          await chat.send(view.panel.id, { operationId: crypto.randomUUID(), text: [text, ...paths].filter(Boolean).join('\n'), images: inside.map(image => ({ mimeType: image.mimeType, data: image.data })) });
        } catch (cause) {
          // The draft isn't lost: in a chat it waits, unsent, in the Session's composer.
          const kept = view.panel.type === 'chat';
          if (kept) {
            const viewer = chatTabViewer(chat, view.panel.id);
            viewer.setDraft(text);
            keepUnshownDraft(viewer, view.panel.id, view.panel.sessionId);
            await Promise.all(images.map(image => addDraftAttachment(chat, view.panel.id, image.file))).catch(() => undefined);
          }
          useErrorStore.getState().showError({
            title: 'Session created; first message not sent',
            error: `The Session was created, but its first message wasn't sent: ${cause instanceof Error ? cause.message : 'Pane did not say why'}. ${kept ? 'It is waiting, unsent, in the Session\'s chat: send it from there.' : `Send it from the Session: ${text || 'your images'}`}`,
          });
        }
      }
      if (result.kind === 'opened' && opens()) {
        void useSessionStore.getState().setActiveSession(null);
        useNavigationStore.getState().navigateToPaneChat();
      }
      if (ownsPage()) onClose();
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : 'Pane could not create the Session and gave no reason. Try again.';
      const waiting = rememberedDraft();
      if (!waiting.message && waiting.images.length === 0) rememberDraft(message, images);
      // The page is gone, so its error line is too: say it where you are.
      if (!ownsPage()) { useErrorStore.getState().showError({ title: 'Session not created', error: text ? `${reason} Your message was: ${text}` : reason }); return; }
      setError(reason);
    } finally {
      if (ownsPage()) transition({ kind: 'editing' });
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
  const machineNote = (candidate: NewMachine) => candidate.current ? ' (this computer)' : candidate.status === 'offline' ? ' (offline)' : candidate.status === 'connecting' ? ' (connecting)' : '';
  const runOn = (
    <Dropdown className="composer-picker min-w-0" position="bottom-left" width="auto" menuLabel="Run on" selectedMark="check"
      menuClassName="min-w-[14rem] max-w-[24rem]" onOpenChange={setRunOnOpen}
      selectedId={machine?.id}
      items={orderedMachines.map(candidate => ({
        id: candidate.id,
        label: `${candidate.name}${machineNote(candidate)}`,
        disabled: !candidate.current && candidate.status !== 'online',
        onClick: () => { setPickedId(candidate.id); setError(null); },
      }))}
      trigger={
        <button type="button" aria-label="Run on" title="Run on" data-testid="create-new-run-on" disabled={busy || !states}
          onKeyDown={event => { if (event.key === 'Enter' && mode === 'session' && screen === 'main') { event.preventDefault(); void createSession(); } }}
          className="relative inline-flex h-8 min-w-0 max-w-[18rem] items-center rounded-lg pl-7 pr-7 text-[13px] text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive aria-expanded:bg-surface-hover aria-expanded:text-text-primary">
          <Monitor className="pointer-events-none absolute left-2 h-3.5 w-3.5" aria-hidden="true" />
          <span className="truncate">{machine ? `${machine.name}${machineNote(machine)}` : states ? 'Choose machine' : 'Loading machines…'}</span>
          <ChevronDown className="composer-chevron pointer-events-none absolute right-2 h-3.5 w-3.5" aria-hidden="true" />
        </button>
      } />
  );

  // A Pane uses the primary button. A Session sends from the composer.
  const createPaneButton = (submit: { type: 'button'; onClick: () => void } | { type: 'submit'; form: string }, disabled: boolean, loading: boolean, blocked?: string) => (
    <Button {...submit} disabled={disabled} loading={loading} loadingText="Creating…" title={blocked} data-testid="create-new-submit" className="h-9 flex-none whitespace-nowrap">
      {CREATE_LABELS.pane}
    </Button>
  );
  // An empty message is valid: the first turn can come after the Session opens.
  const sendDisabled = busy || !machine || !!createBlocked;
  const sendButton = (
    <ComposerTooltip content={busy ? 'Creating session…' : createBlocked ?? 'Create session · Enter'}>
      <button type="button" className="chat-send" data-testid="create-new-submit" aria-label={CREATE_LABELS.session}
        disabled={sendDisabled} aria-busy={busy || undefined} onClick={() => void createSession()}>
        {busy ? <Loader2 size={16} className="chat-spin" aria-hidden /> : <ArrowUp size={16} strokeWidth={2.25} aria-hidden />}
      </button>
    </ComposerTooltip>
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

  const openPicker = () => fileRef.current?.click();
  const handleMessageKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    handleUploadShortcut(event, busy || attachBlocked ? undefined : openPicker);
    if (event.key === 'Enter' && !event.shiftKey && !isImeComposing(event)) {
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

  const pickTo = (choice: SessionChoice) => {
    if (choice.key !== to?.key) setCommandEdit(null);
    setToKey(choice.key);
    setError(null);
  };
  // Only plain agents have a known default. Profiles and custom launch commands can choose their own.
  const modelChip = to && shownModel && (
    <ComposerTooltip content={`${agentLabel(to.agent)} defaults to ${modelDisplayName(shownModel)}. To override it, edit the launch command in More options.`}>
      <span data-testid="create-new-model" className="chat-chip chat-model cursor-help">
        <span className="chat-model-name">{modelDisplayName(shownModel)}</span>
      </span>
    </ComposerTooltip>
  );

  const sessionMain = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5 px-1" data-testid="create-new-picker-row">
        <ToField ref={toRef} variant="chip" minListWidth={640} choices={choices} value={to} disabled={busy} profilesStatus={profilesStatus}
          onPick={pickTo} onPicked={() => messageRef.current?.focus()} />
      </div>
      <div data-testid="create-new-composer" className="agent-chat chat-composer" data-dragging={dragging || undefined}>
        <label htmlFor={messageId} className="sr-only">Message</label>
        <textarea id={messageId} ref={messageRef} value={message} disabled={busy} rows={3} data-testid="create-new-message"
          onChange={event => setMessage(event.target.value)} onKeyDown={handleMessageKeyDown} onPaste={onPaste}
          placeholder="What should this Session do?" className="chat-input chat-opening" />
        {images.length > 0 && (
          <ul aria-label="Attachments" className="chat-shelf">
            {images.map(image => (
              <li key={image.id} className="chat-attachment" data-kind="image">
                <img alt="" src={`data:${image.mimeType};base64,${image.data}`} />
                <ComposerTooltip content={image.name}><span className="chat-attachment-name">{image.name}</span></ComposerTooltip>
                <span className="shrink-0 text-text-tertiary">{formatSize(image.size)}</span>
                <ComposerTooltip content={`Remove ${image.name}`}>
                  <button type="button" aria-label={`Remove ${image.name}`} onClick={() => setImages(current => current.filter(item => item.id !== image.id))}>
                    <X size={14} aria-hidden />
                  </button>
                </ComposerTooltip>
              </li>
            ))}
          </ul>
        )}
        {/* Keep the keyboard path from the message to Send, then the actions at the left. */}
        <div className="chat-composer-actions flex-row-reverse">
          <div className="chat-composer-end">{modelChip}{sendButton}</div>
          <ComposerActions disabled={busy} upload={{ label: 'Upload images', open: openPicker, blocked: attachBlocked }}>
            {close => <ComposerTooltip side="right" content={settings.startPinned ? 'Start without pinning this Session' : 'Show this Session in the pinned section'}>
              <button type="button" role="menuitemcheckbox" className="chat-choice" aria-checked={settings.startPinned}
                onClick={() => { setSettings(current => ({ ...current, startPinned: !current.startPinned })); close(); }}>
                <Pin size={15} aria-hidden /><span>Pin on start</span>{settings.startPinned && <Check size={15} aria-hidden />}
              </button>
            </ComposerTooltip>}
          </ComposerActions>
          <input ref={fileRef} type="file" multiple hidden accept={ATTACHABLE_IMAGE_TYPES.join(',')}
            onChange={event => { void addImages([...(event.target.files ?? [])]); event.target.value = ''; messageRef.current?.focus(); }} />
        </div>
      </div>
      <div className="composer-controls flex items-center gap-1 px-1" data-testid="create-new-under-row">
        {runOn}
        <span className="flex-1" />
        {moreOptions}
      </div>
      {settings.startPinned && <p className="px-1 text-xs text-text-tertiary">Starts pinned. Change it in More options.</p>}
      {error ? <p role="alert" className="px-1 text-sm text-status-error">{error}</p>
        : createBlocked && <p role="status" data-testid="create-new-blocked" className="px-1 text-sm text-text-secondary">{createBlocked}</p>}
      {recents.length > 0 && (
        <section aria-labelledby={`${formId}-recent`} className="pt-10">
          <h2 id={`${formId}-recent`} className="mb-1.5 px-3 text-[13px] font-medium text-text-tertiary">Recent Sessions</h2>
          <ul className="space-y-0.5">
            {recents.map(session => (
              <li key={session.id} className="min-w-0">
                <button type="button" disabled={busy} data-testid={`create-new-recent-${session.id}`}
                  onClick={() => { onClose(); openHere({ kind: 'session', id: session.id, name: session.name }); }}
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
          command={shownCommand}
          profile={settings.profile}
          instructionMode={settings.instructionMode}
          customCommands={config?.customCommands}
          onCommandChange={command => { if (to) setCommandEdit({ key: to.key, command }); }}
          onProfileChange={values => setSettings(current => ({ ...current, ...values }))}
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
    if (event.key !== 'Escape' || event.defaultPrevented || busy || branchDropdownOpen || runOnOpen) return;
    event.preventDefault();
    onClose();
  };

  return (
    // Over the main area, which stays mounted beneath; the whole page takes a dropped image for the first message.
    <div ref={pageRef} tabIndex={-1} className="absolute inset-0 z-20 flex bg-bg-primary focus:outline-none" data-testid="create-new-page" data-mode={mode} role="region" aria-label={title} onKeyDown={onPageKeyDown} {...dropProps}>
      <PortalContainerProvider value={layer}>
        {closeButton}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[720px] px-8 pb-16 pt-[min(16vh,9rem)]">
            {header}
            {modeSwitch}
            {mode === 'session' ? (screen === 'main' ? sessionMain : sessionOptions)
              : !machine ? paneNotice(machineUnavailable ?? '')
                : repositoriesError ? paneNotice(repositoriesError)
                  : !repositories ? paneNotice(`Reading ${machine.name}'s repositories…`)
                    : !repository ? paneNotice(onOtherMachine ? `${machine.name} has no repositories yet. Switch to ${machine.name} and add one with the + beside Projects.` : 'A Pane needs a repository. Add one with the + beside Projects.')
                      : paneCard(<CreatePaneForm key={machine.id} isOpen projectId={repository.id} projectName={repository.name} onClose={() => {
                        const active = currentSubmission.current;
                        if (active.kind === 'pane' && active.request === request) leave();
                      }}
                        header={<></>} repositoryPicker={projectPicker} optionsScreen={screen === 'options'}
                        otherMachine={otherMachine} openedOnSessionId={openedOnSessionId} onSessionCreated={() => rememberNewMachine(machine.id)}
                        onBranchDropdownOpenChange={setBranchDropdownOpen} onSubmittingChange={submitting => {
                          const active = currentSubmission.current;
                          if (submitting) transition({ kind: 'pane', request });
                          else if (active.kind === 'pane' && active.request === request) transition({ kind: 'editing' });
                        }}
                        renderFooter={({ formId: paneFormId, submitting, blocked }: CreatePaneFooterState) => paneFooter(screen === 'main' && createPaneButton({ type: 'submit', form: paneFormId }, submitting || !!(machineUnavailable ?? blocked), submitting, machineUnavailable ?? blocked))} />)}
          </div>
        </div>
        {/* To's list floats in this layer, so the page neither clips it nor scrolls for it. */}
        <div ref={setLayer} className="pointer-events-none absolute inset-0 z-10" />
      </PortalContainerProvider>
    </div>
  );
}
