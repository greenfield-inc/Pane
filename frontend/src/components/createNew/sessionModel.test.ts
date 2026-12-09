import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentModelChoices } from '../../../../shared/types/chatTab';
import { changePick, pickerControls, rememberedModelPick, rememberModelPick } from './sessionModel';

const choices: AgentModelChoices = {
  model: { id: 'model', name: 'Model', currentValue: 'fable', options: [{ value: 'default', name: 'Default' }, { value: 'opus', name: 'Opus 5.5' }, { value: 'fable', name: 'Fable 5.2' }] },
  efforts: {
    opus: { id: 'effort', name: 'Effort', currentValue: 'medium', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
    fable: { id: 'effort', name: 'Effort', currentValue: 'medium', options: [{ value: 'medium', name: 'Medium' }, { value: 'max', name: 'Max' }] },
  },
};

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('window', {
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('New Session model picker (T-203)', () => {
  it('starts on the agent\'s own model, matched by its name, whichever model a chat used last', () => {
    const controls = pickerControls(choices, undefined, 'claude-opus-5-5');
    expect(controls.model?.currentValue).toBe('opus');
    expect(controls.effort).toMatchObject({ currentValue: 'medium', options: choices.efforts.opus.options });
    // No agent model, or none that matches: what the chat offered last.
    expect(pickerControls(choices, undefined).model?.currentValue).toBe('fable');
    expect(pickerControls(choices, undefined, 'gpt-6-astra').model?.currentValue).toBe('fable');
  });

  it('shows a pick the agent offers, and drops one it no longer does', () => {
    expect(pickerControls(choices, { model: 'fable', effort: 'max' }, 'claude-opus-5-5')).toMatchObject({ model: { currentValue: 'fable' }, effort: { currentValue: 'max' } });
    expect(pickerControls(choices, { model: 'opus-9', effort: 'max' }, 'claude-opus-5-5')).toMatchObject({ model: { currentValue: 'opus' }, effort: { currentValue: 'medium' } });
    // A model with no effort setting shows none.
    expect(pickerControls(choices, { model: 'default' }).effort).toBeUndefined();
  });

  it('keeps the effort across a model change only when the new model offers it', () => {
    const opusHigh = pickerControls(choices, { model: 'opus', effort: 'high' });
    expect(changePick(opusHigh, 'model', 'fable', choices)).toEqual({ model: 'fable' });
    const opusMedium = pickerControls(choices, { model: 'opus', effort: 'medium' });
    expect(changePick(opusMedium, 'model', 'fable', choices)).toEqual({ model: 'fable', effort: 'medium' });
    expect(changePick(opusMedium, 'effort', 'low', choices)).toEqual({ model: 'opus', effort: 'low' });
  });

  // Codex's own settings, as codex-acp offered them on session/new (recorded live, Dec 9): another id
  // and category for effort than Claude's, model values that are the model ids, names without the vendor.
  const codex: AgentModelChoices = {
    model: { id: 'model', name: 'Model', category: 'model', currentValue: 'gpt-6.2-sol', options: [
      { value: 'gpt-6.2-sol', name: '6.2 Sol' }, { value: 'gpt-6.2-astra', name: '6.2 Astra' }, { value: 'gpt-6.1-terra', name: '6.1 Terra' },
      { value: 'gpt-6-astra', name: '6 Astra' }, { value: 'gpt-6-luna', name: '6 Luna' },
    ] },
    efforts: {
      'gpt-6-astra': { id: 'reasoning_effort', name: 'Reasoning effort', category: 'thought_level', currentValue: 'low', options: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(value => ({ value, name: value })) },
      'gpt-6.2-sol': { id: 'reasoning_effort', name: 'Reasoning effort', category: 'thought_level', currentValue: 'medium', options: ['low', 'medium', 'high'].map(value => ({ value, name: value })) },
    },
  };

  it('offers Codex\'s own model and reasoning effort settings, starting on its Agent Farm model', () => {
    const controls = pickerControls(codex, undefined, 'gpt-6-astra');
    expect(controls.model).toMatchObject({ id: 'model', currentValue: 'gpt-6-astra' });
    expect(controls.effort).toMatchObject({ id: 'reasoning_effort', category: 'thought_level', currentValue: 'low' });
    // Codex's effort setting is changed by its own id; a model without that effort drops it.
    expect(changePick(controls, 'reasoning_effort', 'ultra', codex)).toEqual({ model: 'gpt-6-astra', effort: 'ultra' });
    const ultra = pickerControls(codex, { model: 'gpt-6-astra', effort: 'ultra' }, 'gpt-6-astra');
    expect(changePick(ultra, 'model', 'gpt-6.2-sol', codex)).toEqual({ model: 'gpt-6.2-sol' });
    expect(pickerControls(codex, { model: 'gpt-6.2-sol' }, 'gpt-6-astra').effort?.currentValue).toBe('medium');
    // A model with no effort seen yet shows none.
    expect(pickerControls(codex, { model: 'gpt-6-luna' }, 'gpt-6-astra').effort).toBeUndefined();
  });

  it('remembers the pick per agent on this computer', () => {
    expect(rememberedModelPick('claude')).toBeUndefined();
    rememberModelPick('claude', { model: 'fable', effort: 'max' });
    expect(rememberedModelPick('claude')).toEqual({ model: 'fable', effort: 'max' });
    expect(rememberedModelPick('codex')).toBeUndefined();
    window.localStorage.setItem('pane.new.model.codex', 'not json');
    expect(rememberedModelPick('codex')).toBeUndefined();
  });
});
