import { useEffect, useMemo, useState } from 'react';
import { GitBranch, MessageSquare } from 'lucide-react';
import type { Project } from '../types/project';
import type { CreateSessionRequest } from '../../../shared/types/session';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { useAsOpened } from '../hooks/useAsOpened';
import { useMachineStates } from '../hooks/useMachineStates';
import type { MachineSelectOutcome } from '../hooks/useMachines';
import { nextOrchestrationSessionName } from '../../../shared/types/orchestrationSession';
import { LOCAL_MACHINE_ID } from '../../../shared/types/machineConnections';
import type { ProjectEnvironment } from '../../../shared/types/panels';
import type { MachineEntry, MachineOs } from '../utils/machineList';
import {
  createPaneOn,
  createSessionOn,
  lastNewMachineId,
  newMachines,
  readBranches,
  readRepositories,
  readRuntimes,
  readSessionNames,
  rememberNewMachine,
  startingNewMachineId,
  type NewMachine,
  type RepositoryOption,
} from '../utils/newOnMachine';
import { cn } from '../utils/cn';
import { openAfterSwitch, openCreatedPane, openCreatedSession, watchCreateDestination } from '../utils/openAfterSwitch';
import { rememberOnMachine } from '../utils/machineRowActions';
import { preventComposerMenuEscape } from './chatTab/useComposerMenu';
import { OrchestrationSessionForm } from './CreateOrchestrationSessionDialog';
import { CreateNewPage } from './createNew/CreateNewPage';
import { isProfilesEnabled, useConfigStore } from '../stores/configStore';
import { CreatePaneForm } from './CreateSessionDialog';
import { MachineMark } from './machines/MachineMark';
import { SegmentedControl } from './settings/SettingsControls';
import { Modal, ModalBody, ModalFooter, ModalHeader } from './ui/Modal';
import { Button } from './ui/Button';
import { Bone, Skeleton, TextBone, LoadingStatus, useSkeletonHold } from './ui/Skeleton';

export interface NewDialogProps {
  /** Create New (Profiles on) only: open as New Session (the + beside Sessions), else as last used. */
  initialMode?: 'session' | 'pane';
  /** Create New only: opened from a project's +, so it starts on this computer with `defaultProjectId` picked. */
  fromProject?: boolean;
  /** Create New only: counts the presses that asked for it, so one while it is open starts over as asked. */
  request?: number;
  /** The repositories of the machine the app is on. */
  projects: Project[];
  defaultProjectId?: number;
  /** The machine menu's list, for names, OS logos and colours, and to switch machines after a create. */
  machines: MachineEntry[];
  onSwitchMachine: (machine: MachineEntry) => Promise<MachineSelectOutcome>;
  onClose: () => void;
}

const KIND_OPTIONS = [
  { id: 'session', label: <span className="inline-flex items-center gap-1.5"><MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />Session</span> },
  { id: 'pane', label: <span className="inline-flex items-center gap-1.5"><GitBranch className="h-3.5 w-3.5" aria-hidden="true" />Pane</span> },
] as const;

const ENVIRONMENT_BY_OS = { macOS: 'macos', Windows: 'windows', Linux: 'linux' } satisfies Record<MachineOs, ProjectEnvironment>;

function MachinePicker({ machines, selectedId, lastUsedId, disabled, onPick }: {
  machines: NewMachine[];
  selectedId: string;
  lastUsedId: string | null;
  disabled: boolean;
  onPick: (machineId: string) => void;
}) {
  return <div>
    <div id="new-machine-label" className="mb-2 text-sm font-medium text-text-primary">Machine</div>
    <div role="radiogroup" aria-labelledby="new-machine-label" className="flex flex-wrap gap-2">
      {machines.map(machine => {
        const usable = machine.status === 'online';
        const selected = machine.id === selectedId;
        const note = machine.status === 'offline' ? 'offline'
          : machine.status === 'connecting' ? 'connecting'
            : machine.id === lastUsedId ? 'last used' : null;
        return <button
          key={machine.id}
          type="button"
          role="radio"
          aria-checked={selected}
          disabled={disabled || !usable}
          title={usable ? undefined : `${machine.name} is ${machine.status === 'offline' ? 'offline' : 'still connecting'}. New can create there once it answers.`}
          onClick={() => onPick(machine.id)}
          className={cn(
            'inline-flex h-8 items-center gap-2 rounded border pl-1.5 pr-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive',
            selected ? 'border-interactive bg-surface-selected text-text-primary' : 'border-border-primary text-text-secondary enabled:hover:bg-surface-hover enabled:hover:text-text-primary',
            !usable && 'opacity-40',
          )}
        >
          <MachineMark letters={machine.letters} slot={machine.slot} presence={usable ? 'solid' : 'dimmed'} size="sm" />
          <span>{machine.name}</span>
          {note && <span className="text-xs font-normal text-text-tertiary">{note}</span>}
        </button>;
      })}
    </div>
  </div>;
}

