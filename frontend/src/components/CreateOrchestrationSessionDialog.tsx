import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, Pin } from 'lucide-react';
import type { CustomCommandResume } from '../../../shared/types/customCommandResume';
import type { OrchestrationSessionCreateInput, SessionRuntimes } from '../../../shared/types/orchestrationSession';
import { DEFAULT_PANE_CHAT_AGENT, PANE_CHAT_AGENT_LABELS, type PaneChatAgent } from '../../../shared/types/paneChat';
import { DEFAULT_SESSION_PROFILE } from '../../../shared/types/sessionProfile';
import { CONFIGURED_AGENT_IDS } from '../../../shared/agents';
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
import { firstMessageRequest, textBlocked } from './createNew/firstMessageDelivery';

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

/** A command OpenCode Sessions accept: `opencode` itself, after optional `NAME=value` or `env` prefixes. */
const DIRECT_OPENCODE_COMMAND = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:env\s+(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*)?(?:\S*[\\/])?opencode(?:\.exe)?(?:\s|$)/i;

/**
 * The app's default launch settings as offered for `agent`. OpenCode Sessions refuse wrappers and
 * custom resume, so those defaults are left out for OpenCode rather than offered and then refused.
 */
export function defaultLaunch(config: AppConfig | null, agent: PaneChatAgent): Pick<SessionCreationForm, 'launchCommand' | 'customResume'> {
  const launchCommand = config?.defaultSessionCommand ?? '';
  if (agent !== 'opencode') return { launchCommand, customResume: config?.defaultSessionResume ?? null };
  return { launchCommand: !launchCommand.trim() || DIRECT_OPENCODE_COMMAND.test(launchCommand.trim()) ? launchCommand : '', customResume: null };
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
  /** Reads another machine's runtimes; left out when the Session is created on the machine the app is on. */
  readRuntimes?: () => Promise<{ success: boolean; data?: Partial<SessionRuntimes> }>;
  /** More for the Advanced section: New's machine picker, when it shows the machine as one line. */
  advanced?: ReactNode;
}

