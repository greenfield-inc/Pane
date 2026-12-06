import type { ProfileCatalog, ProfileCatalogPlugin, ProfileCatalogProfile, ProfileCatalogSource, ProfileInstallExpect, ProfileRemovedFork, ProfileSourceLookup } from '../../../../../shared/types/profileCatalog';
import { pluginManagementOf, type ProfilesOverview } from '../../../../../shared/types/profileEditor';
import { profileDisplayName } from '../../../utils/profileAvatar';

/**
 * Browse profiles (T-164 simplified design, state 5): which cards show for a search and the All
 * sources choice, in what order, and the words around them. Pure, so the view stays thin.
 */

/** A card's name: the profile's title, else the one Pane makes from its ref. */
export function catalogTitle(profile: Pick<ProfileCatalogProfile, 'title' | 'ref'>): string {
  return profile.title ?? profileDisplayName(profile.ref);
}

/** Search across sources: title, description, plugin, owner, skills and agents. */
function matches(profile: ProfileCatalogProfile, owner: string, words: string[]): boolean {
  const haystack = [catalogTitle(profile), profile.description ?? '', profile.ref, owner, ...profile.skills, ...profile.agents.flatMap(agent => [agent.alias, agent.agent])].join(' ').toLowerCase();
  return words.every(word => haystack.includes(word));
}

/**
 * The cards for a search and source choice (`all`, or a source's key): Recommended first, then what you
 * haven't installed, then what you have; by name within each.
 */
export function visibleProfiles(catalog: ProfileCatalog | null, query: string, source: string): ProfileCatalogProfile[] {
  if (!catalog) return [];
  const owners = new Map(catalog.sources.map(entry => [entry.key, entry.owner]));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rank = (profile: ProfileCatalogProfile) => (profile.recommended && !profile.installed ? 0 : profile.installed ? 2 : 1);
  return catalog.profiles
    .filter(profile => source === 'all' || profile.source === source)
    .filter(profile => !words.length || matches(profile, owners.get(profile.source) ?? '', words))
    .sort((a, b) => rank(a) - rank(b) || catalogTitle(a).localeCompare(catalogTitle(b)));
}

/** The photo of a card as an <img> source, only when it passed the allowlist in main. */
export function catalogPicture(profile: Pick<ProfileCatalogProfile, 'photo'>): string | undefined {
  return profile.photo ? `data:image/svg+xml;utf8,${encodeURIComponent(profile.photo)}` : undefined;
}

