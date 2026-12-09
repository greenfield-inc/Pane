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

  it('remembers the pick per agent on this computer', () => {
    expect(rememberedModelPick('claude')).toBeUndefined();
    rememberModelPick('claude', { model: 'fable', effort: 'max' });
    expect(rememberedModelPick('claude')).toEqual({ model: 'fable', effort: 'max' });
    expect(rememberedModelPick('codex')).toBeUndefined();
    window.localStorage.setItem('pane.new.model.codex', 'not json');
    expect(rememberedModelPick('codex')).toBeUndefined();
  });
});
