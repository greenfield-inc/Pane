import { describe, expect, it } from 'vitest';
import { defaultLaunch, settingsResume } from '../../../../shared/newSession/sessionResume';

const DEFAULT_RESUME = { mode: 'reported' as const, initialTemplate: '{command}', resumeTemplate: '{command} --resume {sessionId}' };
const SAVED_RESUME = { mode: 'reported' as const, initialTemplate: '{command}', resumeTemplate: '{command} --continue {sessionId}' };
const config = {
  defaultSessionCommand: 'my-agent --chat',
  defaultSessionCommands: { codex: 'codex --yolo' },
  defaultSessionResume: DEFAULT_RESUME,
  customCommands: [{ name: 'Saved agent', command: 'saved-agent', resume: SAVED_RESUME }, { name: 'No resume', command: 'plain-agent' }],
};

describe('settingsResume: Create New takes a custom command\'s resume from Settings only (T-63 build 8)', () => {
  it('gives none for the selected agent\'s own launch: Pane or Agent Farm resumes it', () => {
    expect(settingsResume(config, '')).toBeNull();
    expect(settingsResume(config, '   ')).toBeNull();
  });

  it('gives a saved custom command its own resume template', () => {
    expect(settingsResume(config, 'saved-agent')).toEqual(SAVED_RESUME);
    expect(settingsResume(config, 'plain-agent')).toBeNull();
  });

  it('gives the Session defaults command the Session defaults template', () => {
    expect(settingsResume(config, 'my-agent --chat')).toEqual(DEFAULT_RESUME);
  });

  it('gives a per-agent saved default the Session defaults template, not another agent\'s unknown command (#2023)', () => {
    expect(settingsResume(config, 'codex --yolo')).toEqual(DEFAULT_RESUME);
  });

  it('gives a command Settings doesn\'t know no template', () => {
    expect(settingsResume(config, 'typed-agent --x')).toBeNull();
    expect(settingsResume(null, 'my-agent --chat')).toBeNull();
  });
});

describe('defaultLaunch: each agent\'s own Session defaults only (#2023)', () => {
  it('offers an agent its own saved command, never another agent\'s or a legacy global one', () => {
    const saved = { defaultSessionCommand: 'claude --legacy', defaultSessionCommands: { claude: 'claude --x', codex: 'codex --y' }, customCommands: [] };
    expect(defaultLaunch(saved, 'claude')).toEqual({ launchCommand: 'claude --x', customResume: null });
    expect(defaultLaunch(saved, 'codex')).toEqual({ launchCommand: 'codex --y', customResume: null });
    expect(defaultLaunch(saved, 'agy')).toEqual({ launchCommand: '', customResume: null });
    // A legacy global claude command never pre-fills any agent: configManager reads it into the
    // agent the command runs, and the renderer pre-fills per-agent defaults alone.
    const legacy = { defaultSessionCommand: 'claude --legacy', customCommands: [] };
    expect(defaultLaunch(legacy, 'claude')).toEqual({ launchCommand: '', customResume: null });
    expect(defaultLaunch(legacy, 'agy')).toEqual({ launchCommand: '', customResume: null });
    expect(defaultLaunch(legacy, 'codex')).toEqual({ launchCommand: '', customResume: null });
  });

  it('pairs a saved default command with the resume template Settings holds for it', () => {
    const resume = { mode: 'reported' as const, initialTemplate: '{command}', resumeTemplate: '{command} --resume {sessionId}' };
    expect(defaultLaunch({ defaultSessionCommands: { claude: 'claude --x', codex: 'codex --y' }, defaultSessionResume: resume }, 'claude')).toEqual({ launchCommand: 'claude --x', customResume: resume });
    expect(defaultLaunch({ defaultSessionCommands: { claude: 'claude --x', codex: 'codex --y' }, defaultSessionResume: resume }, 'codex')).toEqual({ launchCommand: 'codex --y', customResume: resume });
    expect(defaultLaunch({ defaultSessionCommands: { codex: 'codex --y' }, defaultSessionResume: null }, 'codex')).toEqual({ launchCommand: 'codex --y', customResume: null });
  });

  it('leaves OpenCode a direct command and a wrapper out', () => {
    expect(defaultLaunch({ defaultSessionCommands: { opencode: 'opencode --auto' } }, 'opencode')).toEqual({ launchCommand: 'opencode --auto', customResume: null });
    expect(defaultLaunch({ defaultSessionCommands: { opencode: 'bash -lc opencode' } }, 'opencode')).toEqual({ launchCommand: '', customResume: null });
    expect(defaultLaunch(null, 'claude')).toEqual({ launchCommand: '', customResume: null });
  });
});
