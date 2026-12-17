import type { ReactNode } from 'react';
import { ChevronDown, ChevronRight, FolderInput, FolderMinus, FolderPlus, GitBranch, MoreHorizontal, Plus, Settings, Trash2 } from 'lucide-react';
import type { ProjectGroup } from '../../../shared/types/project-groups';
import { showActionError } from '../stores/errorStore';
import { persistExpandedProjects, useNavigationStore } from '../stores/navigationStore';
import { useReadOnlyHost } from '../stores/readOnlyHostStore';
import { useSidebarProjectsStore } from '../stores/sidebar-projects-store';
import type { Project } from '../types/project';
import { API } from '../utils/api';
import { cn } from '../utils/cn';
import { projectColor, setProjectColor } from '../utils/project-groups';
import { GroupFolder, ProjectColorDot, ProjectColorSwatches } from './ProjectGroupRows';
import { Dropdown, type DropdownItem } from './ui/Dropdown';
import { Tooltip } from './ui/Tooltip';

export interface ProjectDrag {
  projectId: number;
  overProjectId?: number;
  overGroupId?: string;
}

interface ProjectRowProps {
  project: Project;
  group: ProjectGroup | null;
  groupPositions: ReadonlyMap<string, string>;
  drag: ProjectDrag | null;
  onDragChange: (drag: ProjectDrag | null) => void;
  onNewPane: (project: Project) => void;
  onSettings: (project: Project) => void;
  onCreateGroup: (projectIds: number[]) => void;
  onMoveToGroup: (projectId: number, group: ProjectGroup | null) => void;
  children: ReactNode;
}

async function deleteProject(projectId: number) {
  try {
    const response = await API.projects.delete(String(projectId));
    if (!response.success) {
      showActionError('Could not delete the project', response.error);
      return;
    }
    window.dispatchEvent(new Event('project-changed'));
  } catch (e) {
    console.error('Failed to delete project:', e);
    showActionError('Could not delete the project', e);
  }
}

