import { describe, expect, it } from 'vitest';
import { AGENT_FARM_RESUME } from '../../../../shared/types/customCommandResume';
import { chosenTo, createBlockedReason, launchAgent, recentSessions, sessionCreateInput, sessionLaunch } from '../../../../shared/newSession/newSession';
import type { FirstMessageTarget } from '../../../../shared/newSession/firstMessageDelivery';
import { sessionChoices } from '../../../../shared/newSession/sessionChoices';

const profiles = [{ ref: 'acme/writer', plugin: 'acme', version: '1.0.0', harness: 'codex', hidden: false }];
const choices = sessionChoices({ agents: ['claude', 'codex', 'cursor'], profiles });
const pick = (key: string) => choices.find(choice => choice.key === key);
const target: FirstMessageTarget = {
  here: true, machineName: 'Mac mini', runtimes: { distributions: [], promptAtLaunch: true, chatTabs: true },
  chatTabsHere: true, wsl: false, agent: 'claude', profile: false, launchCommand: '', customResume: null,
};

describe('who a new Session is to', () => {
  it('keeps a usable pick, and falls back to the default agent on a machine without it', () => {
    expect(chosenTo({ choices, toKey: 'profile:acme/writer', defaultAgent: 'codex', profilesLoading: false })?.profileRef).toBe('acme/writer');
    const agentsOnly = sessionChoices({ agents: ['claude', 'codex'], profiles: [] });
    expect(chosenTo({ choices: agentsOnly, toKey: 'profile:acme/writer', defaultAgent: 'codex', profilesLoading: false })?.agent).toBe('codex');
    expect(chosenTo({ choices: agentsOnly, toKey: null, defaultAgent: 'pi', profilesLoading: false })?.agent).toBe('claude');
  });

  it('shows a remembered profile as itself while profiles load', () => {
    const loading = chosenTo({ choices: sessionChoices({ agents: ['claude'], profiles: [] }), toKey: 'profile:acme/writer', defaultAgent: 'claude', profilesLoading: true });
    expect(loading).toMatchObject({ key: 'profile:acme/writer', profileRef: 'acme/writer', agent: '' });
    expect(launchAgent(loading, 'codex')).toBe('codex');
  });
});

describe('what the create sends', () => {
  it('lets a profile bring its own launch, whatever was edited', () => {
    const edited = { launchCommand: 'claude --model sonnet', customResume: null };
    expect(sessionLaunch({ to: pick('profile:acme/writer'), edited, hasMessage: true })).toEqual({ launchCommand: '', customResume: null });
    expect(sessionLaunch({ to: choices[0], edited, hasMessage: false })).toEqual(edited);
  });

  it('leaves the defaults to the host, but a default resume out of a Session with a message', () => {
    expect(sessionLaunch({ to: choices[0], edited: undefined, hasMessage: false })).toEqual({});
    expect(sessionLaunch({ to: choices[0], edited: undefined, hasMessage: true })).toEqual({ customResume: null });
  });

  it('trims the goal, and sends WSL, behavior and its mode only when they are set', () => {
    const plain = sessionCreateInput({ to: choices[0], startPinned: true, goal: '  ', launch: {} });
    expect(plain).toMatchObject({ isPinned: true, goal: undefined });
    expect(plain).not.toHaveProperty('runtime');
    expect(plain).not.toHaveProperty('profile');
    // A phone sends no mode, so the computer uses its saved one.
    expect(plain).not.toHaveProperty('instructionMode');
    // The desktop always sends its own: Standard, too, when the saved one is Minimal.
    expect(sessionCreateInput({ to: choices[0], startPinned: false, goal: '', launch: {}, instructionMode: 'standard' })).toMatchObject({ instructionMode: 'standard' });
    expect(sessionCreateInput({ to: { ...choices[0], profileRef: 'acme/writer' }, startPinned: false, goal: '', launch: {}, instructionMode: 'minimal' }))
      .toMatchObject({ instructionMode: 'minimal', agentProfile: 'acme/writer' });
    expect(sessionCreateInput({ to: choices[0], startPinned: false, goal: ' Ship it ', launch: {}, wslDistribution: 'Ubuntu' }))
      .toMatchObject({ goal: 'Ship it', runtime: 'wsl', wslDistribution: 'Ubuntu' });
  });
});

describe('what holds Create', () => {
  const base = { machineUnavailable: undefined, readingImages: false, hasImages: false, hasText: false, to: choices[0], launch: {}, target };
  it('names the machine first, then images still being read', () => {
    expect(createBlockedReason({ ...base, machineUnavailable: 'Mac mini is offline.', readingImages: true })).toBe('Mac mini is offline.');
    expect(createBlockedReason({ ...base, readingImages: true })).toBe('Reading the attached images…');
  });
  it('allows an empty message, and holds one a custom resume can\'t take', () => {
    expect(createBlockedReason(base)).toBeUndefined();
    const launch = { launchCommand: 'mine', customResume: AGENT_FARM_RESUME };
    expect(createBlockedReason({ ...base, launch })).toBeUndefined();
    expect(createBlockedReason({ ...base, launch, hasText: true })).toContain('can\'t take a first message');
  });
});

it('recent Sessions are the newest three without archived ones, also one that a to-do started', () => {
  const session = (id: string, day: number, extra = {}) => ({ id, updatedAt: `2026-12-0${day}T00:00:00Z`, ...extra });
  expect(recentSessions([session('a', 1), session('b', 5), session('c', 6, { archived: true }), session('d', 7, { todoNumber: 4 }), session('e', 3), session('f', 4)])
    .map(item => item.id)).toEqual(['d', 'b', 'f']);
});
