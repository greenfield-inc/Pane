import { isRemotePaneCommand } from '../daemon/commandRegistry';
import { PaneError } from '../../../shared/paneError';

/**
 * A Session's profile changes only from the computer it runs on (T-63 review F-1): the desktop menu
 * and, since T-171, `runpane sessions switch-profile` and `reload-profile` there. A remote caller is refused.
 */
export function refuseRemoteProfileChange(outcome: string): void {
  if (!isRemotePaneCommand()) return;
  throw new PaneError('SESSION_PROFILE_LOCAL_ONLY', `A Session's profile changes only from Pane on the computer it runs on. ${outcome}`, 'Right-click the Session in Pane on that computer, or run runpane sessions switch-profile there.');
}