/** "claude · opus · high effort": the main agent's harness, model and effort. */
export function runsAs(profile: Pick<ProfileCatalogProfile, 'harness' | 'model' | 'effort'>): string {
  return [profile.harness, profile.model, profile.effort ? `${profile.effort} effort` : undefined].filter(Boolean).join(' · ');
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** How long ago, in the words the Profiles screen uses ("just now", "12 min ago", "3 h ago", "2 days ago"). */
function ago(at: number, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/**
 * The footer: what is listed, then GitHub's state ("GitHub: signed in, 4,962 requests left this hour"),
 * or, while the limit is used up, when Browse refreshes.
 */
export interface CatalogFooterText {
  listed: string;
  github: string;
}

export function catalogFooter(catalog: ProfileCatalog, now: number = Date.now()): CatalogFooterText {
  const sources = catalog.sources.filter(source => catalog.profiles.some(profile => profile.source === source.key));
  const plugins = catalog.plugins.length;
  const listed = `${catalog.profiles.length} ${catalog.profiles.length === 1 ? 'profile' : 'profiles'} in ${plugins} ${plugins === 1 ? 'plugin' : 'plugins'} from ${sources.length} ${sources.length === 1 ? 'source' : 'sources'}`;
  const limited = catalog.sources.map(source => source.refreshesAt).filter((at): at is number => !!at && at > now).sort((a, b) => a - b)[0];
  const { signedIn, remaining } = catalog.github;
  const account = signedIn ? 'signed in' : 'not signed in';
  if (limited) return { listed, github: `GitHub: ${account}, limit used up · refreshes at ${clock(limited)}` };
  return { listed, github: remaining === undefined ? `GitHub: ${account}` : `GitHub: ${account}, ${remaining.toLocaleString()} requests left this hour` };
}

/** The line under the cards: when it was listed, and that nothing was downloaded. */
export function refreshedLine(sources: ProfileCatalogSource[], now: number = Date.now()): string {
  const times = sources.map(source => source.refreshedAt).filter((at): at is number => !!at);
  if (!times.length) return 'Listed from your sources, not downloaded';
  return `Listed from your sources, not downloaded · refreshed ${ago(Math.min(...times), now)}`;
}

/** Why sources couldn't be listed this time, for `all` or one source's key: each problem once, however many sources share it. */
export function sourceProblems(catalog: ProfileCatalog | null, source: string): string[] {
  const problems = (catalog?.sources ?? []).filter(entry => source === 'all' || entry.key === source).map(entry => entry.error).filter((error): error is string => !!error);
  return [...new Set(problems)];
}

/** What Add source says about its look-up (R17), and whether Add is on. */
export interface LookupText {
  tone: 'found' | 'problem';
  text: string;
  /** Add source is on only for a look-up that found plugins. */
  canAdd: boolean;
}

export function lookupText(lookup: ProfileSourceLookup): LookupText {
  switch (lookup.kind) {
    case 'found': {
      const profiles = lookup.plugins.reduce((sum, plugin) => sum + plugin.profiles.length, 0);
      const where = lookup.commit ? `${lookup.branch} (${lookup.commit.slice(0, 7)})` : lookup.branch;
      const names = lookup.plugins.map(plugin => `${plugin.name} (${plugin.profiles.join(', ')})`).join(' and ');
      return { tone: 'found', canAdd: true, text: `Found ${lookup.plugins.length} ${lookup.plugins.length === 1 ? 'plugin' : 'plugins'} with ${profiles} ${profiles === 1 ? 'profile' : 'profiles'} on ${where}: ${names}.` };
    }
    case 'not-found': {
      const asked = lookup.account ? `Pane asked as ${lookup.account} (gh is signed in)` : lookup.signedIn ? 'Pane asked with gh\'s sign-in' : 'Pane asked without signing in (gh is signed out), so it can only see public repositories';
      return { tone: 'problem', canAdd: false, text: `GitHub says ${lookup.label} is private or doesn't exist. ${asked}, and GitHub answers the same way for both. Check the spelling, or ask its owner for access, then try again.` };
    }
    case 'no-plugins':
      return { tone: 'problem', canAdd: false, text: `No plugins in ${lookup.label}. A plugin is a folder with plugin.yaml and at least one profiles/*.yaml. Pane looked on ${lookup.commit ? `${lookup.branch} (${lookup.commit.slice(0, 7)})` : lookup.branch}.` };
    case 'already-added':
      return { tone: 'problem', canAdd: false, text: `${lookup.label} is already one of your sources.` };
  }
}

/** What Uninstall's dialog needs to say what leaves (T-164 P-12, R15, R16). */
export interface UninstallTarget {
  /** `plugin/profile`, or a plugin's name for the whole plugin. */
  ref: string;
  /** The profile's (or plugin's) name as people see it. */
  title: string;
  plugin: string;
  /** The plugin's profiles that show now, `plugin/profile`, with their titles. */
  shown: { ref: string; title: string }[];
  /** The plugin is yours (a fork, or made in Pane). */
  mine: boolean;
  /** The plugin ships with Pane: its profiles can be hidden, the plugin itself stays. */
  bundled: boolean;
}

/** What the dialog needs about `ref` (`plugin/profile` or a plugin), from the Profiles list; undefined when it isn't installed here. */
export function uninstallTargetFor(overview: ProfilesOverview | null, ref: string): UninstallTarget | undefined {
  const [pluginName, profileName] = ref.split('/');
  const plugin = overview?.plugins.find(entry => entry.name === pluginName);
  if (!plugin) return undefined;
  const shown = plugin.profiles.map(profile => ({ ref: profile.ref, title: profile.title ?? profileDisplayName(profile.ref) }));
  const title = profileName ? shown.find(entry => entry.ref === ref)?.title : plugin.name;
  if (!title) return undefined;
  return { ref, title, plugin: plugin.name, shown, mine: pluginManagementOf(plugin).managedBy === 'me', bundled: plugin.bundled };
}

/**
 * What the preview's Install sends, so main installs exactly the plugin it shows (#1916 review): its
 * source, folder and folder tree, and the source's commit when Pane knows it. Undefined when the
 * listing doesn't say its tree; main then refuses and asks for a refresh.
 */
export function installExpect(catalog: ProfileCatalog, profile: ProfileCatalogProfile): ProfileInstallExpect | undefined {
  const plugin = catalog.plugins.find(entry => entry.name === profile.plugin && entry.source === profile.source);
  if (!plugin?.tree) return undefined;
  const expect: ProfileInstallExpect = { source: plugin.source, path: plugin.path, tree: plugin.tree };
  const commit = catalog.sources.find(source => source.key === plugin.source)?.commit;
  if (commit) expect.commit = commit;
  return expect;
}

/**
 * The preview's main action: bring your edits back (a kept fork, offered until its restore is saved,
 * even once a restore stopped part way left the plugin installed), Uninstall, or Install.
 */
export function previewAction(profile: ProfileCatalogProfile, plugin: ProfileCatalogPlugin | undefined, kept: ProfileRemovedFork | undefined): 'restore' | 'uninstall' | 'install' {
  if (kept?.restoring) return 'restore';
  if (profile.installed) return 'uninstall';
  if (kept && plugin?.installedVersion === undefined) return 'restore';
  return 'install';
}
