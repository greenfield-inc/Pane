import { create } from 'zustand';
import {
  profileCatalogSchema,
  profileInstallResultSchema,
  profileSourceLookupSchema,
  profileUninstallResultSchema,
  type ProfileCatalog,
  type ProfileInstallOptions,
  type ProfileInstallResult,
  type ProfileSourceLookup,
  type ProfileUninstallResult,
} from '../../../shared/types/profileCatalog';
import { boundary, decodeOptionalBoundary, type BoundarySchema } from '../../../shared/validation/boundaryDecoder';
import { useProfilesStore } from './profilesStore';

/**
 * Browse profiles (T-164 rev 2, P-11, P-12, P-13; simplified design state 5): the view a button on
 * Profiles opens, its catalog, the card whose preview shows, and Install, Uninstall and Add source.
 * Kept apart from the Profiles list's own store; a change here reads the list again.
 */
interface ProfileCatalogState {
  /** The Browse view is open in place of the Profiles list. */
  browsing: boolean;
  catalog: ProfileCatalog | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  /** The card whose preview shows, `plugin/profile`. */
  selected: string | null;
  query: string;
  /** `all`, or the key of the one source shown. */
  source: string;
  /** The profile being installed or uninstalled. */
  busy: string | null;
  open: () => void;
  close: () => void;
  load: (refresh?: boolean) => Promise<void>;
  select: (ref: string | null) => void;
  setQuery: (query: string) => void;
  setSource: (source: string) => void;
  install: (ref: string, options?: ProfileInstallOptions) => Promise<ProfileInstallResult>;
  uninstall: (ref: string) => Promise<ProfileUninstallResult>;
  lookup: (input: string) => Promise<ProfileSourceLookup>;
  addSource: (input: string) => Promise<ProfileSourceLookup>;
  removeSource: (key: string) => Promise<void>;
}

function api() {
  const profiles = window.electronAPI?.profiles;
  if (!profiles) throw new Error('Profiles are only in the desktop app.');
  return profiles;
}

async function answer<T>(call: Promise<{ success: boolean; data?: unknown; error?: string }>, schema: BoundarySchema<T>): Promise<T> {
  const response = await call;
  if (!response.success) throw new Error(response.error ?? 'Pane couldn\'t change its profiles.');
  const data = decodeOptionalBoundary(response.data, schema);
  if (data === undefined) throw new Error('Pane got an answer it couldn\'t read about your sources. Restart Pane, then try again.');
  return data;
}

/** The catalog read in flight: a plain load joins it; a refresh always reads again. */
let reading: Promise<void> | null = null;

export const useProfileCatalogStore = create<ProfileCatalogState>((set, get) => {
  /** After a change: the catalog and the Profiles list read again, so both show it. */
  const changed = async () => {
    await Promise.all([get().load(), useProfilesStore.getState().load()]);
  };
  return {
    browsing: false,
    catalog: null,
    loading: false,
    refreshing: false,
    error: null,
    selected: null,
    query: '',
    source: 'all',
    busy: null,
    open: () => {
      set({ browsing: true });
      void get().load();
    },
    close: () => set({ browsing: false, selected: null }),
    load: async (refresh = false) => {
      if (reading && !refresh) return reading;
      set(refresh ? { refreshing: true } : { loading: true });
      const work = (async () => {
        try {
          const catalog = await answer(api().catalog(refresh), profileCatalogSchema);
          set(state => ({
            catalog,
            error: null,
            // A source that went (removed here or on another computer) stops filtering.
            source: state.source === 'all' || catalog.sources.some(source => source.key === state.source) ? state.source : 'all',
          }));
        } catch (error) {
          set({ error: error instanceof Error ? error.message : String(error) });
        } finally {
          set({ loading: false, refreshing: false });
        }
      })();
      const current = work.finally(() => { if (reading === current) reading = null; });
      reading = current;
      return current;
    },
    select: ref => set({ selected: ref }),
    setQuery: query => set({ query }),
    setSource: source => set({ source }),
    install: async (ref, options) => {
      set({ busy: ref });
      try {
        const result = await answer(api().install(ref, options), profileInstallResultSchema);
        await changed();
        return result;
      } finally {
        set({ busy: null });
      }
    },
    uninstall: async ref => {
      set({ busy: ref });
      try {
        const result = await answer(api().uninstall(ref), profileUninstallResultSchema);
        await changed();
        return result;
      } finally {
        set({ busy: null });
      }
    },
    lookup: input => answer(api().lookupSource(input), profileSourceLookupSchema),
    addSource: async input => {
      const lookup = await answer(api().addSource(input), profileSourceLookupSchema);
      if (lookup.kind === 'found') await get().load();
      return lookup;
    },
    removeSource: async key => {
      await answer(api().removeSource(key), boundary.object({ removed: boundary.string }));
      await get().load();
    },
  };
});
