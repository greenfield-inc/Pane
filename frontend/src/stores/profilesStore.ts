import { create } from 'zustand';
import {
  pluginManagementOf,
  profilePhotosSchema,
  profileSaveResultSchema,
  profilesOverviewSchema,
  type ProfileDetails,
  type ProfileNewFileKind,
  type ProfilePhotos,
  type ProfilePhotoSource,
  type ProfilePlugin,
  type ProfileSaveResult,
  type ProfilesOverview,
} from '../../../shared/types/profileEditor';
import { reconcileFromDisk, type FileCopy } from '../components/profiles/profileDiskSync';
import { findNode } from '../components/profiles/profilePreview';
import { profileSyncStatusSchema, type ProfileSyncStatus } from '../../../shared/types/profileSync';
import {
  pluginProposalSchema,
  pluginProposeResultSchema,
  pluginPullPreviewSchema,
  pluginPullResultSchema,
  pluginUpstreamSchema,
  type PluginProposal,
  type PluginProposeRequest,
  type PluginProposeResult,
  type PluginPullPreview,
  type PluginPullResolution,
  type PluginUpstream,
} from '../../../shared/types/pluginPull';
import { boundary, decodeOptionalBoundary, type BoundarySchema, type JsonValue } from '../../../shared/validation/boundaryDecoder';

/** Where the Profiles tab is: the list, or a profile's files with one file open. */
type ProfilesPlace = { level: 'list' } | { level: 'profile'; plugin: string; profile: string; file: string };

interface ProfilesState {
  overview: ProfilesOverview | null;
  loading: boolean;
  /** Why the list couldn't be read. */
  error: string | null;
  photos: ProfilePhotos;
  photosLoaded: boolean;
  place: ProfilesPlace;
  /** New profile's dialog is open: from the list page's button or the sidebar's New profile row (round 5). */
  creating: boolean;
  setCreating: (creating: boolean) => void;
  /** Saved file contents read so far, by `plugin/path`. */
  saved: Record<string, string>;
  /** Unsaved edits, by `plugin/path`; kept while you look at other files or leave the tab. */
  drafts: Record<string, string>;
  /** Files that changed on disk while they had unsaved edits: the new content, or null when removed (profileDiskSync.ts). */
  onDisk: Record<string, string | null>;
  /** Reads the list and the open file again, picking up changes made outside the tab. */
  refresh: () => Promise<void>;
  /** The changed-on-disk choice: take the disk's version (dropping your edit), or keep your edit. */
  resolveDiskChange: (plugin: string, file: string, take: 'disk' | 'mine') => void;
  load: () => Promise<void>;
  loadPhotos: () => Promise<void>;
  open: (plugin: string, profile: string, file?: string) => void;
  openFile: (file: string) => void;
  back: () => void;
  readFile: (plugin: string, file: string) => Promise<void>;
  edit: (plugin: string, file: string, content: string) => void;
  save: (plugin: string, file: string) => Promise<ProfileSaveResult>;
  newProfile: (name: string, agent: string) => Promise<ProfileSaveResult>;
  newFile: (plugin: string, profile: string, kind: ProfileNewFileKind, name: string) => Promise<ProfileSaveResult>;
  restore: (plugin: string) => Promise<ProfileSaveResult>;
  /** Fork to edit (T-164 P-14): the whole plugin becomes yours (Mine), with its own history. */
  fork: (plugin: string) => Promise<ProfileSaveResult>;
  /** Go back to the original: a fork's files become its source's again, and its edits stay in history. */
  returnToSource: (plugin: string) => Promise<ProfileSaveResult>;
  /** What each opened fork's source has (T-164 P-14): read when the fork opens, never merged by itself. */
  upstream: Record<string, UpstreamState>;
  /** Reads a fork's source again (the network, for a repository): its new changes and whether your copy matches it. */
  loadUpstream: (plugin: string) => Promise<void>;
  /** Review changes (R9): how each of the source's changed files would merge. Changes nothing. */
  previewPull: (plugin: string) => Promise<PluginPullPreview>;
  /** Pull: merges the source with your choices for its conflicts, as one commit Undo pull takes back. */
  pull: (plugin: string, target: string, resolutions: PluginPullResolution[]) => Promise<PluginUpstream>;
  /** Undo pull: your copy exactly as it was before the last pull. */
  undoPull: (plugin: string) => Promise<void>;
  /** Propose changes (R10): the sheet's prefill. */
  proposal: (plugin: string) => Promise<PluginProposal>;
  /** Opens the pull request, or (signed out) saves a patch and opens the compare page. Your copy doesn't change. */
  propose: (plugin: string, request: PluginProposeRequest) => Promise<PluginProposeResult>;
  /** Edit details: a profile's title and description, kept by Agent Farm on this computer (`profiles set`); empty goes back to the plugin's own. */
  setDetails: (plugin: string, profile: string, details: ProfileDetails) => Promise<ProfileSaveResult>;
  /** YAML as data for a preview (main parses it), or why it doesn't parse. */
  parseYaml: (source: string) => Promise<{ data?: JsonValue; error?: string }>;
  /** Sets your photo: the SVG file's text, which Agent Farm checks (SVG only, at most 64 KiB, no scripts). */
  setPhoto: (ref: string, svg: string) => Promise<void>;
  /** Removes your photo: the plugin's own SVG shows again, or initials when it has none. */
  removePhoto: (ref: string) => Promise<void>;
  /** Hides a saved-aside plugin's notice for good (#1740 review F-3). */
  dismissRecovery: (id: string) => Promise<void>;
  /** Opens the folder a saved-aside plugin is in. */
  openRecovery: (id: string) => Promise<void>;
  /** Hides the "moved to Mine" notice for good (T-164 P-15). */
  dismissMigration: () => Promise<void>;
  /** How each of your other computers stands with this one's profiles; null until read. */
  sync: ProfileSyncStatus | null;
  loadSync: () => Promise<void>;
  /** Sync now: sends every profile to every computer again. */
  syncNow: () => Promise<ProfileSyncStatus>;
  /** Follows sync and changes that arrive from other computers while the tab is open; returns the stop. */
  follow: () => () => void;
}

