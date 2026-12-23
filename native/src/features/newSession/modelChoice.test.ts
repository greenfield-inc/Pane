import { describe, expect, it } from 'vitest';

import type { SessionChoice } from '@shared/newSession/sessionChoices';
import type { AgentFarmProfileEntry } from '@shared/types/agentFarmProfiles';
import type { SessionRuntimes } from '@shared/types/orchestrationSession';

import { modelChoice } from './modelChoice';
import type { MachineRead } from './sessionOptions';

const claude: SessionChoice = { key: 'agent:claude', group: 'agents', label: 'Claude', detail: 'Opus 5.6 · nothing added', agent: 'claude' };
const codex: SessionChoice = { key: 'agent:codex', group: 'agents', label: 'Codex', detail: 'GPT-6.3 Astra · nothing added', agent: 'codex' };
const cursor: SessionChoice = { key: 'other:cursor', group: 'other', label: 'Cursor', detail: 'Starts directly', agent: 'cursor' };
const orchestrator: SessionChoice = { key: 'profile:greenfield/orchestrator', group: 'profiles', label: 'Orchestrator', detail: 'greenfield/orchestrator · Claude', agent: 'claude', profileRef: 'greenfield/orchestrator' };
const writer: SessionChoice = { key: 'profile:acme/writer', group: 'profiles', label: 'Writer', detail: 'acme/writer · Claude', agent: 'claude', profileRef: 'acme/writer' };

const profiles: AgentFarmProfileEntry[] = [
  { ref: 'greenfield/orchestrator', plugin: 'greenfield', version: '1', harness: 'claude', hidden: false, defaultVariant: 'claude',
    variants: [{ name: 'claude', model: 'claude-opus-5-6', effort: 'high' }, { name: 'codex', model: 'gpt-6.3-astra', effort: 'high' }] },
  { ref: 'acme/writer', plugin: 'acme', version: '1', harness: 'claude', hidden: false, model: 'claude-sonnet-5-5' },
];

const claudeChoices = {
  model: { id: 'model', name: 'Model', category: 'model', currentValue: 'haiku', options: [{ value: 'default', name: 'Default (recommended)' }, { value: 'sonnet', name: 'Sonnet 5.5' }, { value: 'haiku', name: 'Haiku 5.5' }] },
  effort: { id: 'effort', name: 'Effort', category: 'effort', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
};
const withChoices: MachineRead<SessionRuntimes> = { data: { distributions: [], chatTabs: true, chatChoices: { claude: claudeChoices } } };
const older: MachineRead<SessionRuntimes> = { data: { distributions: [], chatTabs: true } };

const pick = (to: SessionChoice, change: Partial<Parameters<typeof modelChoice>[0]> = {}) =>
  modelChoice({ to, profiles, runtimes: withChoices, inChat: true, machineName: 'Mac mini', remembered: {}, ...change });

describe('the model New Session starts with', () => {
  it('offers the computer\'s list for Claude, starting on the default, and sends nothing until one is picked', () => {
    const made = pick(claude);
    expect(made).toMatchObject({ kind: 'agent', label: 'Opus 5.6', input: {} });
    // The default is checked, not the model the computer's last chat happened to use.
    expect(made.kind === 'agent' && made.controls?.model?.currentValue).toBe('default');
    expect(made.kind === 'agent' && made.controls?.effort?.currentValue).toBe('');    // Without a Default entry, the one named as Pane's own Claude profile's model is.
    const named = { ...claudeChoices.model, options: [{ value: 'opus', name: 'Opus 5.6' }, { value: 'sonnet', name: 'Sonnet 5.5 (recommended)' }] };
    const plain = pick(claude, { runtimes: { data: { distributions: [], chatTabs: true, chatChoices: { claude: { model: named } } } } });
    expect(plain.kind === 'agent' && plain.controls?.model?.currentValue).toBe('opus');
  });

  it('starts on the model and effort last picked for that agent on this phone, and sends them', () => {
    const made = pick(claude, { remembered: { models: { claude: { model: 'sonnet', effort: 'low' } } } });
    expect(made).toMatchObject({ kind: 'agent', label: 'Sonnet 5.5 · Low', input: { model: 'sonnet', effort: 'low' } });    // Default clears a remembered effort: the agent picks its own for the model.
    const cleared = pick(claude, { remembered: { models: { claude: { model: 'sonnet', effort: '' } } } });
    expect(cleared).toMatchObject({ label: 'Sonnet 5.5', input: { model: 'sonnet' } });
    expect(cleared.kind === 'agent' && cleared.controls?.effort?.options[0]).toEqual({ value: '', name: 'Default' });
    expect(cleared.kind === 'agent' && cleared.controls?.effort?.currentValue).toBe('');
  });

  it('leaves out a remembered choice this computer doesn\'t offer', () => {
    expect(pick(claude, { remembered: { models: { claude: { model: 'opus-9', effort: 'low' } } } })).toMatchObject({ label: 'Opus 5.6 · Low', input: { effort: 'low' } });
  });

  it('shows the default on a computer whose Pane can\'t take a model yet, says to update it there, and sends none', () => {
    const made = pick(claude, { runtimes: older, remembered: { models: { claude: { model: 'sonnet' } } } });
    expect(made).toMatchObject({ kind: 'agent', label: 'Opus 5.6', input: {} });
    expect(made).not.toHaveProperty('controls');
    expect(made.kind === 'agent' && made.note).toContain('Update Pane on Mac mini');
  });

  it('shows the default for an agent that hasn\'t run a chat there yet, and the Session still starts', () => {
    const made = pick(codex);
    expect(made).toMatchObject({ kind: 'agent', label: 'GPT-6.3 Astra', input: {} });
    expect(made).not.toHaveProperty('controls');
    expect(made.kind === 'agent' && made.note).toContain('once a Codex chat has run on Mac mini');
  });

  it('sends no model to a Session that starts in a terminal', () => {
    // WSL, chat tabs off, or a launch command such as `claude --model sonnet`: opensInChat says no.
    for (const made of [pick(claude, { inChat: false, remembered: { models: { claude: { model: 'sonnet', effort: 'low' } } } })]) {
      expect(made).toMatchObject({ input: {}, note: expect.stringContaining('starts in a terminal') });
      expect(made).not.toHaveProperty('controls');
    }
  });

  it('offers a profile\'s variants, and starts a picked one by name, letting the profile pick its agent', () => {
    expect(pick(orchestrator)).toMatchObject({ kind: 'variants', label: 'Opus 5.6 · High', selected: 'claude', input: {} });
    const made = pick(orchestrator, { remembered: { variants: { 'greenfield/orchestrator': 'codex' } } });
    expect(made).toMatchObject({ kind: 'variants', label: 'GPT-6.3 Astra · High', selected: 'codex', input: { agent: undefined, agentProfile: 'greenfield/orchestrator:codex' } });
    // Without a computer that takes a model, variants still work: they are part of the profile.
    expect(pick(orchestrator, { runtimes: older, remembered: { variants: { 'greenfield/orchestrator': 'codex' } } })).toMatchObject({ input: { agentProfile: 'greenfield/orchestrator:codex' } });
  });

  it('shows a profile\'s one model as plain text, and nothing for an agent with no model of its own', () => {
    expect(pick(writer)).toEqual({ kind: 'fixed', label: 'Sonnet 5.5', input: {} });
    expect(pick(cursor)).toEqual({ kind: 'none', input: {} });
  });
});
