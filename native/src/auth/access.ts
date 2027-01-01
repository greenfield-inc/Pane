import { tokenAccess } from '@shared/types/accessLevel';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

/** Computers saved before the pairing switch keep sharing as before. */
export function isPersonalProfile(profile: RemotePaneConnectionProfile): boolean {
  return profile.isPersonal !== false;
}

/** Whether this phone is paired Read only with a computer. Its token says so, whatever the computer says. */
export function isReadOnlyProfile(profile: RemotePaneConnectionProfile): boolean {
  return tokenAccess(profile.token) === 'read';
}
