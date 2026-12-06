import { sourceRepository } from '../../../../shared/types/pluginManagement';
import { pluginManagementOf, type ProfilePlugin } from '../../../../shared/types/profileEditor';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';

/** Who may edit a plugin and where Fork to edit and Go back show (T-164 P-14), apart from the sheets. */

/** A quiet text control (simplified design): no fill or border, the secondary text colour. */
export const QUIET_TEXT_CONTROL = 'rounded px-1.5 py-0.5 text-[12.5px] text-text-secondary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive disabled:opacity-50';

/** How many Sessions on this computer use one of the plugin's profiles. */
export function useSessionsOnPlugin(plugin: ProfilePlugin): number {
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const refs = new Set(plugin.profiles.map(profile => profile.ref));
  return sessions.filter(session => !session.archived && session.agentProfile && refs.has(session.agentProfile.ref.split(':')[0])).length;
}

/** Whether a plugin is someone else's (read-only, Fork to edit), as the Profiles screen groups it. */
export function managedByPlugin(plugin: ProfilePlugin): boolean {
  return pluginManagementOf(plugin).managedBy === 'plugin';
}

/** Whether a plugin you manage has a source to go back to: a fork, or Pane's own plugin you changed. */
export function canGoBack(plugin: ProfilePlugin): boolean {
  const management = pluginManagementOf(plugin);
  return management.managedBy === 'me' && (plugin.bundled || sourceRepository(management.source) !== undefined);
}
