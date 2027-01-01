import { describe, expect, it } from 'vitest';

import { sessionWho } from './sessionWho';

const list = { profiles: [{ ref: 'studio/lead', plugin: 'studio', version: '1', harness: 'claude', hidden: false, title: 'Launch Lead', description: 'Plans a launch.' }] };
const session = { agent: 'claude' as const, agentProfile: { ref: 'studio/lead:fast', hash: 'h' } };

describe('who a Session is with', () => {
  it('is its profile, by its own title and description', () => {
    expect(sessionWho(session, list)).toEqual({ agent: 'claude', profileRef: 'studio/lead:fast', title: 'Launch Lead', name: 'Launch Lead', description: 'Plans a launch.' });
  });

  it('is named from the profile’s ref until the list comes, and where it never does', () => {
    expect(sessionWho(session, undefined)).toMatchObject({ name: 'Studio lead (fast)', description: undefined });
  });

  it.each([
    { when: 'it has no profile', who: { agent: 'codex' as const }, from: list },
    { when: 'its profile is the plain agent', who: { agent: 'codex' as const, agentProfile: { ref: 'pane/codex', hash: 'h' } }, from: list },
    { when: 'Profiles is off there', who: { ...session, agent: 'codex' as const }, from: { profiles: [], error: 'Profiles is off on this computer. Turn it on in Settings > Advanced > Experimental.' } },
  ])('is the agent alone when $when', ({ who, from }) => {
    expect(sessionWho(who, from)).toEqual({ agent: 'codex', name: 'Codex' });
  });

  it('follows the profile its agent really starts with', () => {
    expect(sessionWho({ ...session, effectiveProfile: { ref: 'studio/other', source: 'lead-tab' } }, list).profileRef).toBe('studio/other');
  });
});