// One modal owns focus for both forms. The section + controls continue to use
// the standalone dialogs around these same forms.
export function NewDialog(props: NewDialogProps) {
  // With Profiles on (T-63 round 6), New is the New Session page in the main area; off, it stays as it was.
  const profiles = useConfigStore(state => isProfilesEnabled(state.config));
  return profiles ? <CreateNewPage {...props} /> : <ClassicNewDialog {...props} />;
}

function ClassicNewDialog({ projects, defaultProjectId, machines: entries, onSwitchMachine, onClose }: NewDialogProps) {
  const [kind, setKind] = useState<'session' | 'pane'>('session');
  const [openedProjectId] = useAsOpened(defaultProjectId);
  const [openedOnSessionId] = useAsOpened(useOrchestrationSessionStore(state => state.selectedSessionId));
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const [chosenRepository, setChosenRepository] = useState<{ machineId: string; id: number; name: string } | null>(null);
  const [otherRepositories, setOtherRepositories] = useState<{ machineId: string; list?: RepositoryOption[]; error?: string } | null>(null);
  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [lastUsedId] = useState(lastNewMachineId);
  const states = useMachineStates();
  const currentId = entries.find(entry => entry.active)?.id ?? LOCAL_MACHINE_ID;
  const machines = useMemo(() => states ? newMachines(states, entries, currentId) : [], [states, entries, currentId]);
  const machine = machines.find(candidate => candidate.id === pickedId && candidate.status === 'online')
    ?? machines.find(candidate => candidate.id === startingNewMachineId(machines));
  const machineId = machine?.id;
  const machineName = machine?.name;
  const onOtherMachine = machine !== undefined && !machine.current;
  const showPicker = machines.length > 1;

  useEffect(() => {
    if (kind !== 'pane' || !onOtherMachine || !machineId || !machineName) return;
    let live = true;
    setOtherRepositories({ machineId });
    readRepositories({ id: machineId, name: machineName }).then(
      list => { if (live) setOtherRepositories({ machineId, list }); },
      (cause: unknown) => { if (live) setOtherRepositories({ machineId, error: cause instanceof Error ? cause.message : `Could not read ${machineName}'s repositories.` }); },
    );
    return () => { live = false; };
  }, [kind, onOtherMachine, machineId, machineName, readAttempt]);

  const otherMachine = useMemo(() => onOtherMachine && machineId && machineName ? {
    listBranches: (projectId: number) => readBranches({ id: machineId, name: machineName }, projectId),
    create: async (request: CreateSessionRequest) => {
      const stayed = watchCreateDestination();
      const { reply, createdIds, stop } = await createPaneOn({ id: machineId }, request);
      if (reply.success && !stayed()) stop();
      else if (reply.success) void openAfterSwitch({ id: machineId, name: machineName }, entries, onSwitchMachine, () => openCreatedPane(createdIds)).finally(stop);
      return reply;
    },
  } : undefined, [onOtherMachine, machineId, machineName, entries, onSwitchMachine]);
  const otherRuntimes = useMemo(() => onOtherMachine && machineId && machineName
    ? () => readRuntimes({ id: machineId, name: machineName })
    : undefined, [onOtherMachine, machineId, machineName]);

  const repositories: RepositoryOption[] | undefined = !onOtherMachine ? projects
    : otherRepositories?.machineId === machineId ? otherRepositories?.list : undefined;
  const repository = repositories && (
    (chosenRepository?.machineId === machineId ? repositories.find(item => item.id === chosenRepository?.id) : undefined)
    ?? (chosenRepository ? repositories.find(item => item.name === chosenRepository.name) : undefined)
    ?? (!onOtherMachine ? repositories.find(item => item.id === openedProjectId) : undefined)
    ?? repositories[0]);
  const environment = machine?.os ? ENVIRONMENT_BY_OS[machine.os] : undefined;
  const repositoriesError = otherRepositories?.machineId === machineId ? otherRepositories?.error : undefined;
  const repositoriesHold = useSkeletonHold(kind === 'pane' && onOtherMachine && !repositories && !repositoriesError);

  const pick = (id: string) => {
    setBranchDropdownOpen(false);
    setPickedId(id);
    setReadAttempt(attempt => attempt + 1);
  };

  const header = <>
    <ModalHeader title="New" />
    <div className="space-y-4 px-6 pt-4">
      <SegmentedControl label="Create" value={kind} options={KIND_OPTIONS} disabled={isSubmitting} onChange={next => { setBranchDropdownOpen(false); setKind(next); }} />
      {showPicker && machine && <MachinePicker machines={machines} selectedId={machine.id} lastUsedId={lastUsedId} disabled={isSubmitting} onPick={pick} />}
    </div>
  </>;
  const formMachineName = showPicker ? machineName : undefined;

  const notice = (text: string) => <>
    {header}
    <ModalBody><p className={cn('text-sm text-text-secondary', repositoriesHold.reveal && 'skeleton-reveal')}>{text}</p></ModalBody>
    <ModalFooter><Button variant="secondary" className="focus-visible:ring-interactive" onClick={onClose}>Close</Button></ModalFooter>
  </>;

  return <Modal isOpen onClose={() => { if (!isSubmitting) onClose(); }} size="md" closeOnOverlayClick={false} closeOnEscape={!branchDropdownOpen && !isSubmitting} onEscapeKeyDown={preventComposerMenuEscape}>
    {!machine ? <>{header}<ModalBody>{null}</ModalBody></>
      : kind === 'session' ? <OrchestrationSessionForm key={machine.id} isOpen header={header} onClose={onClose} onSubmittingChange={setIsSubmitting}
        machineName={formMachineName} machineId={machine.id} environment={environment} readRuntimes={otherRuntimes}
        onCreate={async ({ name: requestedName, ...input }) => {
          if (onOtherMachine) {
            const stayed = watchCreateDestination();
            const name = requestedName || nextOrchestrationSessionName(await readSessionNames(machine));
            const sessionId = await createSessionOn(machine, { ...input, name, nameFromFirstMessage: !requestedName });
            rememberNewMachine(machine.id);
            // Without the memory the switch still works; openCreatedSession then selects it after the restore.
            await rememberOnMachine(machine.id, { kind: 'session', id: sessionId, name }).catch(() => undefined);
            onClose();
            if (stayed()) void openAfterSwitch(machine, entries, onSwitchMachine, () => openCreatedSession(sessionId));
            return;
          }
          if (!window.electronAPI?.orchestrationSessions) throw new Error('This host does not support Sessions.');
          const store = useOrchestrationSessionStore.getState();
          await store.load();
          const name = requestedName || nextOrchestrationSessionName(useOrchestrationSessionStore.getState().sessions);
          await store.create({ ...input, name, nameFromFirstMessage: !requestedName });
          rememberNewMachine(machine.id);
          useSessionStore.getState().setActiveSession(null);
          useNavigationStore.getState().navigateToPaneChat();
          onClose();
        }} />
      : repositoriesError ? notice(repositoriesError)
      : repositoriesHold.holding ? <>
        {header}
        <ModalBody className="p-0">
          <LoadingStatus label={`Reading ${machine.name}'s repositories`} />
          <Skeleton>
            <div className="px-6 pt-4">
              <div className="mb-2 text-sm font-medium leading-5"><TextBone text="Repository" /></div>
              <div className="flex h-[38px] items-center rounded border border-border-primary px-3"><Bone className="h-3.5 w-36" /></div>
            </div>
            <div className="pane-glass-divider border-b border-border-primary px-6 pb-5 pt-6">
              <div className="mb-2 flex items-center gap-2 text-sm font-medium leading-5"><Bone className="h-4 w-4" /><TextBone text="Base Branch" /></div>
              <div className="flex h-[38px] items-center gap-2 rounded-md border border-border-primary px-3"><Bone className="h-4 w-4 shrink-0" /><Bone className="h-3.5 w-28" /></div>
              <p className="mt-2 text-xs"><TextBone text="Remote branches will automatically track the remote for git pull/push." /></p>
            </div>
            <div className="pane-glass-divider border-b border-border-primary px-6 pb-5 pt-6">
              <div className="mb-2 text-sm font-medium leading-5"><TextBone text="Pane Name" /></div>
              <div className="h-[38px] rounded-input border border-border-primary" />
            </div>
          </Skeleton>
        </ModalBody>
        <ModalFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Skeleton><Bone className="h-9 w-40 rounded-button" /></Skeleton>
        </ModalFooter>
      </>
      : repository ? <CreatePaneForm key={machine.id} isOpen openedOnSessionId={openedOnSessionId} projectId={repository.id} projectName={repository.name} onClose={onClose} header={header}
        machineName={formMachineName} otherMachine={otherMachine} onSessionCreated={() => rememberNewMachine(machine.id)}
        onBranchDropdownOpenChange={setBranchDropdownOpen} onSubmittingChange={setIsSubmitting} repositoryPicker={
          <div className={cn('px-6 pt-4', repositoriesHold.reveal && 'skeleton-reveal')}>
            <label htmlFor="new-pane-repository" className="mb-2 block text-sm font-medium text-text-primary">Repository</label>
            <select id="new-pane-repository" value={repository.id} disabled={isSubmitting} onChange={event => {
              const next = repositories?.find(item => item.id === Number(event.target.value));
              setBranchDropdownOpen(false);
              if (next) setChosenRepository({ machineId: machine.id, id: next.id, name: next.name });
            }} className="w-full rounded border border-border-primary bg-bg-primary px-3 py-2 text-sm text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
              {repositories?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
        } />
      : !onOtherMachine ? notice('A Pane needs a repository. Add one with the + beside Projects.')
      : notice(`${machine.name} has no repositories yet. Switch to ${machine.name} and add one with the + beside Projects.`)}
  </Modal>;
}
