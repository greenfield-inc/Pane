// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configuredAgent, type ConfiguredAgentId } from '../../../shared/agents';
import type { AppConfig } from '../../../shared/types/config';
import type { CustomCommandResume } from '../../../shared/types/customCommandResume';
import { useConfigStore } from '../stores/configStore';
import { visibleAgentPresets } from '../utils/agentPresets';
import { commandAgent, CreateOrchestrationSessionDialog, defaultLaunch, type SessionCreateRequest } from './CreateOrchestrationSessionDialog';

// Two agents offered on Linux that accept any launch command (OpenCode refuses wrappers).
const [first, second] = visibleAgentPresets('linux').map(preset => preset.id).filter((id): id is ConfiguredAgentId => id !== 'opencode');
const executable = (id: ConfiguredAgentId) => configuredAgent(id).executables[0];
const RESUME: CustomCommandResume = { mode: 'reported', initialTemplate: '{command}', resumeTemplate: '{command} --resume {sessionId}' };
const savedCommand = `${executable(first)} --model saved`;
type UpdateConfig = ReturnType<typeof useConfigStore.getState>['updateConfig'];

function appConfig(values: Partial<AppConfig>): AppConfig {
  // SAFETY: the form reads only the launch, agent and Session fields set here.
  return { defaultOrchestratorAgent: first, defaultSessionCommand: savedCommand, defaultSessionResume: RESUME, ...values } as AppConfig;
}

describe('commandAgent', () => {
  it('names the agent whose executable a command runs, after env prefixes and folders', () => {
    expect(commandAgent(savedCommand)).toBe(first);
    expect(commandAgent(`FOO=1 env BAR=2 /usr/local/bin/${executable(second)} --flag`)).toBe(second);
    expect(commandAgent(`C:\\Tools\\${executable(second)}.exe`)).toBe(second);
  });

  it('names no agent for a wrapper or an empty command', () => {
    expect(commandAgent('my-launcher run profile')).toBeUndefined();
    expect(commandAgent('')).toBeUndefined();
  });
});

describe('defaultLaunch (#2023)', () => {
  it('offers the saved command and its resume to the agent it was made for', () => {
    expect(defaultLaunch(appConfig({}), first)).toEqual({ launchCommand: savedCommand, customResume: RESUME });
  });

  it('falls back to the selected agent\'s default instead of another agent\'s command', () => {
    expect(defaultLaunch(appConfig({}), second)).toEqual({ launchCommand: '', customResume: null });
  });

  it('keeps a wrapper command for any agent, since it names none', () => {
    expect(defaultLaunch(appConfig({ defaultSessionCommand: 'my-launcher run' }), second)).toEqual({ launchCommand: 'my-launcher run', customResume: RESUME });
  });
});

describe('Create Session dialog launch command (#2023)', () => {
  let root: Root;
  let container: HTMLDivElement;
  let updateConfig: ReturnType<typeof vi.fn<UpdateConfig>>;
  let onCreate: ReturnType<typeof vi.fn<(request: SessionCreateRequest) => Promise<void>>>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    updateConfig = vi.fn<UpdateConfig>(async () => appConfig({}));
    onCreate = vi.fn(async () => undefined);
    useConfigStore.setState({ config: appConfig({}), updateConfig });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function mount() {
    act(() => root.render(<CreateOrchestrationSessionDialog isOpen environment="linux" onClose={() => undefined} onCreate={onCreate} />));
  }

  function commandInput(): HTMLInputElement {
    const label = [...document.querySelectorAll('label')].find(item => item.textContent === 'Custom command and arguments');
    const input = label && document.querySelector(`#${CSS.escape(label.htmlFor)}`);
    if (!(input instanceof HTMLInputElement)) throw new Error('No launch command input');
    return input;
  }

  function type(input: HTMLInputElement, value: string) {
    // React tracks the value through the prototype setter, so set it there before the input event.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    act(() => { input.dispatchEvent(new Event('input', { bubbles: true })); });
  }

  function pickAgent(id: ConfiguredAgentId) {
    const radio = document.querySelector(`#create-session-agent-input-${id}`);
    if (!(radio instanceof HTMLInputElement)) throw new Error(`No radio for ${id}`);
    act(() => radio.click());
  }

  async function submit() {
    const form = document.querySelector('form');
    await act(async () => { form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  }

  it('creates the Session with an edited command and leaves the saved default unchanged', async () => {
    mount();
    expect(commandInput().value).toBe(savedCommand);
    type(commandInput(), `${executable(first)} --model edited`);
    await submit();
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ agent: first, launchCommand: `${executable(first)} --model edited` }));
    expect(updateConfig).not.toHaveBeenCalled();
    expect(useConfigStore.getState().config?.defaultSessionCommand).toBe(savedCommand);
  });

  it('does not carry the saved command to another agent', async () => {
    mount();
    pickAgent(second);
    expect(commandInput().value).toBe('');
    await submit();
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ agent: second, launchCommand: '', customResume: null }));
    // Only the picked agent becomes the default; the launch command stays as Settings has it.
    expect(updateConfig).toHaveBeenCalledTimes(1);
    expect(updateConfig).toHaveBeenCalledWith({ defaultOrchestratorAgent: second });
  });

  it('offers the saved command again on switching back to its agent', () => {
    mount();
    pickAgent(second);
    pickAgent(first);
    expect(commandInput().value).toBe(savedCommand);
  });
});
