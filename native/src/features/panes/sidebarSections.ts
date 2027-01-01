import { create } from 'zustand';

import { secureStore } from '@/auth/secureStore';

import { DEFAULT_EXPANSION, type SectionExpansion, type SidebarSection } from './paneList';

/** Per device, not per host: the sections stay as the person left them across hosts. */
const STORAGE_KEY = 'pane.native.sidebarSections';

interface SidebarSectionsState {
  expanded: SectionExpansion;
  /** Pinned shows every row, past its preview. */
  allPinned: boolean;
  /** The sections whose header has been tapped: the Duo sidebar shows their chevron from then on. */
  touched: readonly SidebarSection[];
  toggle(section: SidebarSection): void;
  toggleAllPinned(): void;
}

export const useSidebarSections = create<SidebarSectionsState>(set => ({
  expanded: DEFAULT_EXPANSION,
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

function save(choices: SectionExpansion & { allPinned: boolean; touched: readonly SidebarSection[] }) {
  void secureStore.setItem(STORAGE_KEY, JSON.stringify(choices)).catch(() => undefined);
}

void secureStore.getItem(STORAGE_KEY).then(saved => {
  const parsed: unknown = saved ? JSON.parse(saved) : null;
  if (!parsed || typeof parsed !== 'object') return;
  const expanded = { ...DEFAULT_EXPANSION };
  const sections = Object.keys(expanded) as SidebarSection[];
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
