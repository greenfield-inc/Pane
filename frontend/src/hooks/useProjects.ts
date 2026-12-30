import { useSyncExternalStore } from 'react';
import type { Project } from '../types/project';
import { API } from '../utils/api';

// The window has one project list. Home distinguishes the first read from an empty list.
export const EMPTY_PROJECTS: Project[] = [];
let projects: Project[] | null = null;
let revision = 0;
const listeners = new Set<() => void>();

export function currentProjects() {
  return projects;
}

function publish(next: Project[] | null) {
  revision += 1;
  projects = next;
  listeners.forEach(listener => listener());
}

export function clearProjects() {
  publish(null);
}

export function updateProjects(update: (rows: Project[]) => Project[]) {
  publish(update(projects ?? []));
}

export async function refreshProjects() {
  const request = ++revision;
  // A restore emits both project events in one turn. Read once, after the last one.
  await Promise.resolve();
  if (request !== revision) return;
  try {
    const result = await API.projects.getAll();
    if (request === revision && result.success && result.data) publish(result.data);
  } catch (error) {
    if (request === revision) console.error('Failed to load projects', error);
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