/** A fork's source as the opened profile's card shows it: being read, read, or not reachable. */
export type UpstreamState =
  | { state: 'loading'; value?: PluginUpstream }
  | { state: 'ready'; value: PluginUpstream }
  | { state: 'error'; error: string; value?: PluginUpstream };

const EMPTY_PHOTOS: ProfilePhotos = { profiles: {}, sources: {}, titles: {} };

export const fileKey = (plugin: string, file: string): string => `${plugin}/${file}`;

/**
 * The profile page shows a cover page or a file. A cover is `cover:` plus the tree id of the
 * subagent it belongs to (empty for the profile itself); no file path starts with `cover:`.
 */
export const coverPlace = (subagentId = ''): string => `cover:${subagentId}`;
export const isCoverPlace = (file: string): boolean => file.startsWith('cover:');

/** The file a page place shows on disk: the file itself, or a cover's own file when it has one. */
export function shownFile(overview: ProfilesOverview | null, plugin: string, profile: string, file: string): string | undefined {
  if (!isCoverPlace(file)) return file;
  const entry = overview?.plugins.find(item => item.name === plugin);
  const summary = entry?.profiles.find(item => item.name === profile);
  const id = file.slice('cover:'.length);
  if (!id) return summary?.cover;
  const node = summary ? findNode(summary.tree, id) : undefined;
  const ref = node?.kind === 'subagent' ? node.profile : undefined;
  return ref ? entry?.profiles.find(item => item.ref === ref)?.cover : undefined;
}

