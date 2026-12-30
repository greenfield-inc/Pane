import { useSyncExternalStore } from 'react';
import type { Project } from '../types/project';
import { API } from '../utils/api';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';

// The window has one project list. Home distinguishes the first read from an empty list.
export const EMPTY_PROJECTS: Project[] = [];
interface ProjectList {
  projects: Project[] | null;
  error?: string;
}
let list: ProjectList = { projects: null };
let revision = 0;
const listeners = new Set<() => void>();

export function currentProjects() {
  return list.projects;
}

function publish(projects: Project[] | null, error?: string) {
  revision += 1;
  list = { projects, error };
  listeners.forEach(listener => listener());
}

export function clearProjects() {
  publish(null);
}

export function updateProjects(update: (rows: Project[]) => Project[]) {
  publish(update(list.projects ?? []));
}

export async function refreshProjects() {
  if (list.error) publish(list.projects);
  const request = ++revision;
  // A restore emits both project events in one turn. Read once, after the last one.
  await Promise.resolve();
  if (request !== revision) return;
  try {
    const result = await API.projects.getAll();
    if (request !== revision) return;
    if (!result.success || !result.data) throw new Error(result.error);
    publish(result.data);
  } catch (error) {
    if (request === revision) publish(list.projects, ipcErrorMessage(error, 'Pane could not load the projects.'));
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener('project-changed', refreshProjects);
    window.addEventListener('project-sessions-refresh', refreshProjects);
    void refreshProjects();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    window.removeEventListener('project-changed', refreshProjects);
    window.removeEventListener('project-sessions-refresh', refreshProjects);
    clearProjects();
  };
}

export function useProjects() {
  return useSyncExternalStore(subscribe, currentProjects, currentProjects);
}

const snapshot = () => list;
export function useProjectList() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
