import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { Pin } from 'lucide-react';
import type { CustomCommandResume } from '../../../shared/types/customCommandResume';
import type { OrchestrationSessionCreateInput } from '../../../shared/types/orchestrationSession';
import { DEFAULT_PANE_CHAT_AGENT, PANE_CHAT_AGENT_LABELS, PANE_ONE_TIME_PROMPT_OPENING, type PaneChatAgent } from '../../../shared/types/paneChat';
import { DEFAULT_SESSION_PROFILE, type SessionInstructionMode } from '../../../shared/types/sessionProfile';
import { CONFIGURED_AGENT_IDS, configuredAgent, type ConfiguredAgentId } from '../../../shared/agents';
import type { ProjectEnvironment } from '../../../shared/types/panels';
import type { AppConfig } from '../../../shared/types/config';
import { useConfigStore } from '../stores/configStore';
import { visibleAgentPresets } from '../utils/agentPresets';
import { cn } from '../utils/cn';
import { Modal, ModalBody, ModalFooter, ModalHeader } from './ui/Modal';
import { Button } from './ui/Button';
import { Input, Textarea } from './ui/Input';
import { Toggle } from './ui/Toggle';
import { SessionLaunchFields } from './SessionLaunchFields';

import { ChatComposerMenu } from './chatTab/ChatComposerMenu';
import { ComposerHighlight } from './chatTab/ComposerHighlight';
import { preventComposerMenuEscape, useComposerMenu } from './chatTab/useComposerMenu';
import './chatTab/chatTab.css';
import { isImeComposing } from '../utils/ime';

const SESSION_AGENT_OPTIONS: ReadonlyArray<{ id: PaneChatAgent; label: string }> = CONFIGURED_AGENT_IDS.map(id => ({ id, label: PANE_CHAT_AGENT_LABELS[id] }));

function availableSessionAgents(wsl = false, environment?: ProjectEnvironment): ReadonlyArray<{ id: PaneChatAgent; label: string }> {
  if (wsl) return SESSION_AGENT_OPTIONS;
  const visible = new Set(visibleAgentPresets(environment).map(preset => preset.id));
  return SESSION_AGENT_OPTIONS.filter(option => visible.has(option.id));
}

function supportedSessionAgent(preferred?: PaneChatAgent, environment?: ProjectEnvironment): PaneChatAgent {
  const options = availableSessionAgents(false, environment);
  if (preferred && options.some(option => option.id === preferred)) return preferred;
  return options[0]?.id ?? DEFAULT_PANE_CHAT_AGENT;
}

/**
 * The executable a launch command runs: its first word after optional `NAME=value` or `env`
 * prefixes, without its folder or `.exe`.
 */
const COMMAND_EXECUTABLE = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:env\s+(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*)?(?:\S*[\\/])?([^\s\\/]+?)(?:\.exe)?(?:\s|$)/i;

/** The configured agent whose executable `command` runs; none for a wrapper or an empty command. */
export function commandAgent(command: string): ConfiguredAgentId | undefined {
  const executable = COMMAND_EXECUTABLE.exec(command.trim())?.[1]?.toLowerCase();
  return executable ? CONFIGURED_AGENT_IDS.find(id => configuredAgent(id).executables.includes(executable)) : undefined;
}

/**
 * The app's default launch settings as offered for `agent`. The one saved command (Settings) is
 * left out when it runs another agent's executable, so picking an agent never starts a different
 * one (#2023); the agent's own default command is used instead. OpenCode Sessions refuse wrappers
 * and custom resume, so those defaults are left out for OpenCode rather than offered and then refused.
 */
export function defaultLaunch(config: AppConfig | null, agent: PaneChatAgent): Pick<SessionCreationForm, 'launchCommand' | 'customResume'> {
  const launchCommand = config?.defaultSessionCommand ?? '';
  const runs = commandAgent(launchCommand);
  if (runs && runs !== agent) return { launchCommand: '', customResume: null };
  if (agent !== 'opencode') return { launchCommand, customResume: config?.defaultSessionResume ?? null };
  return { launchCommand: !launchCommand.trim() || runs === agent ? launchCommand : '', customResume: null };
}

