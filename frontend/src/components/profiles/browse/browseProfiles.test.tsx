import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProfileCatalog, ProfileCatalogProfile } from '../../../../../shared/types/profileCatalog';
import { catalogFooter, catalogPicture, installExpect, lookupText, previewAction, refreshedLine, runsAs, sourceProblems, visibleProfiles } from './browseProfiles';
import { CatalogCard } from './BrowseProfilesView';
import { useProfileCatalogStore } from '../../../stores/profileCatalogStore';

const NOW = Date.UTC(2026, 11, 5, 12, 0);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5"/></svg>';

function profile(ref: string, extra: Partial<ProfileCatalogProfile> = {}): ProfileCatalogProfile {
  const [plugin, name] = ref.split('/');
  return { ref, plugin, name, source: 'github.com/acme/agent-plugins', agents: [], skills: [], recommended: false, installed: false, ...extra };
}

const CATALOG: ProfileCatalog = {
  sources: [
    { repository: 'https://github.com/greenfield-inc/agent-farm', key: 'github.com/greenfield-inc/agent-farm', label: 'greenfield-inc/agent-farm', owner: 'Greenfield', kind: 'pane', refreshedAt: NOW - 12 * 60_000 },
    { repository: 'https://github.com/acme/agent-plugins', key: 'github.com/acme/agent-plugins', label: 'acme/agent-plugins', owner: 'acme', kind: 'added', refreshedAt: NOW - 3 * 60_000 },
  ],
  plugins: [
    { name: 'greenfield', version: '0.3.1', path: 'plugins/greenfield', source: 'github.com/greenfield-inc/agent-farm', profiles: ['orchestrator'], installedVersion: '0.3.1' },
    { name: 'acme-support', version: '0.2.0', path: 'plugins/acme-support', source: 'github.com/acme/agent-plugins', profiles: ['billing', 'disputes'] },
  ],
  profiles: [
    profile('acme-support/disputes', { title: 'Disputes', description: 'Chargebacks and disputes' }),
    profile('acme-support/billing', { title: 'Billing', description: 'Refunds and invoices', skills: ['refunds', 'tone'], agents: [{ alias: 'ledger', agent: 'ledger' }], photo: SVG }),
    profile('greenfield/orchestrator', { title: 'Orchestrator', source: 'github.com/greenfield-inc/agent-farm', installed: true }),
    profile('greenfield/planner', { title: 'Planner', source: 'github.com/greenfield-inc/agent-farm', recommended: true }),
  ],
  github: { signedIn: true, remaining: 4962, limit: 5000 },
  removedForks: [],
};

describe('Browse profiles cards (T-164 state 5)', () => {
  it('puts Recommended first, then not installed, then installed, by name within each', () => {
    expect(visibleProfiles(CATALOG, '', 'all').map(entry => entry.ref)).toEqual(['greenfield/planner', 'acme-support/billing', 'acme-support/disputes', 'greenfield/orchestrator']);
  });

  it('searches across sources by name, owner, skill and agent', () => {
    expect(visibleProfiles(CATALOG, 'refunds', 'all').map(entry => entry.ref)).toEqual(['acme-support/billing']);
    expect(visibleProfiles(CATALOG, 'ledger', 'all').map(entry => entry.ref)).toEqual(['acme-support/billing']);
    expect(visibleProfiles(CATALOG, 'greenfield', 'all')).toHaveLength(2);
    expect(visibleProfiles(CATALOG, 'acme disputes', 'all').map(entry => entry.ref)).toEqual(['acme-support/disputes']);
  });

  it('shows one source when All sources names it', () => {
    expect(visibleProfiles(CATALOG, '', 'github.com/acme/agent-plugins').map(entry => entry.plugin)).toEqual(['acme-support', 'acme-support']);
  });

  it('shows the photo only when main passed it, else the initials (an SVG with a script is refused)', () => {
    const shown = renderToStaticMarkup(<CatalogCard profile={CATALOG.profiles[1]} owner="acme" selected={false} onSelect={() => undefined} />);
    expect(shown).toContain('data-avatar="picture"');
    const refused = profile('acme-eng/flaky-hunter', { title: 'Flaky hunter', photoRefused: 'it has a script' });
    expect(catalogPicture(refused)).toBeUndefined();
    const initials = renderToStaticMarkup(<CatalogCard profile={refused} owner="acme" selected={false} onSelect={() => undefined} />);
    expect(initials).toContain('data-avatar="initials"');
    expect(initials).not.toContain('<img');
  });

  it('tags cards Recommended and Installed', () => {
    const recommended = renderToStaticMarkup(<CatalogCard profile={CATALOG.profiles[3]} owner="Greenfield" selected={false} onSelect={() => undefined} />);
    expect(recommended).toContain('Recommended');
    const installed = renderToStaticMarkup(<CatalogCard profile={CATALOG.profiles[2]} owner="Greenfield" selected={false} onSelect={() => undefined} />);
    expect(installed).toContain('Installed');
    expect(installed).not.toContain('Recommended');
  });

  it('says what a profile runs', () => {
    expect(runsAs({ harness: 'claude', model: 'opus', effort: 'high' })).toBe('claude · opus · high effort');
    expect(runsAs({})).toBe('');
  });
});

