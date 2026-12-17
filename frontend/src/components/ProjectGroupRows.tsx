import { useEffect, useRef, useState, type DragEvent } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Folder, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { MACHINE_COLOR_NAMES } from '../../../shared/utils/machineColor';
import type { ProjectColor, ProjectGroup } from '../../../shared/types/project-groups';
import { useSidebarProjectsStore } from '../stores/sidebar-projects-store';
import { moveGroup, renameGroup, setGroupCollapsed, setGroupColor } from '../utils/project-groups';
import { usePanelStore } from '../stores/panelStore';
import { rollupAgentDisplayStatus, rollupSessionAgentState, toAgentDisplayStatus } from '../../../shared/utils/agentStatus';
import type { Session } from '../types/session';
import { AgentActivityDot, AgentStatusDot } from './ui/AgentStatusDot';
import { machineColorVar } from './machines/MachineMark';
import { Dropdown, type DropdownItem } from './ui/Dropdown';
import { cn } from '../utils/cn';

/** The theme colour for a project or group colour: the machine palette token of that name. */
function projectColorVar(color: ProjectColor): string {
  return machineColorVar(MACHINE_COLOR_NAMES.indexOf(color));
}

export function GroupFolder({ color }: { color: ProjectColor | null }) {
  return (
    <Folder
      aria-hidden="true"
      className={cn('pointer-events-none relative z-10 h-3.5 w-3.5 flex-shrink-0', !color && 'text-text-tertiary')}
      style={color ? { color: projectColorVar(color), fill: projectColorVar(color) } : undefined}
    />
  );
}

export function ProjectInitial({ color, initial }: { color: ProjectColor | null; initial: string }) {
  return (
    <span
      className="flex h-6 w-6 items-center justify-center rounded-md border border-border-primary"
      style={color ? { borderColor: projectColorVar(color), borderWidth: 2 } : undefined}
    >
      {initial}
    </span>
  );
}

/**
 * A menu footer that sets a colour: none, or one of the palette. Each swatch is a button, so the
 * menu's arrow keys reach it.
 */
export function ProjectColorSwatches({ label, value, onChange }: {
  /** What the colour is for, as "Colour for <label>". */
  label: string;
  value: ProjectColor | null;
  onChange: (color: ProjectColor | null) => void;
}) {
  const swatch = 'flex h-5 w-5 shrink-0 items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-interactive';
  // The chosen colour keeps a ring of its own colour outside a ring of the menu's surface.
  const chosenRing = (color: string) => `0 0 0 2px var(--color-surface-primary), 0 0 0 3.5px ${color}`;
  return (
    <div role="radiogroup" aria-label={`Colour for ${label}`} className="flex items-center justify-between gap-1 px-2 py-1.5" data-testid="project-color-swatches">
      <button
        type="button"
        role="radio"
        aria-checked={value === null}
        aria-label="No colour"
        title="No colour"
        data-autofocus={value === null || undefined}
        onClick={() => onChange(null)}
        className={cn(swatch, 'border border-border-hover bg-surface-primary')}
        style={value === null ? { boxShadow: chosenRing('var(--color-text-tertiary)') } : undefined}
      >
        <span aria-hidden="true" className="h-px w-3 rotate-[-45deg] bg-text-tertiary" />
      </button>
      {MACHINE_COLOR_NAMES.map(color => (
        <button
          key={color}
          type="button"
          role="radio"
          aria-checked={value === color}
          aria-label={color}
          title={color}
          data-autofocus={value === color || undefined}
          onClick={() => onChange(color)}
          className={swatch}
          style={{ backgroundColor: projectColorVar(color), boxShadow: value === color ? chosenRing(projectColorVar(color)) : undefined }}
        />
      ))}
    </div>
  );
}

/** A dot of a project's colour, before its name. */
export function ProjectColorDot({ color }: { color: ProjectColor }) {
  return (
    <span
      data-testid="project-color-dot"
      role="img"
      aria-label={`${color} project`}
      className="pointer-events-none relative z-10 h-2 w-2 flex-shrink-0 rounded-full"
      style={{ backgroundColor: projectColorVar(color) }}
    />
  );
}

