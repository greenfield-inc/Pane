import path from 'path';
import { boundary, decodeOptionalBoundary, type JsonObject, type JsonValue } from '../../../../../shared/validation/boundaryDecoder';
import { svgPhotoProblem } from '../svgPhotoCheck';
import { boundedYamlObject } from './boundedYaml';

/**
 * Reads the plugins and profiles of a source from its files, without installing anything (T-164
 * P-11): the GitHub reader hands it the repository's tree and fetches a file only when it is read;
 * the Git reader hands it a partial clone. A plugin is a folder with plugin.yaml and at least one
 * profiles/*.yaml. Per profile it reads the profile's YAML, its main agent's front-matter and its
 * photo, and nothing else, so a listing costs about three reads per profile.
 */

/**
 * A read that failed for a reason outside the file (the network, GitHub's rate limit), not because the
 * file is bad: the parser never treats it as a skipped file, so a reader keeps its last complete
 * listing instead of saving a partial one (#1916 review).
 */
export class SourceReadFailed extends Error {
  constructor(message: string, readonly rateLimited = false) {
    super(message);
    this.name = 'SourceReadFailed';
  }
}

/** Skips a file the parser can't use, but lets a failed read through to the reader. */
function skipped<T>(error: Error): T | undefined {
  if (error instanceof SourceReadFailed) throw error;
  return undefined;
}

/** A source's files: every path (relative, with `/`), and a read of one. */
export interface CatalogFiles {
  paths: string[];
  read: (file: string) => Promise<Buffer>;
}

interface ListedProfile {
  name: string;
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
}

export interface ListedPlugin {
  name: string;
  version: string;
  /** Its folder in the source; empty at the root. */
  path: string;
  /** The Git tree SHA of its folder at the listed commit: Install installs only exactly this (#1916 review). */
  tree?: string;
  profiles: ListedProfile[];
}

const NAME = /^[a-z][a-z0-9_-]*$/;
/** Folders a plugin is never found in. */
const SKIPPED = /(^|\/)(node_modules|\.[^/]+)\//;

/** The folders that hold a plugin: plugin.yaml beside a profiles/ folder with at least one profile. */
function pluginFolders(paths: readonly string[]): string[] {
  const all = new Set(paths);
  const folders: string[] = [];
  for (const file of paths) {
    if (SKIPPED.test(file)) continue;
    if (file !== 'plugin.yaml' && !file.endsWith('/plugin.yaml')) continue;
    const folder = file === 'plugin.yaml' ? '' : file.slice(0, -'/plugin.yaml'.length);
    const prefix = folder ? `${folder}/profiles/` : 'profiles/';
    if ([...all].some(entry => entry.startsWith(prefix) && /^[a-z][a-z0-9_-]*\.yaml$/.test(entry.slice(prefix.length)))) folders.push(folder);
  }
  return folders.sort();
}

const yamlObject = boundedYamlObject;

/** A Markdown file's YAML front-matter, when it has one. */
function frontMatter(text: string): JsonObject | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text.replace(/^﻿/, ''));
  return match ? yamlObject(match[1]) : undefined;
}

const text = (value: JsonValue | undefined): string | undefined => {
  const decoded = decodeOptionalBoundary(value ?? null, boundary.string);
  return decoded?.trim() ? decoded.trim() : undefined;
};

/** The default variant's agent of a profile (or variant set): `variants[default].agent`, else its own `agent`. */
/** A profile's main agent, and its variants' names when it has a variant set. */
interface DefaultAgent {
  agent?: string;
  variants?: string[];
}

function defaultAgent(data: JsonObject): DefaultAgent {
  const variants = decodeOptionalBoundary(data.variants ?? null, boundary.record(boundary.jsonObject));
  if (variants && Object.keys(variants).length) {
    const names = Object.keys(variants);
    const chosen = text(data.default) && variants[text(data.default) ?? ''] ? text(data.default) ?? names[0] : names[0];
    return { agent: text(variants[chosen]?.agent), variants: names };
  }
  return { agent: text(data.agent) };
}

/** An agent's subagents (Agent Farm's `subagents`, or the older `links`), by alias. */
function subagents(data: JsonObject): { alias: string; agent: string }[] {
  const links = decodeOptionalBoundary(data.subagents ?? data.links ?? null, boundary.record(boundary.json));
  return Object.entries(links ?? {}).map(([alias, link]) => {
    const object = decodeOptionalBoundary(link, boundary.jsonObject);
    return { alias, agent: text(object?.agent) ?? text(link) ?? alias };
  });
}

