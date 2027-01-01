import { describe, expect, it } from 'vitest';

import { createBlockedReason, sessionCreateInput } from '@shared/newSession/newSession';

import { ALL_AGENTS, machineRead, sessionOptions, startsPinned, type SessionMachine } from './sessionOptions';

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
  it('says that a Session in a terminal takes no files', () => {
    const made = options({}, { toKey: 'other:cursor', launchCommand: 'my-agent', hasMessage: true });
    const reason = createBlockedReason({ machineUnavailable: undefined, readingImages: false, hasImages: true, attachments: 'files', hasText: false, to: made.to, launch: made.launch, target: made.target });
    expect(reason).toMatch(/can't take files: .* which takes no files\. Pick an agent/);
  });

  it('lists that computer\'s agents and profiles, starting with its default agent', () => {
    expect(options().choices.map(choice => choice.key)).toEqual(['agent:claude', 'agent:codex', 'profile:acme/writer', 'other:cursor']);
    expect(options().to?.key).toBe('agent:codex');
    expect(options().profilesNote).toBeNull();
  });

  it('leads with the profiles pinned there, and keeps their order on a computer that doesn\'t say', () => {
    const profiles = { data: { profiles: [entry('acme/writer'), entry('acme/editor'), entry('acme/seo')] } };
    const refs = (pins?: string[]) => options({ profiles, pins }).choices.flatMap(choice => choice.profileRef ?? []);
    expect(refs(['acme/seo', 'acme/gone'])).toEqual(['acme/seo', 'acme/writer', 'acme/editor']);
    expect(refs(undefined)).toEqual(['acme/writer', 'acme/editor', 'acme/seo']);
  });

  it('starts pinned as that computer does, unless the person said otherwise', () => {
    expect(startsPinned(undefined, { defaultSessionPinned: true })).toBe(true);
    expect(startsPinned(false, { defaultSessionPinned: true })).toBe(false);
    expect(startsPinned(undefined, {})).toBe(false);
    expect(startsPinned(undefined, undefined)).toBe(false);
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

  it('says so when the profiles couldn\'t be read, rather than quietly starting with another agent', () => {
    const failed = machineRead<never>({ data: undefined, error: new Error('did not answer within 8 s') });
    const without = options({ profiles: failed }, { toKey: 'profile:acme/writer' });
    expect(without.to?.key).toBe('agent:codex');
    expect(without.profilesFailed).toBe('Mac mini\'s profiles couldn\'t be read, so this Session starts with Codex.');
    const old = machineRead<never>({ data: undefined, error: new Error('No Pane daemon command registered for channel "chat-tab:profiles"') });
    expect(options({ profiles: old }, { toKey: 'profile:acme/writer' }).profilesFailed).toBeNull();
    expect(machineRead({ data: 'kept', error: new Error('the next read failed') })).toEqual({ data: 'kept' });
  });

  it('offers agents only where Profiles is off, and says so', () => {
    const off = options({ profiles: { data: { profiles: [], error: 'Profiles is off on this computer.' } } });
    expect(off.choices.some(choice => choice.group === 'profiles')).toBe(false);
    expect(off.profilesNote).toBe('Mac mini: Profiles is off on this computer.');
  });

  it('ignores pins where there are no profiles to lead', () => {
    const none = { data: { profiles: [] } };
    expect(options({ profiles: none, pins: ['acme/writer'] }).choices).toEqual(options({ profiles: none }).choices);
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

  it('names the phone\'s own page when a setting there is in the way', () => {
    expect(blocked(options({}, { wslDistribution: 'Ubuntu' }), { hasImages: true })).toContain('in Session options');
    const resumes = { ...options(), launch: { launchCommand: 'claude --resume x', customResume: { command: 'x' } as never } };
    expect(blocked(resumes, { hasText: true })).toContain('in Session options');
  });

  it('names a picked agent and nothing else, so the computer starts it on its own', () => {
    const { to, launch } = options({ agents: { agents: ['claude', 'agy'], defaultAgent: 'claude' } }, { toKey: 'agent:agy', hasMessage: true });
    expect(to?.detail).toBe('Gemini 4 Neon · nothing added');
    const input = sessionCreateInput({ to: to!, startPinned: false, goal: '', launch });
    expect(input).toMatchObject({ agent: 'agy', customResume: null });
    expect(input.agentProfile).toBeUndefined();
    expect(input.launchCommand).toBeUndefined();
  });

  it('sends a typed launch command for an agent, never for a profile', () => {
    expect(options({}, { launchCommand: 'claude --model sonnet' }).launch).toEqual({ launchCommand: 'claude --model sonnet', customResume: null });
    expect(options({}, { launchCommand: 'claude --model sonnet', toKey: 'profile:acme/writer' }).launch).toEqual({ launchCommand: '', customResume: null });
  });
});
