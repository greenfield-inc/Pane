import { describe, expect, it } from 'vitest';
import { keepAwakePluggedInUpdate, quitQuestion } from './quitQuestion';

describe('quitQuestion', () => {
  it('asks about agents on a Mac and offers keep-awake', () => {
    expect(quitQuestion({ agents: 4, programs: 1 }, { platform: 'darwin', tray: true, keepsAwake: false })).toEqual({
      message: 'Keep 4 agents running?',
      detail: "Pane can stay in the menu bar while they work. You can still answer them from your phone.\n\nIf you keep them running, Pane won't ask again. You can change this in Settings → General.",
      checkboxLabel: "Keep this Mac awake while they work, when it's plugged in",
    });
  });

  it('says how to come back when the desktop has no tray', () => {
    const question = quitQuestion({ agents: 1, programs: 0 }, { platform: 'linux', tray: false, keepsAwake: true });
    expect(question.message).toBe('Keep 1 agent running?');
    expect(question.detail).toMatch(/^Pane can keep working in the background\. Open Pane again to come back\. You can still answer it from your phone\./);
    expect(question.checkboxLabel).toBeUndefined();
  });

  it('names programs, without the phone or keep-awake, when no agent is open', () => {
    expect(quitQuestion({ agents: 0, programs: 2 }, { platform: 'win32', tray: true, keepsAwake: false })).toEqual({
      message: 'Keep 2 programs running?',
      detail: "Pane can stay in the system tray while they run.\n\nIf you keep them running, Pane won't ask again. You can change this in Settings → General.",
      checkboxLabel: undefined,
    });
  });
});

it('turning on plugged-in keep-awake never turns on battery keep-awake the person had switched off', () => {
  expect(keepAwakePluggedInUpdate({ keepAwakeWhileSessionsActive: false, keepAwakeOnBattery: true })).toEqual({
    keepAwakeWhileSessionsActive: true, keepAwakeWhilePluggedIn: true, keepAwakeOnBattery: false,
  });
});
