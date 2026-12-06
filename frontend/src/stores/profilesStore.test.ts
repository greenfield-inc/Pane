import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProfilePlugin, ProfilesOverview } from '../../../shared/types/profileEditor';
import type { PluginUpstream } from '../../../shared/types/pluginPull';
import { UPSTREAM_RELOAD_DELAY_MS, displayedFile, fileKey, profilePhotoSource, profilePicture, useProfilesStore } from './profilesStore';

function plugin(name: string): ProfilePlugin {
  return { name, version: '0.1.0', bundled: false, edited: false, files: ['plugin.yaml'], profiles: [{ name, ref: `${name}/${name}`, entry: `agents/${name}.md`, harness: 'claude', tree: [] }] };
}

/** greenfield/orchestrator with no cover file, so the tab generates its cover; one subagent with no profile. */
const overview: ProfilesOverview = {
  machine: 'this-mac',
  plugins: [{
    name: 'greenfield',
    version: '0.1.0',
    bundled: true,
    edited: false,
    files: ['agents/orchestrator.md', 'agents/helper.md', 'plugin.yaml'],
    profiles: [{
      name: 'orchestrator',
      ref: 'greenfield/orchestrator',
      entry: 'agents/orchestrator.md',
      harness: 'claude',
      tree: [{ kind: 'subagent', id: 'helper', alias: 'helper', agent: 'helper', mode: 'launch', label: 'Helper', harness: 'claude', identity: 'agents/helper.md', children: [] }],
    }],
  }],
};

afterEach(() => {
  vi.unstubAllGlobals();
  useProfilesStore.setState({ overview: null, place: { level: 'list' }, saved: {}, drafts: {}, onDisk: {}, photos: { profiles: {}, sources: {}, titles: {} }, photosLoaded: false });
});

describe('displayedFile (review F-4)', () => {
  it('reads a generated cover from its identity file, the profile\'s or the subagent\'s', () => {
    expect(displayedFile(overview, 'greenfield', 'orchestrator', 'cover:')).toBe('agents/orchestrator.md');
    expect(displayedFile(overview, 'greenfield', 'orchestrator', 'cover:helper')).toBe('agents/helper.md');
    expect(displayedFile(overview, 'greenfield', 'orchestrator', 'plugin.yaml')).toBe('plugin.yaml');
    expect(displayedFile(overview, 'greenfield', 'orchestrator', 'cover:nobody')).toBeUndefined();
  });
});

describe('the Profiles poll on a generated cover (review F-4)', () => {
  it('keeps the identity text the cover shows, and refreshes it from disk', async () => {
    let onDisk = 'What it does, first.';
    vi.stubGlobal('window', { electronAPI: {
      profiles: {
        list: () => Promise.resolve({ success: true, data: overview }),
        read: () => Promise.resolve({ success: true, data: onDisk }),
      },
    } });
    const key = fileKey('greenfield', 'agents/orchestrator.md');
    useProfilesStore.setState({ overview, place: { level: 'profile', plugin: 'greenfield', profile: 'orchestrator', file: 'cover:' } });
    await useProfilesStore.getState().readFile('greenfield', 'agents/orchestrator.md');
    onDisk = 'What it does, changed outside Pane.';
    await useProfilesStore.getState().refresh();
    expect(useProfilesStore.getState().saved[key]).toBe('What it does, changed outside Pane.');
  });
});

