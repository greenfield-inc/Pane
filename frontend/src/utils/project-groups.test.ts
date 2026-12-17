import { describe, expect, it } from 'vitest';
import { EMPTY_PROJECT_GROUP_LAYOUT, projectGroupLayoutSchema, type ProjectGroupLayout } from '../../../shared/types/project-groups';
import type { Project } from '../types/project';
import { decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import {
  arrangeProjects,
  createGroup,
  deleteGroup,
  groupOfProject,
  moveGroup,
  moveProjectToGroup,
  projectColor,
  renameGroup,
  setGroupCollapsed,
  setGroupColor,
  setProjectColor,
  sidebarProjectOrder,
} from './project-groups';

const projects: Project[] = [1, 2, 3, 4].map(id => ({ id, name: `P${id}`, path: `/p${id}`, active: false, created_at: '', updated_at: '' }));
const ids = <Id,>(list: ReadonlyArray<{ id: Id }>) => list.map(item => item.id);

/** Groups "A" holding 3 and 1, and "B" holding 2; project 4 is in none. */
function twoGroups(): ProjectGroupLayout {
  let layout = createGroup(EMPTY_PROJECT_GROUP_LAYOUT, { id: 'a', name: 'A', projectIds: [3, 1] });
  layout = createGroup(layout, { id: 'b', name: 'B', projectIds: [2] });
  return layout;
}

describe('arrangeProjects', () => {
  it('lists every project in display order as one block when there are no groups', () => {
    const sections = arrangeProjects(projects, EMPTY_PROJECT_GROUP_LAYOUT);
    expect(sections).toEqual([{ group: null, projects }]);
  });

  it('puts groups first in their order, members in display order, then the projects in none', () => {
    const sections = arrangeProjects(projects, twoGroups());
    expect(sections.map(section => [section.group?.id ?? null, ids(section.projects)])).toEqual([
      ['a', [1, 3]],
      ['b', [2]],
      [null, [4]],
    ]);
  });

  it('keeps an empty group, and skips ids of projects that no longer exist', () => {
    let layout = createGroup(EMPTY_PROJECT_GROUP_LAYOUT, { id: 'gone', name: 'Gone', projectIds: [99] });
    layout = createGroup(layout, { id: 'empty', name: 'Empty' });
    const sections = arrangeProjects(projects, layout);
    expect(sections.map(section => [section.group?.id ?? null, ids(section.projects)])).toEqual([
      ['gone', []],
      ['empty', []],
      [null, [1, 2, 3, 4]],
    ]);
  });

  it('leaves out the ungrouped block once every project is in a group', () => {
    const layout = createGroup(EMPTY_PROJECT_GROUP_LAYOUT, { id: 'all', name: 'All', projectIds: [1, 2, 3, 4] });
    expect(arrangeProjects(projects, layout).map(section => section.group?.id ?? null)).toEqual(['all']);
  });
});

describe('sidebarProjectOrder', () => {
  it('skips the projects of a collapsed group only when asked', () => {
    const layout = setGroupCollapsed(twoGroups(), 'a', true);
    const order = sidebarProjectOrder(arrangeProjects(projects, layout));
    expect(ids(order.orderedProjects)).toEqual([1, 3, 2, 4]);
    expect(ids(order.shownProjects)).toEqual([2, 4]);
  });
});

describe('group membership', () => {
  it('puts a project in one group at most', () => {
    let layout = twoGroups();
    layout = moveProjectToGroup(layout, 1, 'b');
    expect(groupOfProject(layout, 1)?.id).toBe('b');
    expect(layout.groups.find(group => group.id === 'a')?.projectIds).toEqual([3]);

    layout = moveProjectToGroup(layout, 1, null);
    expect(groupOfProject(layout, 1)).toBeNull();
    expect(layout.groups.flatMap(group => group.projectIds)).not.toContain(1);
  });

  it('takes the projects of a new group out of the group they were in', () => {
    const layout = createGroup(twoGroups(), { id: 'c', name: 'C', projectIds: [2] });
    expect(groupOfProject(layout, 2)?.id).toBe('c');
    expect(layout.groups.find(group => group.id === 'b')?.projectIds).toEqual([]);
  });

  it('keeps the projects of a deleted group, in no group', () => {
    const layout = deleteGroup(twoGroups(), 'a');
    expect(layout.groups.map(group => group.id)).toEqual(['b']);
    expect(ids(arrangeProjects(projects, layout).at(-1)?.projects ?? [])).toEqual([1, 3, 4]);
  });
});

describe('group order, names and colours', () => {
  it('moves a group up and down, and not past either end', () => {
    const layout = twoGroups();
    expect(moveGroup(layout, 'b', -1).groups.map(group => group.id)).toEqual(['b', 'a']);
    expect(moveGroup(layout, 'a', 1).groups.map(group => group.id)).toEqual(['b', 'a']);
    expect(moveGroup(layout, 'a', -1)).toBe(layout);
    expect(moveGroup(layout, 'b', 1)).toBe(layout);
  });

  it('renames a group and sets or clears group and project colours', () => {
    let layout = renameGroup(twoGroups(), 'a', 'Work');
    layout = setGroupColor(layout, 'a', 'Cyan');
    layout = setProjectColor(layout, 4, 'Rose');
    expect(layout.groups[0]).toMatchObject({ name: 'Work', color: 'Cyan' });
    expect(projectColor(layout, 4)).toBe('Rose');

    layout = setProjectColor(setGroupColor(layout, 'a', null), 4, null);
    expect(layout.groups[0].color).toBeNull();
    expect(projectColor(layout, 4)).toBeNull();
    expect(layout.projectColors).toEqual({});
  });
});

describe('projectGroupLayoutSchema', () => {
  it('reads back a layout the operations made', () => {
    const layout = setProjectColor(setGroupColor(twoGroups(), 'b', 'Violet'), 1, 'Orange');
    expect(decodeOptionalBoundary(layout, projectGroupLayoutSchema)).toEqual(layout);
  });

  it('refuses a project in two groups, a repeated group id, or a colour outside the palette', () => {
    const group = { id: 'a', name: 'A', color: null, collapsed: false, projectIds: [1] };
    expect(decodeOptionalBoundary({ groups: [{ ...group, projectIds: [NaN] }], projectColors: {} }, projectGroupLayoutSchema)).toBeUndefined();
    expect(decodeOptionalBoundary({ groups: [], projectColors: { bad: 'Rose' } }, projectGroupLayoutSchema)).toBeUndefined();
    expect(decodeOptionalBoundary({ groups: [group, { ...group, id: 'b' }], projectColors: {} }, projectGroupLayoutSchema)).toBeUndefined();
    expect(decodeOptionalBoundary({ groups: [group, { ...group, projectIds: [2] }], projectColors: {} }, projectGroupLayoutSchema)).toBeUndefined();
    expect(decodeOptionalBoundary({ groups: [{ ...group, color: 'Red' }], projectColors: {} }, projectGroupLayoutSchema)).toBeUndefined();
    expect(decodeOptionalBoundary({ groups: [], projectColors: { 1: 'Red' } }, projectGroupLayoutSchema)).toBeUndefined();
    expect(decodeOptionalBoundary({ groups: [{ ...group, name: ' ' }], projectColors: {} }, projectGroupLayoutSchema)).toBeUndefined();
  });
});