describe('Browse profiles preview Install (#1916 review)', () => {
  it('sends the source, folder and folder tree the preview shows, and the commit when known', () => {
    const catalog: ProfileCatalog = {
      ...CATALOG,
      sources: CATALOG.sources.map(source => (source.key === 'github.com/acme/agent-plugins' ? { ...source, commit: 'c0ffee1' } : source)),
      plugins: CATALOG.plugins.map(plugin => (plugin.name === 'acme-support' ? { ...plugin, tree: 'a1a1a1' } : plugin)),
    };
    const billing = catalog.profiles.find(entry => entry.ref === 'acme-support/billing');
    if (!billing) throw new Error('Expected billing');
    expect(installExpect(catalog, billing)).toEqual({ source: 'github.com/acme/agent-plugins', path: 'plugins/acme-support', tree: 'a1a1a1', commit: 'c0ffee1' });
    // A listing that doesn't say its tree sends none, and main refuses.
    expect(installExpect(CATALOG, billing)).toBeUndefined();
  });

  it('keeps offering your edits back while a restore is unfinished, even with the plugin installed', () => {
    const billing = profile('acme-support/billing', { installed: true });
    const installed = { ...CATALOG.plugins[1], installedVersion: '0.2.0' };
    const kept = { plugin: 'acme-support', removedAt: NOW, expiresAt: NOW + 1 };
    expect(previewAction(billing, installed, { ...kept, restoring: true })).toBe('restore');
    expect(previewAction(billing, installed, kept)).toBe('uninstall');
    expect(previewAction(profile('acme-support/billing'), CATALOG.plugins[1], kept)).toBe('restore');
    expect(previewAction(profile('acme-support/billing'), CATALOG.plugins[1], undefined)).toBe('install');
  });
});

describe('Browse profiles footer', () => {
  it('counts what is listed and GitHub\'s requests left', () => {
    expect(catalogFooter(CATALOG, NOW)).toEqual({ listed: '4 profiles in 2 plugins from 2 sources', github: 'GitHub: signed in, 4,962 requests left this hour' });
    expect(refreshedLine(CATALOG.sources, NOW)).toBe('Listed from your sources, not downloaded · refreshed 12 min ago');
  });

  it('says when it refreshes while the rate limit is used up', () => {
    const limited = { ...CATALOG, sources: CATALOG.sources.map(source => ({ ...source, refreshesAt: NOW + 30 * 60_000 })) };
    expect(catalogFooter(limited, NOW).github).toMatch(/^GitHub: signed in, limit used up · refreshes at /);
  });
});

