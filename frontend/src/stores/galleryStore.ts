import { create } from 'zustand';
import { boundary } from '../../../shared/validation/boundaryDecoder';
import {
  GALLERY_PAGE_SIZE,
  galleryListedSchema,
  galleryStateSchema,
  type GalleryInstalled,
  type GalleryListed,
  type GalleryState,
} from '../../../shared/types/profileGallery';
import { answer } from './profilesStore';

interface GalleryStore extends GalleryState {
  /** Reads what is installed from the gallery, and whether there is one. */
  load: () => Promise<void>;
  query: string;
  found: GalleryListed[] | null;
  /** The last answer was full, so there may be more. */
  more: boolean;
  searchError: string | null;
  /** Searches from the start, or with `next` adds the profiles after those found. */
  search: (query: string, next?: boolean) => Promise<void>;
}

let searches = 0;

/** The profile gallery (docs/CHAT_TABS.md, "The profile gallery"). Off, nothing of it shows. */
export const useGalleryStore = create<GalleryStore>((set, get) => ({
  on: false,
  installed: [],
  load: async () => {
    const read = window.electronAPI?.profiles?.galleryState;
    if (!read) return;
    try { set({ error: undefined, ...await answer(read(), galleryStateSchema) }); }
    catch (error) { set({ error: error instanceof Error ? error.message : String(error) }); }
  },
  query: '',
  found: null,
  more: false,
  searchError: null,
  search: async (query, next = false) => {
    const mine = ++searches;
    const before = next ? get().found ?? [] : [];
    set({ query, searchError: null });
    try {
      const profiles = await answer(window.electronAPI.profiles.gallerySearch(query, before.length), boundary.array(galleryListedSchema));
      if (mine === searches) set({ found: [...before, ...profiles], more: profiles.length >= GALLERY_PAGE_SIZE });
    } catch (error) {
      if (mine === searches) set({ found: next ? before : null, searchError: error instanceof Error ? error.message : String(error) });
    }
  },
}));

/** What is installed here as `profile` (`@publisher/name`), from the gallery. */
export function useGalleryInstalled(profile: string | undefined): GalleryInstalled | undefined {
  return useGalleryStore(state => (profile ? state.installed.find(item => item.profile === profile) : undefined));
}
