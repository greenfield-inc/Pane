import { boundary, type BoundarySchema } from './boundaryDecoder';
import type { ParsedArgs } from './commands';
import { confirmMutation } from './daemonActions';
import { invokeDaemon } from './daemonClient';
import { RunpaneError } from './errors';

// `runpane profiles` (T-164 P-16): install and uninstall profiles from your profile sources, and add or
// remove sources, as Browse profiles does. Pane checks every value and refuses while the Profiles
// switch is off; this file shapes the requests and prints the answers. The shapes mirror
// shared/types/profileCatalog.ts.

interface ProfileSourceSpec {
  repository: string;
  ref?: string;
  path?: string;
}

interface ProfileCatalogSource extends ProfileSourceSpec {
  key: string;
  label: string;
  owner: string;
  kind: 'pane' | 'known' | 'installed' | 'added';
  branch?: string;
  commit?: string;
  refreshedAt?: number;
  refreshesAt?: number;
  error?: string;
  webUrl?: string;
}

interface ProfileCatalogProfile {
  ref: string;
  plugin: string;
  name: string;
  source: string;
  title?: string;
  description?: string;
  photo?: string;
  photoRefused?: string;
  harness?: string;
  model?: string;
  effort?: string;
  variants?: string[];
  agents: { alias: string; agent: string }[];
  skills: string[];
  recommended: boolean;
  installed: boolean;
  filesUrl?: string;
}

interface ProfileCatalog {
  sources: ProfileCatalogSource[];
  plugins: { name: string; version: string; path: string; source: string; profiles: string[]; installedVersion?: string }[];
  profiles: ProfileCatalogProfile[];
  github: { signedIn: boolean; remaining?: number; limit?: number; resetAt?: number };
  removedForks: { plugin: string; removedAt: number; expiresAt: number }[];
}

type ProfileSourceLookup =
  | { kind: 'found'; source: ProfileSourceSpec; key: string; label: string; branch: string; commit?: string; plugins: { name: string; profiles: string[] }[] }
  | { kind: 'not-found'; label: string; signedIn: boolean; account?: string }
  | { kind: 'no-plugins'; label: string; branch: string; commit?: string }
  | { kind: 'already-added'; label: string; key: string };

const sourceSpecSchema: BoundarySchema<ProfileSourceSpec> = boundary.object({
  repository: boundary.nonEmptyString,
  ref: boundary.optional(boundary.string),
  path: boundary.optional(boundary.string),
});

const catalogSchema: BoundarySchema<ProfileCatalog> = boundary.object({
  sources: boundary.array(boundary.object({
    repository: boundary.nonEmptyString,
    ref: boundary.optional(boundary.string),
    path: boundary.optional(boundary.string),
    key: boundary.nonEmptyString,
    label: boundary.string,
    owner: boundary.string,
    kind: boundary.enumeration('pane', 'known', 'installed', 'added'),
    branch: boundary.optional(boundary.string),
    commit: boundary.optional(boundary.string),
    refreshedAt: boundary.optional(boundary.number),
    refreshesAt: boundary.optional(boundary.number),
    error: boundary.optional(boundary.string),
    webUrl: boundary.optional(boundary.string),
  })),
  plugins: boundary.array(boundary.object({
    name: boundary.nonEmptyString,
    version: boundary.string,
    path: boundary.string,
    source: boundary.string,
    profiles: boundary.array(boundary.string),
    installedVersion: boundary.optional(boundary.string),
  })),
  profiles: boundary.array(boundary.object({
    ref: boundary.nonEmptyString,
    plugin: boundary.nonEmptyString,
    name: boundary.nonEmptyString,
    source: boundary.string,
    title: boundary.optional(boundary.string),
    description: boundary.optional(boundary.string),
    photo: boundary.optional(boundary.string),
    photoRefused: boundary.optional(boundary.string),
    harness: boundary.optional(boundary.string),
    model: boundary.optional(boundary.string),
    effort: boundary.optional(boundary.string),
    variants: boundary.optional(boundary.array(boundary.string)),
    agents: boundary.array(boundary.object({ alias: boundary.string, agent: boundary.string })),
    skills: boundary.array(boundary.string),
    recommended: boundary.boolean,
    installed: boundary.boolean,
    filesUrl: boundary.optional(boundary.string),
  })),
  github: boundary.object({
    signedIn: boundary.boolean,
    remaining: boundary.optional(boundary.number),
    limit: boundary.optional(boundary.number),
    resetAt: boundary.optional(boundary.number),
  }),
  removedForks: boundary.array(boundary.object({ plugin: boundary.string, removedAt: boundary.number, expiresAt: boundary.number })),
});