export function ProjectRow({
  project, group, groupPositions, drag, onDragChange, onNewPane, onSettings, onCreateGroup, onMoveToGroup, children,
}: ProjectRowProps) {
  const readOnly = useReadOnlyHost();
  const isExpanded = useNavigationStore(state => state.expandedProjects.has(project.id));
  const groups = useSidebarProjectsStore(state => state.layout.groups);
  const color = useSidebarProjectsStore(state => projectColor(state.layout, project.id));
  const updateProjectGroups = useSidebarProjectsStore(state => state.update);

  function groupLabel(action: string, destination: ProjectGroup) {
    const label = action ? `${action} ${destination.name}` : destination.name;
    const position = groupPositions.get(destination.id);
    if (!position) return label;
    // Keep the position visible even if the name is too long for the menu.
    return (
      <span className="flex gap-1" title={label}>
        <span className="truncate">{label}</span>{' '}
        <span className="shrink-0">{position}</span>
      </span>
    );
  }

  const hasSubmenu = groups.length >= 3;
  const destinations = groups.filter(other => other.id !== group?.id).map(other => ({
    id: `move-to-group-${other.id}`,
    label: hasSubmenu ? (
      <span className="flex items-center gap-2" title={other.name}>
        <GroupFolder color={other.color} />
        <span className="truncate">{groupLabel('', other)}</span>
      </span>
    ) : groupLabel('Move to', other),
    icon: FolderInput,
    onClick: () => onMoveToGroup(project.id, other),
  }));

  const projectMenuItems: DropdownItem[] = [
    {
      id: 'main-workspace',
      label: 'Open session on main',
      icon: GitBranch,
      onClick: () => useNavigationStore.getState().navigateToProject(project.id),
    },
    // Its settings are configuration, which a read-only computer shows to nobody.
    ...(readOnly ? [] : [{
      id: 'project-settings',
      label: 'Project settings',
      icon: Settings,
      onClick: () => onSettings(project),
    }]),
    // Groups and colours are this computer's own arrangement of the sidebar.
    {
      id: 'new-group',
      label: 'Move to new group',
      icon: FolderPlus,
      separatorBefore: true,
      onClick: () => onCreateGroup([project.id]),
    },
    ...(hasSubmenu ? [{
      id: 'move-to-group',
      label: 'Move to group',
      icon: FolderInput,
      submenu: destinations,
    }] : destinations),
    ...(group ? [{
      id: 'remove-from-group',
      label: groupLabel('Remove from', group),
      icon: FolderMinus,
      onClick: () => onMoveToGroup(project.id, null),
    }] : []),
    ...(readOnly ? [] : [{
      id: 'delete',
      label: 'Delete project',
      icon: Trash2,
      variant: 'danger' as const,
      onClick: () => {
        if (confirm(`Delete project "${project.name}"? Panes will be archived.`)) {
          void deleteProject(project.id);
        }
      },
      separatorBefore: true,
    }]),
  ];

  return (
    <div>
      <div
        className={cn(
          "group/project relative mx-2 flex min-h-7 items-center gap-1.5 rounded-md pl-2 pr-1 py-0.5 transition-colors",
          drag?.overProjectId === project.id ? "bg-interactive/20" : "hover:bg-surface-hover",
          drag?.projectId === project.id && "opacity-50"
        )}
        draggable={!readOnly}
        onDragStart={event => {
          if (readOnly) return;
          onDragChange({ projectId: project.id });
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', String(project.id));
        }}
        onDragOver={event => {
          if (!drag || drag.projectId === project.id) return;
          event.preventDefault();
          if (drag.overProjectId !== project.id) onDragChange({ projectId: drag.projectId, overProjectId: project.id });
        }}
        onDrop={event => {
          if (!drag) return;
          event.preventDefault();
          onDragChange(null);
          void useSidebarProjectsStore.getState().moveProject(drag.projectId, project.id);
        }}
        onDragEnd={() => onDragChange(null)}
        onDragLeave={() => {
          if (drag?.overProjectId === project.id) onDragChange({ projectId: drag.projectId });
        }}
      >
        <Tooltip
          content={<span className="text-[10px] text-text-tertiary font-mono break-all">{project.path}</span>}
          side="right"
        >
          <button
            type="button"
            data-sidebar-item
            data-sidebar-key={`project-${project.id}`}
            onClick={() => persistExpandedProjects(useNavigationStore.getState().toggleProjectExpanded(project.id))}
            aria-expanded={isExpanded}
            aria-controls={children ? `project-sessions-${project.id}` : undefined}
            aria-label={`${isExpanded ? 'Collapse' : 'Expand'} project ${project.name}`}
            className="absolute inset-0 z-0 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-interactive"
          />
        </Tooltip>
        <span className="pointer-events-none relative z-10 flex h-4 w-3 flex-shrink-0 items-center text-text-tertiary">
          {isExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </span>
        {color && <ProjectColorDot color={color} />}
        <span className="pointer-events-none relative z-10 min-w-0 flex-1 truncate text-[13px] font-semibold text-text-primary">{project.name}</span>
        <div
          className="relative z-10 flex-shrink-0 opacity-0 group-hover/project:opacity-100 group-focus-within/project:opacity-100 has-[[aria-expanded=true]]:opacity-100 transition-opacity ml-auto"
        >
          <Dropdown
            trigger={
              <button
                type="button"
                aria-label={`Project actions for ${project.name}`}
                className="block p-1 rounded text-text-muted hover:text-text-tertiary hover:bg-surface-hover transition-colors"
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
              </button>
            }
            items={projectMenuItems}
            separateVariants={false}
            position="auto"
            width="md"
            footer={<ProjectColorSwatches label={project.name} value={color} onChange={next => updateProjectGroups(layout => setProjectColor(layout, project.id, next))} />}
          />
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onNewPane(project);
          }}
          className="needs-full-access relative z-10 inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-text-tertiary hover:text-text-primary hover:bg-surface-hover transition-colors"
          aria-label={`New pane in ${project.name}`}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {children}
    </div>
  );
}
