import { UserCheck } from 'lucide-react';
import { cn } from '../../utils/cn';
import { useNavigationStore } from '../../stores/navigationStore';
import { isProfilesEnabled, useConfigStore } from '../../stores/configStore';
import { toggleProfiles } from './profilesNavigation';
import { ProfilesUpdatesDot } from './ProfileUpdates';

/** The sidebar row classes ProjectSessionList's other entries use (Loops, Approvals, To-dos). */
const ROW = 'mx-2 flex w-[calc(100%-1rem)] items-center gap-2 px-2 text-left transition-colors h-7 rounded-md text-[13px] hover:bg-surface-hover hover:text-text-primary';

/** Whether Profiles shows in the sidebar: desktop only, with the Profiles switch on (D-474). */
function useProfilesShown(): boolean {
  const on = useConfigStore(state => isProfilesEnabled(state.config));
  return on && !!window.electronAPI?.profiles;
}

/**
 * Profiles (T-63), under To-dos: opens the Profiles tab, and clicked again returns to the view you
 * left. It is a single row in both the one-machine and the All machines sidebar: the profiles are
 * picked in the Profiles screen, whose back arrow returns to All profiles (D-518 removed the list
 * round 5 put under this row). Desktop only, and only with the Profiles switch on (D-474); off, the
 * sidebar is main's.
 */
export function ProfilesNavRow() {
  const open = useNavigationStore(state => state.activeView === 'profiles');
  if (!useProfilesShown()) return null;
  return (
    <button
      type="button"
      data-testid="profiles-nav"
      data-sidebar-item
      data-sidebar-key="profiles"
      // Not aria-expanded: the sidebar keeps focus on a toggle, and Enter here goes into Profiles.
      aria-pressed={open}
      aria-label="Profiles"
      title="Profiles"
      onClick={toggleProfiles}
      className={cn(ROW, open ? 'bg-surface-hover text-text-primary' : 'text-text-secondary')}
    >
      <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="flex-1">Profiles</span>
      <ProfilesUpdatesDot />
    </button>
  );
}

/** The compact rail's Profiles button. */
export function ProfilesRailButton({ buttonClass, activeClass, idleClass }: { buttonClass: string; activeClass: string; idleClass: string }) {
  const open = useNavigationStore(state => state.activeView === 'profiles');
  if (!useProfilesShown()) return null;
  return (
    <button type="button" data-testid="compact-profiles" data-compact-rail-item data-sidebar-destination onClick={toggleProfiles} aria-pressed={open} aria-label="Profiles" className={`${buttonClass} ${open ? activeClass : idleClass}`}>
      <span className="relative flex">
        <UserCheck className="h-4 w-4" />
        {/* A quiet dot when updates exist (T-164), no count, in a fixed box at the icon's corner. */}
        <span className="absolute -right-1.5 -top-1.5"><ProfilesUpdatesDot /></span>
      </span>
    </button>
  );
}