describe('profile photos', () => {
  const photos = {
    profiles: { 'greenfield/orchestrator': 'data:image/svg+xml;base64,AA==', 'greenfield/seo': 'data:image/svg+xml;base64,BB==' },
    sources: { 'greenfield/orchestrator': 'yours' as const, 'greenfield/seo': 'plugin' as const },
    titles: { 'greenfield/orchestrator': 'Orchestrator', 'greenfield/seo': 'SEO' },
  };

  it('shows a profile\'s photo, variant or not, and says whether it is yours or the plugin\'s', () => {
    expect(profilePicture(photos, 'greenfield/orchestrator:codex')).toBe('data:image/svg+xml;base64,AA==');
    expect(profilePhotoSource(photos, 'greenfield/orchestrator')).toBe('yours');
    expect(profilePhotoSource(photos, 'greenfield/seo')).toBe('plugin');
  });

  it('shows initials for a profile with no photo', () => {
    expect(profilePicture(photos, 'greenfield/business')).toBeUndefined();
    expect(profilePicture(photos, undefined)).toBeUndefined();
    expect(profilePhotoSource(photos, 'greenfield/business')).toBe('default');
  });

  it('sends a photo as the SVG\'s text, then reads the photos again', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('window', { electronAPI: { profiles: {
      setPhoto: async (...args: unknown[]) => { sent.push(args); return { success: true }; },
      photos: async () => ({ success: true, data: photos }),
    } } });
    await useProfilesStore.getState().setPhoto('greenfield/seo', '<svg viewBox="0 0 1 1"/>');
    expect(sent).toEqual([['greenfield/seo', '<svg viewBox="0 0 1 1"/>']]);
    expect(useProfilesStore.getState().photos).toEqual(photos);
  });

  it('shows Agent Farm\'s reason when it refuses a photo', async () => {
    vi.stubGlobal('window', { electronAPI: { profiles: { setPhoto: async () => ({ success: false, error: 'The photo has a <script> element. Remove it, then try again.' }) } } });
    await expect(useProfilesStore.getState().setPhoto('greenfield/seo', '<svg><script/></svg>')).rejects.toThrow('The photo has a <script> element');
  });
});

describe('profilesStore refresh', () => {
  it('never undoes a new profile with a list read that started before it (QA round 2)', async () => {
    const before: ProfilesOverview = { machine: 'studio', plugins: [plugin('writer')] };
    let answerList: (value: { success: true; data: ProfilesOverview }) => void = () => undefined;
    vi.stubGlobal('window', { electronAPI: {
      profiles: {
        list: () => new Promise(resolve => { answerList = resolve; }),
        newProfile: async () => ({ success: true, data: { plugin: plugin('labtest'), path: 'agents/labtest.md' } }),
      },
    } });
    useProfilesStore.setState({ overview: before });
    const refreshing = useProfilesStore.getState().refresh();
    await useProfilesStore.getState().newProfile('labtest', 'claude');
    // The read that began before the new profile answers without it.
    answerList({ success: true, data: before });
    await refreshing;
    expect(useProfilesStore.getState().overview?.plugins.map(entry => entry.name)).toEqual(['writer', 'labtest']);
  });

  it('picks up a title or photo set outside the tab, and keeps unchanged photos as they were (F-6)', async () => {
    const overview: ProfilesOverview = { machine: 'studio', plugins: [plugin('writer')] };
    let photos = { profiles: {}, sources: {}, titles: { 'writer/writer': 'Writer' } };
    vi.stubGlobal('window', { electronAPI: {
      profiles: {
        list: async () => ({ success: true, data: overview }),
        photos: async () => ({ success: true, data: photos }),
      },
    } });
    useProfilesStore.setState({ overview, photos, photosLoaded: true });
    // `agent-farm profiles set` in a terminal: a new title and photo, and the overview reads the same.
    photos = { profiles: { 'writer/writer': 'data:image/svg+xml;base64,AA==' }, sources: { 'writer/writer': 'yours' }, titles: { 'writer/writer': 'Ghostwriter' } };
    await useProfilesStore.getState().refresh();
    expect(useProfilesStore.getState().photos).toEqual(photos);
    const shown = useProfilesStore.getState().photos;
    photos = JSON.parse(JSON.stringify(photos));
    await useProfilesStore.getState().refresh();
    expect(useProfilesStore.getState().photos).toBe(shown);
  });
});

describe('a refused Profiles call (QA F-3)', () => {
  it('keeps main\'s PaneError code beside its text', async () => {
    vi.stubGlobal('window', { electronAPI: { profiles: {
      fork: () => Promise.resolve({ success: false, error: 'Pane couldn\'t fork orchestra: its folder is missing.', code: 'PROFILE_FORK_FAILED' }),
    } } });
    await expect(useProfilesStore.getState().fork('orchestra')).rejects.toMatchObject({
      name: 'ProfilesCallError',
      code: 'PROFILE_FORK_FAILED',
      message: expect.stringContaining('couldn\'t fork orchestra'),
    });
  });
});

