import { useEffect } from 'react';
import { Archive } from 'lucide-react';
import { Dropdown } from './ui/Dropdown';
import { Tooltip } from './ui/Tooltip';
import { LiveRegion } from './ui/LiveRegion';
import { cn } from '../utils/cn';
import { ArchiveJobList, archiveSummary, useArchiveJobs } from './ArchiveProgress';
import { ArchivedSessionsList, useArchivedSessions } from './ArchivedList';

/**
 * The archive icon in the sidebar's bottom row. Hovering it says what is archived and archiving;
 * clicking it opens the archive jobs and the archived Sessions and Panes. It never opens by
 * itself: a running archive shows a count on the icon, and a failure a red dot.
 */
export function ArchiveButton({ className }: { className?: string }) {
  const jobs = useArchiveJobs();
  const archived = useArchivedSessions();
  const summary = archiveSummary(archived.archivedCount, jobs);
  const failedTask = jobs.tasks.find(task => task.status === 'failed');
  const announcement = jobs.activeCount > 0
    ? `Archiving ${jobs.activeCount} ${jobs.activeCount === 1 ? 'pane' : 'panes'}`
    : jobs.tasks.length > 0 && jobs.tasks.every(task => task.status === 'completed')
      ? `Archive complete for ${jobs.tasks.length} ${jobs.tasks.length === 1 ? 'pane' : 'panes'}`
      : '';
  const badge = jobs.failedCount > 0 ? 'failed' : jobs.activeCount > 0 ? 'active' : null;
  const refresh = () => archived.load({ ifStale: true });
  // An archive starting or finishing changes what is archived: keep a count already shown current.
  const { hasLoadedArchived, load } = archived;
  useEffect(() => {
    if (hasLoadedArchived) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a change in running jobs reloads
  }, [jobs.activeCount]);

  return (
    <>
      <LiveRegion>{announcement}</LiveRegion>
      {/* Mounted only while there are jobs, as the old Archive Tasks row was: an empty alert region is noise. */}
      {jobs.tasks.length > 0 && <LiveRegion mode="assertive">{failedTask ? `Archive failed for ${failedTask.sessionName}: ${failedTask.error ?? 'Unknown error'}` : ''}</LiveRegion>}
      <Dropdown
        trigger={
          <Tooltip content={summary} side="top">
            <button
              type="button"
              aria-label={`Archive: ${summary}`}
              data-testid="sidebar-archive-button"
              data-archive-state={badge ?? 'idle'}
              onPointerEnter={refresh}
              onFocus={refresh}
              className={cn(
                'pane-press relative inline-flex flex-shrink-0 items-center justify-center rounded-md hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle aria-expanded:bg-surface-hover',
                badge === 'active' ? 'text-status-info' : 'text-text-tertiary',
                className,
              )}
            >
              <Archive className="h-4 w-4" aria-hidden="true" />
              {/* One fixed box for every state, so the icon never moves as the state changes. */}
              <span aria-hidden="true" className="pointer-events-none absolute right-0 top-0 flex h-3.5 w-3.5 items-center justify-center">
                {badge === 'active' && (
                  <span data-testid="archive-badge-count" className="flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-status-info px-0.5 text-[9px] font-semibold leading-none text-text-on-status-info tabular-nums">
                    {jobs.activeCount > 9 ? '9+' : jobs.activeCount}
                  </span>
                )}
                {badge === 'failed' && <span data-testid="archive-badge-failed" className="h-2 w-2 rounded-full bg-status-error" />}
              </span>
            </button>
          </Tooltip>
        }
        items={[]}
        formLabel="Archive"
        position="top-left"
        width="auto"
        menuClassName="w-72 max-w-[calc(100vw-16px)]"
        onOpenChange={open => { if (open) archived.load(); }}
        footer={({ close }) => (
          // Opening focuses the popover itself, never its first button: that can be Delete all.
          // tabIndex -1 keeps it out of Tab and the arrow keys, which move between its controls.
          <div role="group" aria-label="Archive jobs and archived Sessions" className="flex flex-col focus:outline-none" tabIndex={-1} data-autofocus>
            <ArchiveJobList jobs={jobs} />
            {jobs.tasks.length > 0 && <div className="pane-glass-divider border-t border-border-secondary my-1" />}
            <ArchivedSessionsList archived={archived} onOpen={close} />
          </div>
        )}
      />
    </>
  );
}