const lookupSchema: BoundarySchema<ProfileSourceLookup> = boundary.union(
  boundary.object({
    kind: boundary.literal('found'),
    source: sourceSpecSchema,
    key: boundary.string,
    label: boundary.string,
    branch: boundary.string,
    commit: boundary.optional(boundary.string),
    plugins: boundary.array(boundary.object({ name: boundary.string, profiles: boundary.array(boundary.string) })),
  }),
  boundary.object({ kind: boundary.literal('not-found'), label: boundary.string, signedIn: boundary.boolean, account: boundary.optional(boundary.string) }),
  boundary.object({ kind: boundary.literal('no-plugins'), label: boundary.string, branch: boundary.string, commit: boundary.optional(boundary.string) }),
  boundary.object({ kind: boundary.literal('already-added'), label: boundary.string, key: boundary.string }),
);

const installResultSchema = boundary.object({
  plugin: boundary.string,
  profile: boundary.string,
  version: boundary.string,
  profiles: boundary.array(boundary.string),
  downloaded: boundary.boolean,
  restored: boundary.boolean,
});

const uninstallResultSchema = boundary.object({
  plugin: boundary.string,
  removed: boundary.array(boundary.string),
  pluginRemoved: boundary.boolean,
  keptFork: boundary.optional(boundary.string),
});

const removeResultSchema = boundary.object({ removed: boundary.string });

/** The word the command needs: the plugin/profile, or the source. */
function target(parsed: ParsedArgs, what: string, example: string): string {
  if (parsed.profileTarget?.trim()) return parsed.profileTarget.trim();
  throw new RunpaneError('PROFILES_INVALID', `runpane ${parsed.command} needs ${what}. Nothing was changed.`, `Run \`${example}\`; \`runpane profiles sources list\` shows the sources and their profiles.`);
}