describe('Browse profiles source problems', () => {
  it('shows GitHub\'s rate limit once however many GitHub sources it stopped (QA F-4)', () => {
    const limit = 'GitHub\'s hourly limit is used up, so Pane shows what it listed before; it refreshes at 08:29 PM.';
    const limited = { ...CATALOG, sources: CATALOG.sources.map(source => ({ ...source, error: limit })) };
    expect(sourceProblems(limited, 'all')).toEqual([limit]);
    expect(sourceProblems(limited, 'github.com/acme/agent-plugins')).toEqual([limit]);
    expect(sourceProblems(CATALOG, 'all')).toEqual([]);
  });
});

describe('Add source look-up (P-13, R17)', () => {
  it('lists what it found and turns Add on', () => {
    const text = lookupText({ kind: 'found', source: { repository: 'https://github.com/acme/agent-plugins' }, key: 'github.com/acme/agent-plugins', label: 'acme/agent-plugins', branch: 'main', commit: '0123456789abcdef', plugins: [{ name: 'acme-support', profiles: ['billing', 'disputes'] }, { name: 'acme-eng', profiles: ['release-captain'] }] });
    expect(text).toEqual({ tone: 'found', canAdd: true, text: 'Found 2 plugins with 3 profiles on main (0123456): acme-support (billing, disputes) and acme-eng (release-captain).' });
  });

  it('names the account Pane asked as for a private-or-not-found answer, and keeps Add off', () => {
    const asMe = lookupText({ kind: 'not-found', label: 'acme/secret', signedIn: true, account: 'octo' });
    expect(asMe.canAdd).toBe(false);
    expect(asMe.text).toContain('private or doesn\'t exist');
    expect(asMe.text).toContain('Pane asked as octo');
    expect(lookupText({ kind: 'not-found', label: 'acme/secret', signedIn: false }).text).toContain('gh is signed out');
  });

  it('keeps Add off for a repository with no plugins', () => {
    const text = lookupText({ kind: 'no-plugins', label: 'acme/website', branch: 'main' });
    expect(text.canAdd).toBe(false);
    expect(text.text).toContain('plugin.yaml and at least one profiles/*.yaml');
  });
});

describe('profileCatalogStore', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useProfileCatalogStore.setState({ browsing: false, catalog: null, selected: null, source: 'all', busy: null, error: null });
  });

  it('installs, then reads the catalog and the Profiles list again', async () => {
    const catalog = vi.fn(() => Promise.resolve({ success: true, data: CATALOG }));
    const install = vi.fn(() => Promise.resolve({ success: true, data: { plugin: 'acme-support', profile: 'acme-support/billing', version: '0.2.0', profiles: ['acme-support/billing'], downloaded: true, restored: false } }));
    const list = vi.fn(() => Promise.resolve({ success: true, data: { plugins: [], recoveries: [] } }));
    vi.stubGlobal('window', { electronAPI: { profiles: { catalog, install, list } } });
    const result = await useProfileCatalogStore.getState().install('acme-support/billing');
    expect(install).toHaveBeenCalledWith('acme-support/billing', undefined);
    expect(result.profiles).toEqual(['acme-support/billing']);
    expect(catalog).toHaveBeenCalledWith(false);
    expect(list).toHaveBeenCalled();
    expect(useProfileCatalogStore.getState().busy).toBeNull();
  });

  it('drops a source filter whose source went', async () => {
    const catalog = vi.fn(() => Promise.resolve({ success: true, data: { ...CATALOG, sources: [CATALOG.sources[0]] } }));
    vi.stubGlobal('window', { electronAPI: { profiles: { catalog } } });
    useProfileCatalogStore.setState({ source: 'github.com/acme/agent-plugins' });
    await useProfileCatalogStore.getState().load();
    expect(useProfileCatalogStore.getState().source).toBe('all');
  });

  it('shows the refusal when the switch is off', async () => {
    const catalog = vi.fn(() => Promise.resolve({ success: false, error: 'Profiles are off. Turn them on in Settings.' }));
    vi.stubGlobal('window', { electronAPI: { profiles: { catalog } } });
    await useProfileCatalogStore.getState().load();
    expect(useProfileCatalogStore.getState().error).toBe('Profiles are off. Turn them on in Settings.');
  });
});
