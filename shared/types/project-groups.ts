import { boundary } from '../validation/boundaryDecoder';
import type { BoundarySchema } from '../validation/boundaryDecoder';
import { MACHINE_COLOR_NAMES } from '../utils/machineColor';
import type { MachineColorName } from '../utils/machineMarks';

/** A group or project colour: a machine palette colour by name, which every theme gates for contrast. */
export type ProjectColor = MachineColorName;

export interface ProjectGroup {
  id: string;
  name: string;
  color: ProjectColor | null;
  collapsed: boolean;
  /** Members. The sidebar lists them in project display order, so this is a set kept as a list. */
  projectIds: number[];
}

export interface ProjectGroupLayout {
  /** In sidebar order. Groups sit above the projects that are in none. */
  groups: ProjectGroup[];
  /** Colours set on single projects, keyed by project id. */
  projectColors: Record<string, ProjectColor>;
}

/** Only the layout is persisted. A recovery notice identifies the preserved original. */
export interface ProjectGroupRead {
  layout: ProjectGroupLayout;
  recovery?: string;
}

export const EMPTY_PROJECT_GROUP_LAYOUT: ProjectGroupLayout = { groups: [], projectColors: {} };

const colorSchema = boundary.enumeration(...MACHINE_COLOR_NAMES);

const isProjectId = (id: number) => Number.isSafeInteger(id) && id > 0;

const groupSchema: BoundarySchema<ProjectGroup> = boundary.object({
  id: boundary.nonEmptyString,
  name: boundary.nonEmptyString,
  color: boundary.nullable(colorSchema),
  collapsed: boundary.boolean,
  projectIds: boundary.array(boundary.refine(boundary.number, isProjectId, 'expected a positive project id')),
});

/** Group ids are unique, and a project belongs to one group at most. */
function isConsistent(layout: ProjectGroupLayout): boolean {
  const groupIds = new Set(layout.groups.map(group => group.id));
  const members = layout.groups.flatMap(group => group.projectIds);
  return groupIds.size === layout.groups.length && new Set(members).size === members.length;
}

export const projectGroupLayoutSchema: BoundarySchema<ProjectGroupLayout> = boundary.refine(
  boundary.object({
    groups: boundary.array(groupSchema),
    projectColors: boundary.refine(
      boundary.record(colorSchema),
      colors => Object.keys(colors).every(key => isProjectId(Number(key)) && String(Number(key)) === key),
      'expected colours keyed by project id',
    ),
  }),
  isConsistent,
  'expected unique group ids and each project in one group at most',
);