/**
 * The file on disk the open place shows, for reading only: `shownFile`, or for a cover Pane
 * generates (no cover file), the identity file its "What it does" comes from, so each poll keeps
 * and refreshes that text (review F-4). Editing stays with `shownFile`: a generated cover isn't edited.
 */
export function displayedFile(overview: ProfilesOverview | null, plugin: string, profile: string, file: string): string | undefined {
  const shown = shownFile(overview, plugin, profile, file);
  if (shown || !isCoverPlace(file)) return shown;
  const summary = overview?.plugins.find(item => item.name === plugin)?.profiles.find(item => item.name === profile);
  const id = file.slice('cover:'.length);
  if (!id) return summary?.entry || undefined;
  const node = summary ? findNode(summary.tree, id) : undefined;
  return node?.kind === 'subagent' ? node.identity || undefined : undefined;
}

const yamlAnswer =boundary.object({ data: boundary.optional(boundary.json), error: boundary.optional(boundary.string) });
/** Parsed YAML by source: previews ask again on every render. */
const parsedYaml = new Map<string, { data?: JsonValue; error?: string }>();

function api() {
  const profiles = window.electronAPI?.profiles;
  if (!profiles) throw new Error('Profiles are only in the desktop app.');
  return profiles;
}

/** A refused `profiles:*` call: its text already says what to do; `code` is main's PaneError code. */
class ProfilesCallError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = 'ProfilesCallError';
  }
}

/** The data of a `profiles:*` answer, decoded; throws its error, which already says what to do. */
async function answer<T>(call: Promise<{ success: boolean; data?: unknown; error?: string; code?: string }>, schema: BoundarySchema<T>): Promise<T> {
  const response = await call;
  if (!response.success) throw new ProfilesCallError(response.error ?? 'Pane couldn\'t change its profiles.', response.code);
  const data = decodeOptionalBoundary(response.data, schema);
  if (data === undefined) throw new Error('Pane got an answer it couldn\'t read from its profiles. Restart Pane, then try again.');
  return data;
}

/** A `profiles:*` answer that carries no data. */
const nothing: BoundarySchema<null> = { decode: () => null };

/** One refresh at a time: a slow read is never overtaken by the next poll. */
let refreshing = false;
/** Counts the tab's own changes, so a list read that started before one never undoes it (a new profile vanishing, QA round 2). */
let changes = 0;
/**
 * Reading a fork's source (Pull from source): one read per plugin at a time, since two at once
 * collide in the source cache (QA F-1). A request while one runs reads once more after it.
 */
const upstreamLoads = new Map<string, Promise<void>>();
const upstreamAgain = new Set<string>();
const upstreamTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** How long a changed plugin waits before its source is read again, so a save and its change event read once. */
export const UPSTREAM_RELOAD_DELAY_MS = 250;

/** The open file's place in `state`, as one record (profileDiskSync.ts's FileCopy). */
function copyOf(state: Pick<ProfilesState, 'saved' | 'drafts' | 'onDisk'>, key: string): FileCopy {
  const copy: FileCopy = {};
  if (key in state.saved) copy.saved = state.saved[key];
  if (key in state.drafts) copy.draft = state.drafts[key];
  if (key in state.onDisk) copy.onDisk = state.onDisk[key];
  return copy;
}

/** Writes one file's copy back into the three maps. */
function withCopy(state: Pick<ProfilesState, 'saved' | 'drafts' | 'onDisk'>, key: string, copy: FileCopy): Pick<ProfilesState, 'saved' | 'drafts' | 'onDisk'> {
  const saved = { ...state.saved };
  const drafts = { ...state.drafts };
  const onDisk = { ...state.onDisk };
  delete saved[key];
  delete drafts[key];
  delete onDisk[key];
  if (copy.saved !== undefined) saved[key] = copy.saved;
  if (copy.draft !== undefined) drafts[key] = copy.draft;
  if (copy.onDisk !== undefined) onDisk[key] = copy.onDisk;
  return { saved, drafts, onDisk };
}