describe('the opened fork\'s source card (T-164 Phase 5, QA F-1, F-2)', () => {
  const fork: ProfilePlugin = { ...plugin('dcouple'), management: { managedBy: 'me', source: { repository: 'https://github.com/greenfield-inc/skills.git', commit: '31eeb54' } } };
  const upstream = (changes: number, pulled: boolean): PluginUpstream => {
    const value: PluginUpstream = { plugin: 'dcouple', kind: 'repository', source: 'greenfield-inc/skills', from: '31eeb54', to: 'a9e41c0', changes, matches: false, checkedAt: 1 };
    if (pulled) value.lastPull = { changes: 3, at: 1 };
    return value;
  };

  afterEach(() => { useProfilesStore.setState({ upstream: {} }); });

  it('reads one plugin\'s source one read at a time, once more after a read already running', async () => {
    let running = 0;
    let most = 0;
    let calls = 0;
    vi.stubGlobal('window', { electronAPI: { profiles: {
      upstream: async () => {
        calls += 1;
        running += 1;
        most = Math.max(most, running);
        await new Promise(resolve => setTimeout(resolve, 20));
        running -= 1;
        return { success: true, data: upstream(calls, false) };
      },
    } } });
    const store = useProfilesStore.getState();
    await Promise.all([store.loadUpstream('dcouple'), store.loadUpstream('dcouple'), store.loadUpstream('dcouple')]);
    expect(most).toBe(1);
    expect(calls).toBe(2);
    expect(useProfilesStore.getState().upstream.dcouple).toMatchObject({ state: 'ready', value: { changes: 2 } });
  });

  it('reads the source again after a save, so Undo pull goes once a save moved past the pull', async () => {
    let pulled = true;
    vi.stubGlobal('window', { electronAPI: { profiles: {
      upstream: () => Promise.resolve({ success: true, data: upstream(0, pulled) }),
      save: () => { pulled = false; return Promise.resolve({ success: true, data: { plugin: fork, path: 'agents/dcouple.md' } }); },
    } } });
    useProfilesStore.setState({ overview: { machine: 'this-mac', plugins: [fork] }, drafts: { [fileKey('dcouple', 'agents/dcouple.md')]: 'Mine.' } });
    await useProfilesStore.getState().loadUpstream('dcouple');
    expect(useProfilesStore.getState().upstream.dcouple?.value?.lastPull).toBeDefined();
    await useProfilesStore.getState().save('dcouple', 'agents/dcouple.md');
    await vi.waitFor(() => expect(useProfilesStore.getState().upstream.dcouple).toMatchObject({ state: 'ready' }), { timeout: UPSTREAM_RELOAD_DELAY_MS + 1000 });
    await vi.waitFor(() => expect(useProfilesStore.getState().upstream.dcouple?.value?.lastPull).toBeUndefined(), { timeout: UPSTREAM_RELOAD_DELAY_MS + 1000 });
  });
});

describe('Undo pull with unsaved edits (review 6209439263)', () => {
  afterEach(() => { useProfilesStore.setState({ upstream: {} }); });

  it('refuses before anything is sent, and keeps the edit', async () => {
    const undoPull = vi.fn(() => Promise.resolve({ success: true, data: { plugin: plugin('dcouple'), path: 'agents/dcouple.md' } }));
    vi.stubGlobal('window', { electronAPI: { profiles: { undoPull, upstream: () => Promise.resolve({ success: true, data: {} }) } } });
    const key = fileKey('dcouple', 'skills/report/SKILL.md');
    useProfilesStore.setState({ overview: { machine: 'this-mac', plugins: [plugin('dcouple')] }, drafts: { [key]: 'Typed after the pull.' } });
    await expect(useProfilesStore.getState().undoPull('dcouple')).rejects.toThrow('Save or discard it first');
    expect(undoPull).not.toHaveBeenCalled();
    expect(useProfilesStore.getState().drafts[key]).toBe('Typed after the pull.');
  });
});
