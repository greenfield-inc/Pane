import { describe, expect, it } from 'vitest';

import { createBlockedReason } from '@shared/newSession/newSession';

import { ALL_AGENTS, sessionOptions, type SessionMachine } from './sessionOptions';

const entry = (ref: string, harness = 'claude') => ({ ref, plugin: ref.split('/')[0] ?? '', version: '1.0.0', harness, hidden: ref.startsWith('pane/') });
const machine: SessionMachine = {
  name: 'Mac mini',
  agents: { agents: ['claude', 'codex', 'cursor'], defaultAgent: 'codex' },
  profiles: { data: { profiles: [entry('pane/claude'), entry('acme/writer')] } },
  runtimes: { data: { distributions: [], promptAtLaunch: true, chatTabs: true } },
};
const options = (change: Partial<SessionMachine> = {}, rest = {}) =>
  sessionOptions({ machine: { ...machine, ...change }, toKey: null, wslDistribution: '', launchCommand: null, hasMessage: false, ...rest });
const blocked = (made: ReturnType<typeof options>, has: { hasImages?: boolean; hasText?: boolean }) => createBlockedReason({
  machineUnavailable: undefined, readingImages: false, hasImages: false, hasText: false, ...has, to: made.to, launch: made.launch, target: made.target,
});

describe('New Session on the phone', () => {
  it('lists that computer\'s agents and profiles, starting with its default agent', () => {
    expect(options().choices.map(choice => choice.key)).toEqual(['agent:claude', 'agent:codex', 'profile:acme/writer', 'other:cursor']);
    expect(options().to?.key).toBe('agent:codex');
    expect(options().profilesNote).toBeNull();
  });

  it('offers agents only on a computer too old to list profiles', () => {
    const old = options({ agents: ALL_AGENTS, profiles: 'unavailable', runtimes: 'unavailable' }, { toKey: 'profile:acme/writer' });
    expect(old.choices.some(choice => choice.group === 'profiles')).toBe(false);
    expect(old.to).toMatchObject({ group: 'agents', agent: ALL_AGENTS.defaultAgent });
    expect(old.profilesNote).toBeNull();
    // Text goes as before; images need a chat that computer doesn't say it has.
    expect(blocked(old, { hasText: true })).toBeUndefined();
    expect(blocked(old, { hasImages: true })).toContain('on Mac mini');
  });

  it('offers agents only where Profiles is off, and says so', () => {
    const off = options({ profiles: { data: { profiles: [], error: 'Profiles is off on this computer.' } } });
    expect(off.choices.some(choice => choice.group === 'profiles')).toBe(false);
    expect(off.profilesNote).toBe('Mac mini: Profiles is off on this computer.');
  });

  it('keeps a remembered profile while profiles load, and lets it go where it is missing', () => {
    expect(options({ profiles: 'loading' }, { toKey: 'profile:acme/writer' }).to?.profileRef).toBe('acme/writer');
    expect(options({ profiles: { data: { profiles: [] } } }, { toKey: 'profile:acme/writer' }).to?.key).toBe('agent:codex');
  });

  it('lists profiles it can\'t start, with the reason, when chat tabs are off or in WSL', () => {
    const chatsOff = options({ runtimes: { data: { distributions: [], chatTabs: false } } }, { toKey: 'profile:acme/writer' });
    expect(chatsOff.choices.find(choice => choice.profileRef)?.disabledReason).toContain('Turn on Chat tabs');
    expect(chatsOff.to?.profileRef).toBeUndefined();
    expect(options({}, { wslDistribution: 'Ubuntu' }).choices.find(choice => choice.profileRef)?.disabledReason).toContain('WSL');
  });

  it('takes images for any connected computer whose chats take them', () => {
    expect(blocked(options(), { hasImages: true })).toBeUndefined();
    expect(blocked(options({}, { toKey: 'other:cursor', launchCommand: 'cursor-agent --x' }), { hasImages: true })).toContain('can\'t take images');
    expect(blocked(options({ runtimes: 'loading' }), { hasImages: true })).toContain('Checking how Mac mini');
  });

  it('sends a typed launch command for an agent, never for a profile', () => {
    expect(options({}, { launchCommand: 'claude --model sonnet' }).launch).toEqual({ launchCommand: 'claude --model sonnet', customResume: null });
    expect(options({}, { launchCommand: 'claude --model sonnet', toKey: 'profile:acme/writer' }).launch).toEqual({ launchCommand: '', customResume: null });
  });
});