function replacePlugin(overview: ProfilesOverview | null, plugin: ProfilePlugin): ProfilesOverview | null {
  if (!overview) return overview;
  const known = overview.plugins.some(entry => entry.name === plugin.name);
  return { ...overview, plugins: known ? overview.plugins.map(entry => (entry.name === plugin.name ? plugin : entry)) : [...overview.plugins, plugin] };
}

/** Drops the saved copies and drafts of a plugin's files, which a restore replaced. */
function withoutPlugin<Value>(record: Record<string, Value>, plugin: string): Record<string, Value> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !key.startsWith(`${plugin}/`)));
}

export const useProfilesStore = create<ProfilesState>((set, get) => {
  /** Applies a save's result: the plugin's new state, and its files read again when next opened. */
  /**
   * The opened fork's card read its source before this change; read it again (QA F-2): a save ends
   * Undo pull, and saving the source's files makes the copy match it. Plugins whose card never
   * loaded aren't read.
   */
  const staleUpstream = (plugin: string) => {
    if (!get().upstream[plugin]) return;
    const entry = get().overview?.plugins.find(item => item.name === plugin);
    if (entry && pluginManagementOf(entry).managedBy !== 'me') {
      // No longer a fork (Go back): nothing to read, and a later fork starts its card afresh.
      clearTimeout(upstreamTimers.get(plugin));
      upstreamTimers.delete(plugin);
      set(state => {
        const upstream = { ...state.upstream };
        delete upstream[plugin];
        return { upstream };
      });
      return;
    }
    clearTimeout(upstreamTimers.get(plugin));
    upstreamTimers.set(plugin, setTimeout(() => {
      upstreamTimers.delete(plugin);
      void get().loadUpstream(plugin);
    }, UPSTREAM_RELOAD_DELAY_MS));
  };
  const applied = (result: ProfileSaveResult, options: { upstream?: boolean } = {}): ProfileSaveResult => {
    changes += 1;
    set(state => ({ overview: replacePlugin(state.overview, result.plugin) }));
    if (options.upstream !== false) staleUpstream(result.plugin.name);
    return result;
  };
  /** After a restore or Go back to the original replaced a plugin's files: its copies and drafts here go. */
  const replaced = (plugin: string, result: ProfileSaveResult): ProfileSaveResult => {
    set(state => {
      // A file you added (New subagent, New skill) is gone after a restore: open the profile's cover instead.
      const current = state.place;
      const place = current.level === 'profile' && current.plugin === plugin && !isCoverPlace(current.file) && !result.plugin.files.includes(current.file)
        ? { ...current, file: coverPlace() }
        : current;
      return { place, saved: withoutPlugin(state.saved, plugin), drafts: withoutPlugin(state.drafts, plugin), onDisk: withoutPlugin(state.onDisk, plugin) };
    });
    return result;
  };
  return {
    overview: null,
    loading: false,
    error: null,
    photos: EMPTY_PHOTOS,
    photosLoaded: false,
    place: { level: 'list' },
    creating: false,
    setCreating: creating => set({ creating }),
    saved: {},
    drafts: {},
    onDisk: {},
    load: async () => {
      set({ loading: true });
      try {
        const overview = await answer(api().list(), profilesOverviewSchema);
        set({ overview, loading: false, error: null });
      } catch (error) {
        set({ loading: false, error: error instanceof Error ? error.message : String(error) });
      }
    },
    loadPhotos: async () => {
      if (!window.electronAPI?.profiles) return;
      try {
        const photos = await answer(api().photos(), profilePhotosSchema);
        // Unchanged photos keep the same object, so a poll doesn't redraw every avatar.
        set(state => ({ photos: JSON.stringify(photos) === JSON.stringify(state.photos) ? state.photos : photos, photosLoaded: true }));
      } catch {
        // Without photos every avatar shows its initials, which is what it shows before they load.
        set({ photosLoaded: true });
      }
    },
    // A profile opens on its cover page (build-6 feedback item 3).
    open: (plugin, profile, file) => set({ place: { level: 'profile', plugin, profile, file: file ?? coverPlace() } }),
    openFile: (file) => {
      const place = get().place;
      if (place.level === 'profile') set({ place: { ...place, file } });
    },
    back: () => set({ place: { level: 'list' } }),
    readFile: async (plugin, file) => {
      const content = await answer(api().read(plugin, file), boundary.string);
      const key = fileKey(plugin, file);
      set(state => withCopy(state, key, reconcileFromDisk(copyOf(state, key), content)));
    },
    refresh: async () => {
      if (refreshing || !window.electronAPI?.profiles) return;
      refreshing = true;
      try {
        const before = changes;
        const overview = await answer(api().list(), profilesOverviewSchema).catch(() => undefined);
        // A save or new profile that landed while this read was under way is newer than what it read.
        if (overview && before === changes && JSON.stringify(overview) !== JSON.stringify(get().overview)) set({ overview, error: null });
        // Avatars' titles and photos come from the photos answer, which `agent-farm profiles set` in a terminal changes too (F-6).
        await get().loadPhotos();
        const place = get().place;
        const shown = place.level === 'profile' ? displayedFile(get().overview, place.plugin, place.profile, place.file) : undefined;
        const openKey = place.level === 'profile' && shown ? fileKey(place.plugin, shown) : null;
        // Files you aren't looking at and haven't edited are read again when opened.
        set(state => ({ saved: Object.fromEntries(Object.entries(state.saved).filter(([key]) => key === openKey || key in state.drafts)) }));
        if (place.level !== 'profile' || !openKey || !shown) return;
        const plugin = get().overview?.plugins.find(entry => entry.name === place.plugin);
        if (!plugin) return;
        let disk: string | null | undefined = null;
        if (plugin.files.includes(shown)) disk = await answer(api().read(place.plugin, shown), boundary.string).catch(() => undefined);
        if (disk === undefined) return;
        set(state => {
          // You may have opened another file while it was read.
          const now = state.place;
          if (now.level !== 'profile' || now.file !== place.file || now.plugin !== place.plugin) return {};
          const next = withCopy(state, openKey, reconcileFromDisk(copyOf(state, openKey), disk));
          // A file removed on disk with nothing of yours in it gives way to the profile's cover page.
          if (disk === null && !(openKey in next.drafts) && !isCoverPlace(now.file)) return { ...next, place: { ...now, file: coverPlace() } };
          return next;
        });
      } finally {
        refreshing = false;
      }
    },
    resolveDiskChange: (plugin, file, take) => {
      const key = fileKey(plugin, file);
      set(state => {
        const copy = copyOf(state, key);
        if (copy.onDisk === undefined) return {};
        if (take === 'mine') {
          // Your edit stays; it is now measured against what is on disk, and Save writes it (the last save wins).
          return withCopy(state, key, { saved: copy.onDisk ?? copy.saved, draft: copy.draft });
        }
        if (copy.onDisk !== null) return withCopy(state, key, { saved: copy.onDisk });
        // Taking the disk's version of a removed file: it is gone, so open the profile's cover page.
        const place = state.place;
        return { ...withCopy(state, key, {}), place: place.level === 'profile' && place.file === file ? { ...place, file: coverPlace() } : place };
      });
    },
    edit: (plugin, file, content) => {
      const key = fileKey(plugin, file);
      set(state => {
        const drafts = { ...state.drafts };
        if (content === state.saved[key]) delete drafts[key];
        else drafts[key] = content;
        return { drafts };
      });
    },
    save: async (plugin, file) => {
      const key = fileKey(plugin, file);
      const content = get().drafts[key];
      if (content === undefined) throw new Error('There is nothing to save in this file.');
      const result = applied(await answer(api().save(plugin, [{ path: file, content }]), profileSaveResultSchema));
      set(state => {
        const drafts = { ...state.drafts };
        const onDisk = { ...state.onDisk };
        if (drafts[key] === content) delete drafts[key];
        // Your save is now what is on disk.
        delete onDisk[key];
        return { drafts, onDisk, saved: { ...state.saved, [key]: content } };
      });
      return result;
    },
    newProfile: async (name, agent) => applied(await answer(api().newProfile(name, agent), profileSaveResultSchema)),
    newFile: async (plugin, profile, kind, name) => {
      const result = applied(await answer(api().newFile(plugin, profile, kind, name), profileSaveResultSchema));
      // The identity file changed on disk too: read it again, keeping any unsaved edit of it.
      const entry = result.plugin.profiles.find(item => item.name === profile)?.entry;
      if (entry) set(state => ({ saved: Object.fromEntries(Object.entries(state.saved).filter(([key]) => key !== fileKey(plugin, entry))) }));
      return result;
    },
    restore: async (plugin) => replaced(plugin, applied(await answer(api().restore(plugin), profileSaveResultSchema))),
    // The files don't change, but plugin.yaml loses the pack's checksums: read it again when next opened.
    fork: async (plugin) => {
      const result = applied(await answer(api().fork(plugin), profileSaveResultSchema));
      set(state => ({ saved: Object.fromEntries(Object.entries(state.saved).filter(([key]) => key !== fileKey(plugin, 'plugin.yaml'))) }));
      return result;
    },
    returnToSource: async (plugin) => replaced(plugin, applied(await answer(api().returnToSource(plugin), profileSaveResultSchema))),
    upstream: {},
    loadUpstream: (plugin) => {
      const running = upstreamLoads.get(plugin);
      if (running) {
        upstreamAgain.add(plugin);
        return running;
      }
      const read = async () => {
        do {
          upstreamAgain.delete(plugin);
          const before = get().upstream[plugin];
          // What the card showed stays while the source is read again.
          set(state => ({ upstream: { ...state.upstream, [plugin]: { state: 'loading', value: before?.value } } }));
          try {
            const value = await answer(api().upstream(plugin), pluginUpstreamSchema);
            set(state => ({ upstream: { ...state.upstream, [plugin]: { state: 'ready', value } } }));
          } catch (cause) {
            const error = cause instanceof Error ? cause.message : String(cause);
            set(state => ({ upstream: { ...state.upstream, [plugin]: { state: 'error', error, value: before?.value } } }));
          }
        } while (upstreamAgain.has(plugin));
      };
      const run = read().finally(() => upstreamLoads.delete(plugin));
      upstreamLoads.set(plugin, run);
      return run;
    },
    previewPull: (plugin) => answer(api().previewPull(plugin), pluginPullPreviewSchema),
    pull: async (plugin, target, resolutions) => {
      const result = await answer(api().pull(plugin, target, resolutions), pluginPullResultSchema);
      replaced(plugin, applied({ plugin: result.plugin, path: '' }, { upstream: false }));
      set(state => ({ upstream: { ...state.upstream, [plugin]: { state: 'ready', value: result.upstream } } }));
      return result.upstream;
    },
    undoPull: async (plugin) => {
      // Undo puts files back and drops the plugin's copies here: unsaved edits would go with them (review 6209439263).
      const unsaved = Object.keys(get().drafts).filter(key => key.startsWith(`${plugin}/`)).length;
      if (unsaved) throw new Error(`${plugin} has ${unsaved === 1 ? 'an unsaved edit' : `${unsaved} unsaved edits`}. Save or discard ${unsaved === 1 ? 'it' : 'them'} first, then undo the pull. Nothing changed.`);
      replaced(plugin, applied(await answer(api().undoPull(plugin), profileSaveResultSchema), { upstream: false }));
      await get().loadUpstream(plugin);
    },
    proposal: (plugin) => answer(api().proposal(plugin), pluginProposalSchema),
    propose: (plugin, request) => answer(api().propose(plugin, request), pluginProposeResultSchema),
    setDetails: async (plugin, profile, details) => {
      const saved = applied(await answer(api().setDetails(plugin, profile, details), profileSaveResultSchema));
      // Avatars name a profile by the title the photos answer carries (T-83).
      void get().loadPhotos();
      return saved;
    },
    parseYaml: async (source) => {
      const known = parsedYaml.get(source);
      if (known) return known;
      const parsed = await answer(api().parseYaml(source), yamlAnswer).catch(error => ({ error: error instanceof Error ? error.message : String(error) }));
      if (parsedYaml.size > 200) parsedYaml.clear();
      parsedYaml.set(source, parsed);
      return parsed;
    },
    setPhoto: async (ref, svg) => {
      await answer(api().setPhoto(ref, svg), nothing);
      await get().loadPhotos();
    },
    removePhoto: async (ref) => {
      await answer(api().removePhoto(ref), nothing);
      await get().loadPhotos();
    },
    dismissRecovery: async (id) => {
      await answer(api().dismissRecovery(id), nothing);
      set(state => {
        if (!state.overview?.recovered) return {};
        const recovered = state.overview.recovered.filter(item => item.id !== id);
        return { overview: { ...state.overview, recovered: recovered.length ? recovered : undefined } };
      });
    },
    openRecovery: async (id) => {
      await answer(api().openRecovery(id), nothing);
    },
    dismissMigration: async () => {
      await answer(api().dismissMigration(), nothing);
      set(state => (state.overview?.migration ? { overview: { ...state.overview, migration: undefined } } : {}));
    },
    sync: null,
    loadSync: async () => {
      try { set({ sync: await answer(api().syncStatus(), profileSyncStatusSchema) }); }
      catch { /* The footer says nothing about other computers until it can read them. */ }
    },
    syncNow: async () => {
      const sync = await answer(api().syncNow(), profileSyncStatusSchema);
      set({ sync });
      return sync;
    },
    follow: () => {
      const profiles = window.electronAPI?.profiles;
      if (!profiles?.onSyncStatus) return () => undefined;
      const stopStatus = profiles.onSyncStatus(status => {
        const sync = decodeOptionalBoundary(status, profileSyncStatusSchema);
        if (sync) set({ sync });
      });
      // A save that arrived from another computer shows at once, the way a change outside the tab does:
      // an unedited open file reloads, and one with unsaved edits asks whether to reload or keep yours.
      const stopChanged = profiles.onChanged(() => {
        void get().refresh();
        void get().loadPhotos();
        // A synced save may end Undo pull or make the opened fork match its source (QA F-2).
        const place = get().place;
        if (place.level === 'profile') staleUpstream(place.plugin);
      });
      return () => { stopStatus(); stopChanged(); };
    },
  };
});

/** `plugin/profile` of a profile ref, without its variant. */
function qualified(ref: string): string {
  return ref.split(':')[0];
}

/** A profile's photo here (yours, else the plugin's own SVG, as Agent Farm resolves it); undefined shows its initials. */
export function profilePicture(photos: ProfilePhotos, ref: string | undefined): string | undefined {
  if (!ref) return undefined;
  return photos.profiles[qualified(ref)];
}

export function profilePhotoSource(photos: ProfilePhotos, ref: string): ProfilePhotoSource {
  const name = qualified(ref);
  if (!photos.profiles[name]) return 'default';
  return photos.sources[name] ?? 'plugin';
}

let photosRequested = false;

/** Loads this computer's profile photos once, the first time an avatar asks. */
export function ensureProfilePhotos(): void {
  if (photosRequested) return;
  photosRequested = true;
  void useProfilesStore.getState().loadPhotos();
}
