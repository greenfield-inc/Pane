import { isSeparateProfile } from '@shared/remoteClient';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

/**
 * What a computer's `ready` event means for its saved profile. `computer` is the routes report the
 * event carries, or undefined from a computer that sends none. Returns the new value when the saved
 * flag should change, and undefined when it should stay: no report says nothing, so it never clears.
 */
export function separateChange(profile: RemotePaneConnectionProfile, computer: { separate: boolean } | undefined): boolean | undefined {
  if (!computer) return undefined;
  return computer.separate === isSeparateProfile(profile) ? undefined : computer.separate;
}

/** The profile with the flag set; a cleared flag is left out of it, as a profile never paired with one has none. */
export function withSeparate(profile: RemotePaneConnectionProfile, separate: boolean): RemotePaneConnectionProfile {
  if (separate) return { ...profile, separate: true };
  const { separate: _cleared, ...rest } = profile;
  return rest;
}
