import { describe, expect, it } from 'vitest';
import type { FirstMessageTarget } from '../../../../shared/newSession/firstMessageDelivery';
import { modelMenu } from '../../../../shared/newSession/modelPick';

const model = { id: 'model', name: 'Model', category: 'model', currentValue: 'haiku', options: [{ value: 'default', name: 'Default (recommended)' }, { value: 'sonnet', name: 'Sonnet 5.5' }, { value: 'haiku', name: 'Haiku 5.5' }] };
const target: FirstMessageTarget = {
  here: true, machineName: 'build-box', runtimes: { distributions: [], chatTabs: true, chatChoices: { claude: { model } } },
  chatTabsHere: true, wsl: false, agent: 'claude', profile: false, launchCommand: '', customResume: null,
};

describe('the model menu of a new Session', () => {
  it('starts on the agent\'s default, not the last chat\'s model, and sends only a pick', () => {
    const untouched = modelMenu(target, undefined);
    expect(untouched).toMatchObject({ controls: { model: { currentValue: 'default' } } });
    expect(untouched).not.toHaveProperty('model');
    expect(modelMenu(target, 'sonnet')).toMatchObject({ controls: { model: { currentValue: 'sonnet' } }, model: 'sonnet' });
    // Picked on one machine, then Run on moved to one without it.
    expect(modelMenu(target, 'opus-9')).not.toHaveProperty('model');
  });

  it('is offered for a terminal Session too', () => {
    expect(modelMenu({ ...target, chatTabsHere: false }, 'sonnet')).toMatchObject({ model: 'sonnet' });
    expect(modelMenu({ ...target, wsl: true, launchCommand: 'claude --dangerously-skip-permissions' }, 'sonnet')).toMatchObject({ model: 'sonnet' });
  });

  it('gives way to a profile and to a launch command or resume of the person\'s own', () => {
    expect(modelMenu({ ...target, profile: true, agent: '' }, 'sonnet')).toMatchObject({ label: 'Set by profile' });
    const own = { label: 'Set by launch command' };
    expect(modelMenu({ ...target, launchCommand: 'claude --model haiku' }, 'sonnet')).toMatchObject(own);
    expect(modelMenu({ ...target, customResume: { mode: 'generated', initialTemplate: 'x {id}', resumeTemplate: 'x --resume {id}' } }, 'sonnet')).toMatchObject(own);
  });

  it('says why there is no menu: an older Pane, no chat yet, or an agent with no model Pane knows', () => {
    expect(modelMenu({ ...target, runtimes: { distributions: [] } }, 'sonnet')).toMatchObject({ label: 'Opus 5.6', note: expect.stringContaining('Update Pane on build-box') });
    expect(modelMenu({ ...target, agent: 'codex' }, 'sonnet')).toMatchObject({ label: 'GPT-6.3 Astra', note: expect.stringContaining('once a Codex chat has run') });
    expect(modelMenu({ ...target, agent: 'cursor' }, undefined)).toBeUndefined();
  });
});
