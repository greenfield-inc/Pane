import { useProjects } from './useProjects';
import { useSessionStore } from '../stores/sessionStore';
import type { ProjectEnvironment } from '../../../shared/types/panels';

/**
 * Environment of the active session's project (`macos` | `windows` | `linux`
 * | `wsl`), or undefined when no session is active or the project is unknown.
 * Mirrors how SessionView resolves the environment for Add Tool presets.
 */
export function useActiveProjectEnvironment(): ProjectEnvironment | undefined {
  const projectId = useSessionStore((state) => {
    if (!state.activeSessionId) return undefined;
    return state.sessions.find((session) => session.id === state.activeSessionId)?.projectId;
  });
  return useProjects()?.find(project => project.id === projectId)?.environment;
}