/** The name is left out when the person did not type one. */
export type SessionCreateRequest = Omit<OrchestrationSessionCreateInput, 'name'> & { name?: string };

interface CreateOrchestrationSessionDialogProps {
  onSubmittingChange?: (submitting: boolean) => void;
  header?: ReactNode;
  isOpen: boolean;
  onClose: () => void;
  onCreate: (request: SessionCreateRequest) => Promise<void>;
  /** The machine the Session is created on, named on the Create button when New offers several. */
  machineName?: string;
  machineId?: string;
  /** That machine's OS, which decides the agents offered; this computer's when left out. */
  environment?: ProjectEnvironment;
  /** Reads that machine's WSL distributions; the active host's when left out. */
  readRuntimes?: () => Promise<{ success: boolean; data?: { distributions: string[] } }>;
}

interface SessionCreationForm {
  agent: PaneChatAgent;
  name: string;
  goal: string;
  launchCommand: string;
  customResume: CustomCommandResume | null;
  profile: string;
  instructionMode: SessionInstructionMode;
  startPinned: boolean;
  error: string | null;
}

type SessionCreationAction =
  | { type: 'reset'; config: AppConfig | null; environment?: ProjectEnvironment }
  | { type: 'update'; values: Partial<SessionCreationForm> };

function initialSessionCreationForm(config: AppConfig | null, environment?: ProjectEnvironment): SessionCreationForm {
  const agent = supportedSessionAgent(config?.defaultOrchestratorAgent, environment);
  return {
    agent,
    name: '',
    goal: '',
    ...defaultLaunch(config, agent),
    profile: config?.defaultSessionProfile ?? DEFAULT_SESSION_PROFILE,
    instructionMode: config?.defaultSessionInstructionMode ?? 'standard',
    startPinned: config?.defaultSessionPinned ?? false,
    error: null,
  };
}

function sessionCreationReducer(state: SessionCreationForm, action: SessionCreationAction): SessionCreationForm {
  return action.type === 'reset' ? initialSessionCreationForm(action.config, action.environment) : { ...state, ...action.values };
}

export function CreateOrchestrationSessionDialog(props: CreateOrchestrationSessionDialogProps) {
  return <Modal isOpen={props.isOpen} onClose={props.onClose} size="md" ariaLabel="Create Session" onEscapeKeyDown={preventComposerMenuEscape}>
    <OrchestrationSessionForm {...props} />
  </Modal>;
}

