import { describe, expect, it } from 'vitest';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { separateChange, withSeparate } from './separate';

const profile = (separate?: boolean): RemotePaneConnectionProfile => ({ id: 'a', label: 'A', baseUrl: 'https://a.example', token: 't', transport: 'http+sse', ...(separate === undefined ? {} : { separate }) });

describe('separateChange', () => {
  it('sets the flag when the computer reports separate', () => {
    expect(separateChange(profile(), { separate: true })).toBe(true);
  });
  it('clears the flag when the report omits it', () => {
    expect(separateChange(profile(true), { separate: false })).toBe(false);
  });
  it('changes nothing when the flag already matches', () => {
    expect(separateChange(profile(true), { separate: true })).toBeUndefined();
    expect(separateChange(profile(), { separate: false })).toBeUndefined();
  });
  it('changes nothing when the computer sends no report', () => {
    expect(separateChange(profile(true), undefined)).toBeUndefined();
  });
});

describe('withSeparate', () => {
  it('sets and removes the flag', () => {
    expect(withSeparate(profile(), true).separate).toBe(true);
    expect('separate' in withSeparate(profile(true), false)).toBe(false);
  });
});
