import { organizationLabel } from '../../../../shared/types/paneCloud';
import { useNavigationStore } from '../../stores/navigationStore';
import { usePaneCloudStore } from '../../stores/paneCloudStore';
import { cn } from '../../utils/cn';
import { SIDEBAR_NAV_ROW } from '../sidebarRow';
import { Tooltip } from '../ui/Tooltip';
import { toggleCloud, useCloudHere } from './cloudNavigation';

function useOrganizations(): Array<{ id: string; name: string; open: boolean }> {
  const here = useCloudHere();
  const signedIn = usePaneCloudStore(state => state.cloud?.signedIn);
  const open = useNavigationStore(state => state.activeView === 'cloud' ? state.cloudOrganization : null);
  if (!here) return [];
  return (signedIn?.organizations ?? []).map(id => ({ id, name: organizationLabel(id), open: id === open }));
}

function Letter({ name }: { name: string }) {
  return <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border border-current text-[9px] font-semibold leading-none" aria-hidden="true">{name[0]}</span>;
}

/** One row for each organization the person belongs to, under Approvals, while Pane Cloud is on and signed in. */
export function CloudNavRows() {
  return useOrganizations().map(({ id, name, open }) => (
    <button key={id} type="button" data-testid="cloud-nav" data-sidebar-item data-sidebar-key={`cloud:${id}`} aria-pressed={open}
      title={open ? 'Back to where you were' : `Sessions saved to ${name}`} onClick={() => toggleCloud(id)}
      className={cn(SIDEBAR_NAV_ROW, open ? 'bg-surface-hover text-text-primary' : 'text-text-secondary')}>
      <Letter name={name} />
      <span className="min-w-0 truncate">{name}</span>
    </button>
  ));
}

/** The compact rail's. */
export function CloudRailButtons({ buttonClass, activeClass, idleClass }: { buttonClass: string; activeClass: string; idleClass: string }) {
  return useOrganizations().map(({ id, name, open }) => (
    <Tooltip key={id} content={name} side="right">
      <button type="button" data-testid="compact-cloud" data-compact-rail-item data-sidebar-destination aria-pressed={open} aria-label={name}
        onClick={() => toggleCloud(id)} className={`${buttonClass} ${open ? activeClass : idleClass}`}>
        <Letter name={name} />
      </button>
    </Tooltip>
  ));
}