export function OrchestrationSessionForm({ isOpen, onClose, onCreate, header, onSubmittingChange, machineName, machineId, environment, readRuntimes }: CreateOrchestrationSessionDialogProps) {
  const [distributions, setDistributions] = useState<string[]>([]);
  const [wslDistribution, setWslDistribution] = useState('');
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setWslDistribution('');
    setDistributions([]);
    const runtimes = readRuntimes ?? window.electronAPI?.orchestrationSessions?.runtimes;
    void runtimes?.().then(result => {
      if (!cancelled && result.success) setDistributions(result.data?.distributions ?? []);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [isOpen, readRuntimes]);
  const [{ agent, name, goal, launchCommand, customResume, profile, instructionMode, startPinned, error }, dispatch] = useReducer(sessionCreationReducer, null, config => initialSessionCreationForm(config, environment));
  const goalInput = useRef<HTMLTextAreaElement>(null);
  const setGoal = (text: string) => dispatch({ type: 'update', values: { goal: text } });
  const composer = useComposerMenu({ draft: goal, input: goalInput, setText: setGoal, sessions: isOpen, hostId: machineId });
  const userEditedLaunch = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const config = useConfigStore(state => state.config);
  const fetchConfig = useConfigStore(state => state.fetchConfig);
  const updateConfig = useConfigStore(state => state.updateConfig);
  const userSelectedAgent = useRef(false);
  const userToggledPinned = useRef(false);

  useEffect(() => {
    if (!isOpen || userSelectedAgent.current) return;
    dispatch({ type: 'update', values: { agent: wslDistribution
      ? config?.defaultOrchestratorAgent ?? DEFAULT_PANE_CHAT_AGENT
      : supportedSessionAgent(config?.defaultOrchestratorAgent, environment) } });
  }, [isOpen, wslDistribution, config?.defaultOrchestratorAgent, environment]);

  useEffect(() => {
    if (!isOpen) return;
    userSelectedAgent.current = false;
    userEditedLaunch.current = false;
    userToggledPinned.current = false;
    const savedConfig = useConfigStore.getState().config;
    dispatch({ type: 'reset', config: savedConfig, environment });
    if (!savedConfig) {
      void fetchConfig().then(nextConfig => {
        if (!userSelectedAgent.current) dispatch({ type: 'update', values: { agent: supportedSessionAgent(nextConfig.defaultOrchestratorAgent, environment) } });
        if (!userToggledPinned.current) dispatch({ type: 'update', values: { startPinned: nextConfig.defaultSessionPinned ?? false } });
        if (!userEditedLaunch.current) {
          dispatch({ type: 'update', values: {
            ...defaultLaunch(nextConfig, supportedSessionAgent(nextConfig.defaultOrchestratorAgent, environment)),
            profile: nextConfig.defaultSessionProfile ?? DEFAULT_SESSION_PROFILE,
            instructionMode: nextConfig.defaultSessionInstructionMode ?? 'standard',
          } });
        }
      }).catch(() => undefined);
    }
  }, [fetchConfig, isOpen, environment]);

  // Until the person edits the launch fields, they show the app defaults that suit the chosen agent.
  useEffect(() => {
    if (!isOpen || userEditedLaunch.current) return;
    dispatch({ type: 'update', values: defaultLaunch(config, agent) });
  }, [isOpen, agent, config]);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;
    setIsSubmitting(true);
    onSubmittingChange?.(true);
    dispatch({ type: 'update', values: { error: null } });
    try {
      const prompt = composer.prompt(goal).trim();
      const hasMentions = prompt !== goal.trim();
      await onCreate({
        agent,
        name: name.trim() || undefined,
        goal: goal.trim() || undefined,
        ...(hasMentions && (customResume ? { context: prompt } : { openingPrompt: `${PANE_ONE_TIME_PROMPT_OPENING} when this Session was created. The user entered:\n\n${prompt}` })),
        launchCommand,
        profile,
        instructionMode,
        customResume,
        runtime: wslDistribution ? 'wsl' : undefined,
        wslDistribution: wslDistribution || undefined,
        isPinned: startPinned,
      });
      // The agent becomes the default only once a Session was created, so a refused one is not offered again.
      // Launch fields edited here are this Session's only: the default command and resume change in Settings (#2023).
      if (config?.defaultOrchestratorAgent !== agent) await updateConfig({ defaultOrchestratorAgent: agent });
    } catch (cause) {
      dispatch({ type: 'update', values: { error: cause instanceof Error ? cause.message : 'Failed to create Session' } });
    } finally {
      setIsSubmitting(false);
      onSubmittingChange?.(false);
    }
  };

  return (
      <form onSubmit={submit} className="flex min-h-0 flex-col">
        {header ?? <ModalHeader title="Create Session" />}
        <ModalBody className="min-h-0 space-y-4">
          <Input label="Session name (optional)" value={name} onChange={event => dispatch({ type: 'update', values: { name: event.target.value } })} placeholder="Named from your first message" autoFocus fullWidth />
          <div>
            <label htmlFor="new-session-goal" className="mb-1 block text-label font-medium text-text-primary">What is this Session for? (optional)</label>
            <div className="session-goal relative">
              <ComposerHighlight input={goalInput} text={goal} marks={composer.marks} className="session-goal-text w-full rounded-input border px-input-x py-input-y" />
              <Textarea ref={goalInput} id="new-session-goal" className="session-goal-text" {...composer.inputProps} value={goal} rows={2} fullWidth
                onChange={event => { composer.changed(event.currentTarget, 'inputType' in event.nativeEvent && event.nativeEvent.inputType === 'insertFromPaste'); setGoal(event.currentTarget.value); }}
                onSelect={event => composer.caretMoved(event.currentTarget)}
                onBlur={() => composer.dismiss()}
                onKeyDown={event => { if (!isImeComposing(event)) composer.keyDown(event); }} />
              {composer.menu && <ChatComposerMenu id={composer.listId} menu={composer.menu} active={composer.active} onHover={composer.hover} onPick={composer.pick} />}
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-label font-medium text-text-primary">Choose an agent</legend>
            <div className="grid gap-2" role="radiogroup" aria-label="Session agent">
              {availableSessionAgents(Boolean(wslDistribution), environment).map(option => {
                const selected = agent === option.id;
                const isDefault = config?.defaultOrchestratorAgent === option.id;
                return (
                  <label
                    key={option.id}
                    data-testid={`create-session-agent-${option.id}`}
                    htmlFor={`create-session-agent-input-${option.id}`}
                    className={cn(
                      'flex cursor-default items-center justify-between rounded border px-3 py-2 text-left text-sm transition-colors focus-within:outline-none focus-within:ring-2 focus-within:ring-interactive',
                      selected ? 'border-interactive bg-surface-selected text-text-primary' : 'border-border-primary text-text-secondary hover:bg-surface-hover hover:text-text-primary',
                    )}
                  >
                    <input
                      id={`create-session-agent-input-${option.id}`}
                      type="radio"
                      name="orchestration-session-agent"
                      value={option.id}
                      aria-label={option.label}
                      checked={selected}
                      onChange={() => {
                        userSelectedAgent.current = true;
                        dispatch({ type: 'update', values: { agent: option.id } });
                      }}
                      className="sr-only"
                    />
                    <span>{option.label}</span>
                    {isDefault && <span className="text-[11px] text-text-muted">Default</span>}
                  </label>
                );
              })}
            </div>
          </fieldset>
          {distributions.length > 0 && (
            <div className="space-y-2">
              <label htmlFor="session-runtime" className="text-label font-medium text-text-primary">Run agent in</label>
              <select id="session-runtime" value={wslDistribution} onChange={event => {
                setWslDistribution(event.target.value);
                if (!event.target.value) dispatch({ type: 'update', values: { agent: supportedSessionAgent(agent, environment) } });
              }} disabled={isSubmitting}
                className="w-full rounded border border-border-primary bg-surface-primary px-3 py-2 text-sm text-text-primary focus:ring-2 focus:ring-interactive">
                <option value="">Windows</option>
                {distributions.map(distribution => <option key={distribution} value={distribution}>WSL · {distribution}</option>)}
              </select>
              {wslDistribution && <p className="text-xs text-text-secondary">The agent must be installed in this distribution.</p>}
            </div>
          )}
          <div className="flex items-center gap-3">
            <Pin className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-text-primary">Start pinned</div>
              <div className="mt-0.5 text-xs text-text-secondary">Show this Session in the pinned section immediately.</div>
            </div>
            <Toggle
              checked={startPinned}
              aria-label="Start pinned"
              size="sm"
              onChange={checked => {
                userToggledPinned.current = true;
                dispatch({ type: 'update', values: { startPinned: checked } });
                void updateConfig({ defaultSessionPinned: checked }).catch(() => undefined);
              }}
            />
          </div>
          <details className="space-y-3">
            <summary className="cursor-default text-sm font-medium text-text-secondary transition-colors hover:text-text-primary">Launch command and behavior</summary>
            <SessionLaunchFields
              resume={customResume}
              onResumeChange={value => { userEditedLaunch.current = true; dispatch({ type: 'update', values: { customResume: value } }); }}
              command={launchCommand}
              profile={profile}
              instructionMode={instructionMode}
              customCommands={config?.customCommands}
              onCommandChange={value => { userEditedLaunch.current = true; dispatch({ type: 'update', values: { launchCommand: value } }); }}
              onProfileChange={values => { userEditedLaunch.current = true; dispatch({ type: 'update', values }); }}
            />
          </details>
          {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
        </ModalBody>
        <ModalFooter className="shrink-0">
          <Button type="button" variant="secondary" disabled={isSubmitting} onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting} loadingText="Creating…">{machineName ? `Create Session on ${machineName}` : 'Create Session'}</Button>
        </ModalFooter>
      </form>
  );
}