/** Reads a plugin's listing from the files of its folder. */
async function readPlugin(files: CatalogFiles, folder: string): Promise<ListedPlugin | undefined> {
  const at = (relative: string) => (folder ? `${folder}/${relative}` : relative);
  const has = new Set(files.paths);
  const manifest = yamlObject((await files.read(at('plugin.yaml'))).toString('utf8'));
  const name = text(manifest?.name);
  if (!manifest || !name || !NAME.test(name)) return undefined;
  const version = text(manifest.version) ?? '';
  const profileNames = files.paths
    .filter(file => file.startsWith(at('profiles/')))
    .map(file => /^([a-z][a-z0-9_-]*)\.yaml$/.exec(file.slice(at('profiles/').length))?.[1])
    .filter((profile): profile is string => !!profile)
    .sort();
  /** An agent's front-matter, read once: `agents/<name>.md`, or a variant set's default variant. */
  const agents = new Map<string, Promise<JsonObject | undefined>>();
  // `chain` is the variant sets being resolved: one that leads back to itself has no main agent, rather
  // than waiting on its own pending read forever (#1916 review).
  const agentData = (agent: string, depth = 0, chain: readonly string[] = []): Promise<JsonObject | undefined> => {
    const own = agent.startsWith(`${name}/`) ? agent.slice(name.length + 1) : agent;
    if (!NAME.test(own) || chain.includes(own)) return Promise.resolve(undefined);
    const cached = agents.get(own);
    if (cached) return cached;
    const read = (async () => {
      if (has.has(at(`agents/${own}.md`))) return frontMatter((await files.read(at(`agents/${own}.md`))).toString('utf8'));
      if (depth < 2 && has.has(at(`agents/${own}.yaml`))) {
        const set = yamlObject((await files.read(at(`agents/${own}.yaml`))).toString('utf8'));
        const next = set ? defaultAgent(set).agent : undefined;
        return next ? agentData(next, depth + 1, [...chain, own]) : undefined;
      }
      return undefined;
    })().catch(error => skipped<JsonObject>(error));
    agents.set(own, read);
    return read;
  };
  const profiles: ListedProfile[] = [];
  for (const profileName of profileNames) {
    // A profile file that can't be read (over its budget) skips that profile, not its plugin.
    const bytes = await files.read(at(`profiles/${profileName}.yaml`)).catch(error => skipped<Buffer>(error));
    const data = bytes ? yamlObject(bytes.toString('utf8').replace(/^﻿/, '')) : undefined;
    if (!data) continue;
    const profile: ListedProfile = { name: profileName, agents: [], skills: [] };
    const title = text(data.title);
    const description = text(data.description);
    if (title) profile.title = title;
    if (description) profile.description = description;
    const { agent, variants } = defaultAgent(data);
    if (variants && variants.length > 1) profile.variants = variants;
    const main = agent ? await agentData(agent) : undefined;
    if (main) {
      const harness = text(main.harness);
      const modelObject = decodeOptionalBoundary(main.model ?? null, boundary.jsonObject);
      const model = text(modelObject?.name) ?? text(main.model);
      const effort = text(modelObject?.reasoning) ?? text(main.reasoning_effort);
      if (harness) profile.harness = harness;
      if (model) profile.model = model;
      if (effort) profile.effort = effort;
      profile.skills = (decodeOptionalBoundary(main.skills ?? null, boundary.array(boundary.json)) ?? []).map(skill => text(skill)).filter((skill): skill is string => !!skill);
      profile.agents = subagents(main);
    }
    const photo = text(data.photo);
    if (photo) {
      // A photo sits next to its profile (Agent Farm's rule): profiles/<file>.svg.
      const file = path.posix.normalize(at(`profiles/${photo}`));
      if (path.posix.dirname(file) !== at('profiles').replace(/\/$/, '') || !has.has(file)) {
        profile.photoRefused = 'it is not next to the profile';
      } else {
        const bytes = await files.read(file).catch(error => skipped<Buffer>(error));
        const problem = bytes ? svgPhotoProblem(bytes) : 'it could not be read';
        if (problem) profile.photoRefused = problem;
        else if (bytes) profile.photo = bytes.toString('utf8');
      }
    }
    profiles.push(profile);
  }
  return profiles.length ? { name, version, path: folder, profiles } : undefined;
}

/** Every plugin in a source's files, in folder order; a plugin that can't be read is left out. */
export async function readCatalog(files: CatalogFiles): Promise<ListedPlugin[]> {
  const plugins: ListedPlugin[] = [];
  for (const folder of pluginFolders(files.paths)) {
    const plugin = await readPlugin(files, folder).catch(error => skipped<ListedPlugin>(error));
    if (plugin && !plugins.some(entry => entry.name === plugin.name)) plugins.push(plugin);
  }
  return plugins;
}