export function ProjectAgentStatus({ sessions, placement }: {
  sessions: readonly Session[];
  placement: 'group' | 'rail-group' | 'rail-project';
}) {
  // Only this badge needs the aggregate. Subscribing the sidebar to the maps
  // rerenders every row on background status changes, even when expanded.
  const status = usePanelStore(state => rollupAgentDisplayStatus(
    sessions.map(session => toAgentDisplayStatus(
      rollupSessionAgentState(state.agentStatus, state.agentStatusSession, session.id),
      Boolean(state.unviewedCompletedActivity[session.id]),
    )),
  ));
  if (placement === 'rail-project' && status === 'unknown') {
    return <AgentActivityDot active={false} size="sm" className="absolute bottom-0 right-0" />;
  }
  return (
    <AgentStatusDot
      status={status}
      size="sm"
      className={cn(
        placement === 'group' && 'pointer-events-none relative z-10 -ml-0.5 mr-0.5 shrink-0',
        placement === 'rail-group' && 'absolute -top-0.5 right-0',
        placement === 'rail-project' && 'absolute bottom-0 right-0',
      )}
    />
  );
}

// Keep the rows still under the pointer. The hit area straddles the gap and
// leaves the middle of each neighbouring row available for its own drop.
export function ProjectGroupGap({ onDrop }: { onDrop: (event: DragEvent) => void }) {
  const [active, setActive] = useState(false);
  return (
    <div className="relative h-0 shrink-0">
      <div
        data-testid="project-group-gap"
        className="absolute inset-x-0 -top-2 z-40 flex h-4 items-center justify-center px-3"
        onDragOver={event => {
          event.preventDefault();
          setActive(true);
        }}
        onDragLeave={() => setActive(false)}
        onDrop={onDrop}
      >
        <span className={cn('pointer-events-none w-full rounded-full', active ? 'h-0.5 bg-interactive' : 'h-px bg-border-hover')} />
        {active && (
          <span className="pointer-events-none absolute rounded-md border border-interactive bg-surface-primary px-2 py-0.5 text-[11px] font-medium text-text-primary">
            Remove from group
          </span>
        )}
      </div>
    </div>
  );
}

export function ProjectGroupGuide({ color, compact }: { color: ProjectColor | null; compact?: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-testid="project-group-bar"
      className={cn(
        'pointer-events-none absolute bottom-0.5 w-0.5 rounded-full bg-text-muted',
        compact ? 'left-[7px] top-6 z-10' : 'left-[21px] top-0',
      )}
      style={color ? { backgroundColor: projectColorVar(color) } : undefined}
    />
  );
}