interface SessionCreationForm {
  agent: PaneChatAgent;
  name: string;
  prompt: string;
  launchCommand: string;
  customResume: CustomCommandResume | null;
  profile: string;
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
    prompt: '',
    ...defaultLaunch(config, agent),
    profile: config?.defaultSessionProfile ?? DEFAULT_SESSION_PROFILE,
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

/**
 * A first message for the Session's agent and a name, both optional, then one collapsed Advanced section holding
 * everything else at its default: the agent (named on the collapsed row), where it runs, Start
 * pinned and the launch settings.
 */
export function OrchestrationSessionForm({ isOpen, onClose, onCreate, header, onSubmittingChange, machineName, machineId, environment, readRuntimes, advanced }: CreateOrchestrationSessionDialogProps) {
  // Null while the machine is being asked, so a prompt is not sent before it says how it delivers one.
  const [runtimes, setRuntimes] = useState<Partial<SessionRuntimes> | null>(null);
  const distributions = runtimes?.distributions ?? [];
  const [wslDistribution, setWslDistribution] = useState('');
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setWslDistribution('');
    setRuntimes(null);
    const read = readRuntimes ?? window.electronAPI?.orchestrationSessions?.runtimes;
    // A machine that can't say is taken as one from before it could: the prompt is sent as before.
    const settle = (answer: Partial<SessionRuntimes>) => { if (!cancelled) setRuntimes(answer); };
    if (!read) settle({});
    else void read().then(result => settle(result.success && result.data ? result.data : {}), () => settle({}));
    return () => { cancelled = true; };
  }, [isOpen, readRuntimes]);
  const [{ agent, name, prompt, launchCommand, customResume, profile, startPinned, error }, dispatch] = useReducer(sessionCreationReducer, null, config => initialSessionCreationForm(config, environment));
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const setPrompt = (text: string) => dispatch({ type: 'update', values: { prompt: text } });
  const composer = useComposerMenu({ draft: prompt, input: promptInput, setText: setPrompt, sessions: isOpen, hostId: machineId });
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

  // Why a typed prompt can't go with this Session, so Create waits instead of dropping it.
  const typed = prompt.trim().length > 0;
  const blocked = !typed ? undefined
    : firstMessageRequest({ message: prompt, customResume, launchEdited: userEditedLaunch.current }).blocked
      ?? textBlocked({
        here: !readRuntimes, machineName: machineName ?? 'the other machine', runtimes, chatTabsHere: config?.chatTabsEnabled === true,
        wsl: !!wslDistribution, agent, profile: false, launchCommand, customResume: null,
      });

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting || blocked) return;
    setIsSubmitting(true);
    onSubmittingChange?.(true);
    dispatch({ type: 'update', values: { error: null } });
    try {
      const defaults: Partial<AppConfig> = {};
      if (config?.defaultOrchestratorAgent !== agent) defaults.defaultOrchestratorAgent = agent;
      // Launch fields the person left alone are the defaults (filtered for OpenCode), not new ones.
      if (userEditedLaunch.current && (config?.defaultSessionCommand ?? '') !== launchCommand) defaults.defaultSessionCommand = launchCommand;
      if (userEditedLaunch.current && JSON.stringify(config?.defaultSessionResume ?? null) !== JSON.stringify(customResume)) defaults.defaultSessionResume = customResume;
      // Mentions travel as the references the agent reads, after the person's words.
      const request = firstMessageRequest({ message: prompt.trim() ? composer.prompt(prompt) : '', customResume, launchEdited: userEditedLaunch.current });
      await onCreate({
        agent,
        name: name.trim() || undefined,
        ...(request.openingPrompt ? { openingPrompt: request.openingPrompt } : {}),
        launchCommand,
        profile,
        customResume: request.customResume,
        runtime: wslDistribution ? 'wsl' : undefined,
        wslDistribution: wslDistribution || undefined,
        isPinned: startPinned,
      });
      // Defaults change only once a Session was created, so a refused launch is not offered again.
      if (Object.keys(defaults).length > 0) await updateConfig(defaults);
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
          <div>
            <label htmlFor="new-session-prompt" className="mb-1 block text-label font-medium text-text-primary">First message to {PANE_CHAT_AGENT_LABELS[agent]} (optional)</label>
            <div className="session-goal relative">
              <ComposerHighlight input={promptInput} text={prompt} marks={composer.marks} className="session-goal-text w-full rounded-input border px-input-x py-input-y" />
              <Textarea ref={promptInput} id="new-session-prompt" className="session-goal-text max-h-48 [field-sizing:content]" {...composer.inputProps} value={prompt} rows={3} fullWidth autoFocus
                placeholder={`Ask ${PANE_CHAT_AGENT_LABELS[agent]} to start on something. It is sent when the Session opens.`} aria-describedby={blocked ? 'new-session-prompt-blocked' : undefined}
                onChange={event => { composer.changed(event.currentTarget, 'inputType' in event.nativeEvent && event.nativeEvent.inputType === 'insertFromPaste'); setPrompt(event.currentTarget.value); }}
                onSelect={event => composer.caretMoved(event.currentTarget)}
                onBlur={() => composer.dismiss()}
                onKeyDown={event => { if (!isImeComposing(event)) composer.keyDown(event); }} />
              {composer.menu && <ChatComposerMenu id={composer.listId} menu={composer.menu} active={composer.active} onHover={composer.hover} onPick={composer.pick} />}
            </div>
            {blocked && <p id="new-session-prompt-blocked" role="status" data-testid="create-session-blocked" className="mt-1 text-sm text-text-secondary">{blocked}</p>}
          </div>
          <Input label="Session name (optional)" value={name} onChange={event => dispatch({ type: 'update', values: { name: event.target.value } })} placeholder="Named from your first message" fullWidth />
          <details className="group">
            <summary data-testid="create-session-advanced" className="flex cursor-default list-none items-center gap-1 rounded text-sm font-medium text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive [&::-webkit-details-marker]:hidden">
              <ChevronRight className="h-4 w-4 transition-transform group-open:rotate-90" aria-hidden="true" />
              <span>Advanced</span>
              <span className="ml-auto truncate pl-3 text-xs font-normal text-text-tertiary">{PANE_CHAT_AGENT_LABELS[agent]}{config?.defaultOrchestratorAgent === agent ? ' · default' : ''}</span>
            </summary>
            <div className="space-y-4 pt-4">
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
              {advanced}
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
              <div className="space-y-3 border-t border-border-primary pt-4">
                <div className="text-label font-medium text-text-primary">Launch command and behavior</div>
                <SessionLaunchFields
                  resume={customResume}
                  onResumeChange={value => { userEditedLaunch.current = true; dispatch({ type: 'update', values: { customResume: value } }); }}
                  command={launchCommand}
                  profile={profile}
                  customCommands={config?.customCommands}
                  onCommandChange={value => { userEditedLaunch.current = true; dispatch({ type: 'update', values: { launchCommand: value } }); }}
                  onProfileChange={value => { userEditedLaunch.current = true; dispatch({ type: 'update', values: { profile: value } }); }}
                />
              </div>
            </div>
          </details>
          {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
        </ModalBody>
        <ModalFooter className="shrink-0">
          <Button type="button" variant="secondary" disabled={isSubmitting} onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting} loadingText="Creating…" disabled={!!blocked} title={blocked}>{machineName ? `Create Session on ${machineName}` : 'Create Session'}</Button>
        </ModalFooter>
      </form>
  );
}