export async function runProfilesInstall(parsed: ParsedArgs): Promise<number> {
  const ref = target(parsed, 'the profile to install, as plugin/profile', 'runpane profiles install <plugin/profile> --yes');
  await confirmMutation(parsed);
  const request = { ref, yes: true, ...(parsed.profileRestore && { restore: true }) };
  const result = await invokeDaemon('runpane:profiles:install', [request], installResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  console.log(`Installed ${result.profile} (${result.plugin} ${result.version}${result.downloaded ? ', downloaded' : ''}).`);
  if (result.restored) console.log(`Your edits to ${result.plugin} came back from its kept fork.`);
  console.log(`${result.plugin} profiles in Profiles now: ${result.profiles.join(', ')}`);
  return 0;
}

export async function runProfilesUninstall(parsed: ParsedArgs): Promise<number> {
  const ref = target(parsed, 'the profile to hide, as plugin/profile, or a plugin\'s name', 'runpane profiles uninstall <plugin/profile> --yes');
  await confirmMutation(parsed);
  const result = await invokeDaemon('runpane:profiles:uninstall', [{ ref, yes: true }], uninstallResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  const removed = result.removed.length > 0 ? result.removed.join(', ') : 'no profiles';
  console.log(result.pluginRemoved
    ? `Uninstalled ${result.plugin}: removed ${removed} and the plugin's files.`
    : `Hid ${removed} from Profiles; ${result.plugin} stays installed.`);
  if (result.keptFork) {
    console.log(`Your edits are kept for 30 days at ${result.keptFork}; \`runpane profiles install ${result.removed[0] ?? `${result.plugin}/<profile>`} --restore --yes\` brings them back.`);
  }
  return 0;
}

/** One line per source, then its profiles indented, with installed ones marked. Photos stay out of it. */
export function formatCatalog(catalog: ProfileCatalog): string[] {
  const lines: string[] = [];
  for (const source of catalog.sources) {
    const parts = [source.label, source.kind];
    if (source.branch) parts.push(source.branch);
    if (source.error) parts.push(`error: ${source.error}`);
    lines.push(parts.join('  '));
    const profiles = catalog.profiles.filter((profile) => profile.source === source.key);
    for (const profile of profiles) lines.push(`  ${profile.ref}${profile.installed ? '  installed' : ''}`);
    if (profiles.length === 0 && !source.error) lines.push('  (no profiles)');
  }
  if (catalog.sources.length === 0) lines.push('No profile sources.');
  for (const fork of catalog.removedForks) {
    lines.push(`Kept edits of ${fork.plugin} until ${new Date(fork.expiresAt).toISOString()}: \`runpane profiles install ${fork.plugin}/<profile> --restore --yes\` brings them back.`);
  }
  if (!catalog.github.signedIn) lines.push('gh is signed out, so Pane reads GitHub without a token, at a lower rate limit. `gh auth login` raises it.');
  return lines;
}

export async function runProfilesSourcesList(parsed: ParsedArgs): Promise<number> {
  const request = parsed.profileRefresh ? { refresh: true } : {};
  const catalog = await invokeDaemon('runpane:profiles:sources:list', [request], catalogSchema, { paneDir: parsed.paneDir });
  if (parsed.json) console.log(JSON.stringify(catalog, null, 2));
  else console.log(formatCatalog(catalog).join('\n'));
  return 0;
}

/** Why a source can't be added, as an error: private or missing, or holding no plugins. */
function lookupFailure(lookup: Extract<ProfileSourceLookup, { kind: 'not-found' | 'no-plugins' }>): RunpaneError {
  const nothing = 'Nothing was saved.';
  if (lookup.kind === 'no-plugins') {
    return new RunpaneError(
      'PROFILE_SOURCE_NO_PLUGINS',
      `${lookup.label} (${lookup.branch}) has no Pane plugins. A plugin is a folder with a plugin.yaml and at least one profiles/*.yaml. ${nothing}`,
      'Point at the folder that holds the plugins with a tree link (https://github.com/<owner>/<repo>/tree/<branch>/<folder>), or add a plugin to the repository first.',
    );
  }
  const asked = lookup.account
    ? `, as far as ${lookup.account} (the GitHub account gh is signed in as) can see`
    : lookup.signedIn ? '' : '; gh is signed out, so Pane could only see public repositories';
  return new RunpaneError(
    'PROFILE_SOURCE_NOT_FOUND',
    `${lookup.label} is private or doesn't exist${asked}. ${nothing}`,
    lookup.signedIn
      ? 'Check the address, or sign in to gh as an account that can see it (`gh auth login`).'
      : 'Check the address; if it is private, sign in with `gh auth login` and try again.',
  );
}

/** What a look-up found, as lines: the source and branch, then each plugin with its profiles. */
export function formatFound(lookup: Extract<ProfileSourceLookup, { kind: 'found' }>, saved: boolean, input: string): string[] {
  const count = `${lookup.plugins.length} plugin${lookup.plugins.length === 1 ? '' : 's'}`;
  const lines = [saved ? `Added ${lookup.label} (${lookup.branch}): ${count}.` : `Found ${lookup.label} on ${lookup.branch}: ${count}.`];
  for (const plugin of lookup.plugins) lines.push(`  ${plugin.name}: ${plugin.profiles.join(', ') || '(no profiles)'}`);
  lines.push(saved
    ? 'Install one with `runpane profiles install <plugin/profile> --yes`.'
    : `Nothing was saved. \`runpane profiles sources add ${input} --yes\` adds it.`);
  return lines;
}

export async function runProfilesSourcesAdd(parsed: ParsedArgs): Promise<number> {
  const source = target(parsed, 'the source to add: a GitHub URL, owner/repo, a tree link, or a Git URL', 'runpane profiles sources add <owner/repo> --yes');
  const check = parsed.profileCheck === true;
  // --check only looks it up, so it needs no --yes.
  if (!check) await confirmMutation(parsed);
  const request = check ? { source, check: true } : { source, yes: true };
  const lookup = await invokeDaemon('runpane:profiles:sources:add', [request], lookupSchema, { paneDir: parsed.paneDir });
  if (lookup.kind === 'not-found' || lookup.kind === 'no-plugins') throw lookupFailure(lookup);
  if (parsed.json) {
    console.log(JSON.stringify(lookup, null, 2));
    return 0;
  }
  if (lookup.kind === 'already-added') console.log(`${lookup.label} is already one of your sources (${lookup.key}). Nothing changed.`);
  else console.log(formatFound(lookup, !check, source).join('\n'));
  return 0;
}

export async function runProfilesSourcesRemove(parsed: ParsedArgs): Promise<number> {
  const source = target(parsed, 'the source to remove: its key, URL or owner/repo', 'runpane profiles sources remove <owner/repo> --yes');
  await confirmMutation(parsed);
  const result = await invokeDaemon('runpane:profiles:sources:remove', [{ source, yes: true }], removeResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) console.log(JSON.stringify(result, null, 2));
  else console.log(`Removed the source ${result.removed}. Plugins installed from it stay.`);
  return 0;
}
