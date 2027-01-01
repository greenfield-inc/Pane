// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateConfigRequest } from '../../../shared/types/config';
import { useConfigStore } from '../stores/configStore';
import { CreateOrchestrationSessionDialog, type SessionCreateRequest } from './CreateOrchestrationSessionDialog';

const realUpdateConfig = useConfigStore.getState().updateConfig;

describe('New Session dialog (#2023)', () => {
  let root: Root;
  let container: HTMLDivElement;
  const created: SessionCreateRequest[] = [];

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    created.length = 0;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    useConfigStore.setState({ config: null, updateConfig: realUpdateConfig });
  });

  const mount = () => act(async () => root.render(
    <CreateOrchestrationSessionDialog isOpen onClose={() => undefined} onCreate={async request => { created.push(request); }} environment="linux" />,
  ));
  const commandField = () => {
    const label = [...document.querySelectorAll('label')].find(item => item.textContent === 'Custom command and arguments');
    if (!label || !(label.control instanceof HTMLInputElement)) throw new Error('No custom command field');
    return label.control;
  };
  const radio = (agent: string) => {
    const input = document.querySelector<HTMLInputElement>(`[data-testid="create-session-agent-${agent}"] input`);
    if (!input) throw new Error(`No agent radio for ${agent}`);
    return input;
  };
  const type = (text: string) => act(() => {
    const field = commandField();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  const submit = () => act(async () => {
    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

  it('switches the launch field between agents\' own defaults and keeps an edit to the agent it was typed for', async () => {
    useConfigStore.setState({ config: { defaultOrchestratorAgent: 'claude', defaultSessionCommands: { claude: 'claude --x' } } });
    await mount();
    expect(commandField().value).toBe('claude --x');
    // Switching to an agent without a saved default shows none, never Claude's.
    act(() => radio('codex').click());
    expect(commandField().value).toBe('');
    type('codex --typed');
    // An agent the person did not edit for shows its own default again.
    act(() => radio('claude').click());
    expect(commandField().value).toBe('claude --x');
    // The edited agent keeps its edit.
    act(() => radio('codex').click());
    expect(commandField().value).toBe('codex --typed');
  });

  it('creates with a typed launch command but saves no launch default', async () => {
    const updateConfig = vi.fn(async (_updates: UpdateConfigRequest) => ({}));
    useConfigStore.setState({
      config: { defaultOrchestratorAgent: 'claude', defaultSessionCommands: { claude: 'claude --x' } },
      updateConfig,
    });
    await mount();
    act(() => radio('codex').click());
    type('codex --typed');
    await submit();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ agent: 'codex', launchCommand: 'codex --typed' });
    // The agent picked on its own still becomes the default; the launch command does not.
    expect(updateConfig.mock.calls).toEqual([[{ defaultOrchestratorAgent: 'codex' }]]);
  });

  it('sends a saved wrapper command when the dialog is left untouched', async () => {
    useConfigStore.setState({ config: { defaultOrchestratorAgent: 'claude', defaultSessionCommand: 'agent-farm run acme/orchestrator' } });
    await mount();
    expect(commandField().value).toBe('agent-farm run acme/orchestrator');
    await submit();
    expect(created[0]).toMatchObject({ agent: 'claude', launchCommand: 'agent-farm run acme/orchestrator' });
  });

  it.each([
    ['saved for every agent', 'codex', { defaultSessionCommand: 'agent-farm run greenfield/orchestrator:codex' }],
    ['saved for Codex', 'codex', { defaultSessionCommands: { codex: 'agent-farm run greenfield/orchestrator' } }],
    ['saved for Claude', 'claude', { defaultSessionCommands: { claude: 'agent-farm run greenfield/product-researcher' } }],
  ] as const)('leaves an untouched profile %s to the computer, which knows the agent it runs', async (_, agent, saved) => {
    useConfigStore.setState({ config: { defaultOrchestratorAgent: agent, ...saved } });
    await mount();
    await submit();
    expect(created[0].agent).toBe(agent);
    expect(created[0].launchCommand).toBeUndefined();
    expect(created[0].customResume).toBeUndefined();
  });

  it('leaves the saved profile to the computer when only the Session behavior was edited', async () => {
    useConfigStore.setState({ config: { defaultOrchestratorAgent: 'codex', defaultSessionCommand: 'agent-farm run greenfield/orchestrator:codex' } });
    await mount();
    const press = (name: string) => act(async () => [...document.querySelectorAll('button')].find(item => item.textContent === name)!.click());
    await press('Edit behavior…');
    await press('Save behavior');
    await submit();
    expect(created[0].launchCommand).toBeUndefined();
  });

  it('sends a command typed over a saved profile, and a cleared one as none', async () => {
    useConfigStore.setState({ config: { defaultOrchestratorAgent: 'codex', defaultSessionCommand: 'agent-farm run greenfield/orchestrator:codex' } });
    await mount();
    type('codex --typed');
    await submit();
    type('');
    await submit();
    expect(created.map(request => request.launchCommand)).toEqual(['codex --typed', '']);
  });

  it('keeps a cleared launch command from wiping the saved default', async () => {
    const updateConfig = vi.fn(async (_updates: UpdateConfigRequest) => ({}));
    useConfigStore.setState({
      config: { defaultOrchestratorAgent: 'claude', defaultSessionCommand: 'claude --x' },
      updateConfig,
    });
    await mount();
    type('');
    await submit();
    expect(created[0]).toMatchObject({ agent: 'claude', launchCommand: '' });
    expect(updateConfig).not.toHaveBeenCalled();
  });
});
