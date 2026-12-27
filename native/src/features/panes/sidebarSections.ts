import { create } from 'zustand';

import { secureStore } from '@/auth/secureStore';

import { DEFAULT_EXPANSION, type SectionExpansion, type SidebarSection } from './paneList';

/** Per device, not per host: the sections stay as the person left them across hosts. */
const STORAGE_KEY = 'pane.native.sidebarSections';

/** The Panes screen's sections, and the No group tile's "In groups" on Home and in the Duo's sidebar, which starts folded. */
export type StoredSection = SidebarSection | 'inGroups';
type StoredExpansion = SectionExpansion & Record<StoredSection, boolean>;
const DEFAULTS: StoredExpansion = { ...DEFAULT_EXPANSION, inGroups: false };

interface SidebarSectionsState {
  expanded: StoredExpansion;
  /** Pinned shows every row, past its preview. */
  allPinned: boolean;
  /** The sections whose header has been tapped: the Duo sidebar shows their chevron from then on. */
  touched: readonly StoredSection[];
  toggle(section: StoredSection): void;
  toggleAllPinned(): void;
}

export const useSidebarSections = create<SidebarSectionsState>(set => ({
  expanded: DEFAULTS,
  allPinned: false,
  touched: [],
  toggle: section => set(state => {
    const expanded = { ...state.expanded, [section]: !state.expanded[section] };
    const touched = state.touched.includes(section) ? state.touched : [...state.touched, section];
    save({ ...expanded, allPinned: state.allPinned, touched });
    return { expanded, touched };
  }),
  toggleAllPinned: () => set(state => {
    const allPinned = !state.allPinned;
    save({ ...state.expanded, allPinned, touched: state.touched });
    return { allPinned };
  }),
}));

function save(choices: StoredExpansion & { allPinned: boolean; touched: readonly StoredSection[] }) {
  void secureStore.setItem(STORAGE_KEY, JSON.stringify(choices)).catch(() => undefined);
}

void secureStore.getItem(STORAGE_KEY).then(saved => {
  const parsed: unknown = saved ? JSON.parse(saved) : null;
  if (!parsed || typeof parsed !== 'object') return;
  const expanded = { ...DEFAULTS };
  const sections = Object.keys(expanded) as StoredSection[];
  for (const section of sections) {
    const value = (parsed as Record<string, unknown>)[section];
    if (typeof value === 'boolean') expanded[section] = value;
  }
  const touched = (parsed as Record<string, unknown>).touched;
  useSidebarSections.setState({
    expanded,
    allPinned: (parsed as Record<string, unknown>).allPinned === true,
    touched: Array.isArray(touched) ? sections.filter(section => touched.includes(section)) : [],
  });
}).catch(() => undefined);
