import { create } from 'zustand';
import type { PageImageSource } from '../../../../../shared/types/approvalPage';
import { pageImages, type ViewerImage } from './approvalImages';

/**
 * Pane's image viewer for an approval (D-680): which approval it is open for, and the image clicked.
 * One viewer at a time; it shows over that approval's own split.
 */
export interface OpenImage {
  itemId: string;
  /** The tab the image was clicked in, and the image as that tab showed it. */
  tabKey: string;
  src: string;
  /** The only images to walk: a comment's own. Without it, every image in the approval. */
  list?: ViewerImage[];
}

interface ImageViewerState {
  open: OpenImage | null;
  show: (open: OpenImage) => void;
  close: () => void;
}

export const useImageViewerStore = create<ImageViewerState>((set) => ({
  open: null,
  show: (open) => set({ open }),
  close: () => set({ open: null }),
}));

export function openImageViewer(open: OpenImage): void {
  useImageViewerStore.getState().show(open);
}

export function closeImageViewer(): void {
  useImageViewerStore.getState().close();
}

/**
 * Pages already on screen (an Explainer or linked page the column has read), by approval and tab:
 * the viewer parses their images when it opens rather than reading them again. Kept for the tabs
 * shown lately only.
 */
export interface ShownPage {
  html: string;
  tabLabel: string;
  source: PageImageSource;
}

const shownTabs = new Map<string, ShownPage>();
const MAX_SHOWN_TABS = 8;

function shownKey(itemId: string, tabKey: string): string {
  return `${itemId}\0${tabKey}`;
}

export function noteShownPage(itemId: string, tabKey: string, page: ShownPage): void {
  const key = shownKey(itemId, tabKey);
  shownTabs.delete(key);
  shownTabs.set(key, page);
  while (shownTabs.size > MAX_SHOWN_TABS) {
    const oldest = shownTabs.keys().next().value;
    if (oldest === undefined) break;
    shownTabs.delete(oldest);
  }
}

/** A shown tab's images, parsed now. */
export function shownTabImages(itemId: string, tabKey: string): ViewerImage[] | undefined {
  const page = shownTabs.get(shownKey(itemId, tabKey));
  return page && pageImages(page.html, page.tabLabel, tabKey, page.source);
}