function GroupNameField({ group, onFinish }: { group: ProjectGroup; onFinish: (refocus: boolean) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const finishRename = (save: boolean, refocus: boolean) => {
    // Removing the field after Enter or Escape can also fire blur.
    if (finished.current) return;
    finished.current = true;
    const name = inputRef.current?.value.trim();
    if (save && name && name !== group.name) {
      useSidebarProjectsStore.getState().update(layout => renameGroup(layout, group.id, name));
    }
    onFinish(refocus);
  };

  return (
    <input
      ref={inputRef}
      defaultValue={group.name}
      aria-label="Group name"
      maxLength={80}
      onBlur={() => finishRename(true, false)}
      onKeyDown={event => {
        // Enter or Escape during IME composition picks or drops a candidate, not the name. The
        // key that ends a composition can come with isComposing false and keyCode 229.
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter') { event.preventDefault(); finishRename(true, true); }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finishRename(false, true); }
      }}
      className="relative z-10 mr-1 h-6 min-w-0 flex-1 rounded border border-border-primary bg-surface-primary px-1.5 text-[13px] font-semibold text-text-primary focus:border-interactive focus:outline-none focus:ring-2 focus:ring-focus-ring-subtle"
    />
  );
}

interface ProjectGroupHeaderProps {
  group: ProjectGroup;
  projectCount: number;
  foldedPanes: readonly Session[];
  selected: boolean;
  /** The first and last group can't move further. */
  canMoveUp: boolean;
  canMoveDown: boolean;
  renaming: boolean;
  onRenamingChange: (editing: boolean) => void;
  onDelete: () => void;
  /** A project dragged onto the header joins the group. */
  dropTarget: boolean;
  onDragOver: (event: DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (event: DragEvent) => void;
}

/** A group's row in the sidebar's project list: a click folds or unfolds its projects. */
export function ProjectGroupHeader({
  group, projectCount, foldedPanes, selected, canMoveUp, canMoveDown, renaming, onRenamingChange,
  onDelete, dropTarget, onDragOver, onDragLeave, onDrop,
}: ProjectGroupHeaderProps) {
  const update = useSidebarProjectsStore(state => state.update);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const expanded = !group.collapsed;
  const refocusRow = useRef(false);
  useEffect(() => {
    if (!renaming && refocusRow.current) {
      refocusRow.current = false;
      toggleRef.current?.focus();
    }
  }, [renaming]);

  const menuItems: DropdownItem[] = [
    { id: 'rename', label: 'Rename group', icon: Pencil, onClick: () => onRenamingChange(true) },
    { id: 'move-up', label: 'Move group up', icon: ArrowUp, disabled: !canMoveUp, onClick: () => update(layout => moveGroup(layout, group.id, -1)) },
    { id: 'move-down', label: 'Move group down', icon: ArrowDown, disabled: !canMoveDown, onClick: () => update(layout => moveGroup(layout, group.id, 1)) },
    {
      id: 'delete',
      label: 'Delete group',
      description: 'Keeps the projects and their Panes.',
      descriptionInTooltip: true,
      icon: Trash2,
      variant: 'danger',
      separatorBefore: true,
      onClick: onDelete,
    },
  ];

  return (
    <div
      data-testid="project-group-header"
      data-group-id={group.id}
      data-sidebar-selected={selected || undefined}
      className={cn(
        'group/project-group relative mx-2 mt-0.5 flex min-h-7 items-center gap-1.5 rounded-md pl-2 pr-1 py-0.5 transition-colors',
        group.collapsed && 'mb-1',
        dropTarget ? 'bg-interactive/20' : selected ? 'bg-surface-selected' : 'hover:bg-surface-hover has-[[aria-haspopup=menu][aria-expanded=true]]:bg-surface-hover',
      )}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {!renaming && (
        <button
          ref={toggleRef}
          type="button"
          data-sidebar-item
          data-sidebar-key={`project-group-${group.id}`}
          onClick={() => update(layout => setGroupCollapsed(layout, group.id, expanded))}
          aria-expanded={expanded}
          aria-controls={expanded ? `project-group-${group.id}` : undefined}
          aria-current={selected ? 'page' : undefined}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} group ${group.name}, ${projectCount} ${projectCount === 1 ? 'project' : 'projects'}`}
          className="pane-project-group-toggle absolute inset-0 z-0 rounded-md"
        />
      )}
      <span className="pointer-events-none relative z-10 flex h-4 w-3 flex-shrink-0 items-center text-text-tertiary">
        {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
      </span>
      <GroupFolder color={group.color} />
      {renaming ? (
        <GroupNameField group={group} onFinish={refocus => {
          refocusRow.current = refocus;
          onRenamingChange(false);
        }} />
      ) : (
        <>
          <span className="pointer-events-none relative z-10 min-w-0 flex-1 truncate text-[13px] font-semibold text-text-primary">{group.name}</span>
          <span aria-hidden="true" className={cn(
            'pointer-events-none relative z-10 shrink-0 pr-0.5 text-[11px] tabular-nums',
            dropTarget ? 'text-text-primary' : 'text-text-secondary',
          )}>
            {projectCount}
          </span>
          {group.collapsed && <ProjectAgentStatus sessions={foldedPanes} placement="group" />}
          <div className="relative z-10 flex-shrink-0 opacity-0 has-[[aria-expanded=true]]:opacity-100 transition-opacity group-hover/project-group:opacity-100 group-focus-within/project-group:opacity-100">
            <Dropdown
              trigger={
                <button
                  type="button"
                  aria-label={`Group actions for ${group.name}`}
                  className="block rounded p-1 text-text-muted transition-colors hover:bg-surface-hover hover:text-text-tertiary aria-expanded:bg-surface-hover aria-expanded:text-text-secondary"
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
              }
              items={menuItems}
              separateVariants={false}
              position="auto"
              width="md"
              footer={<ProjectColorSwatches label={group.name} value={group.color} onChange={color => update(layout => setGroupColor(layout, group.id, color))} />}
            />
          </div>
        </>
      )}
    </div>
  );
}
