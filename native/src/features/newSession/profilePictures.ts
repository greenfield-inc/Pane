import type { ProfilePhotos } from '@shared/types/profileEditor';

const SVG_DATA_URL = 'data:image/svg+xml;base64,';

/** What `profiles:photos` gives a phone: pictures by `plugin/profile`, without where each came from. */
export type ProfilePictures = Pick<ProfilePhotos, 'profiles'>;

/**
 * A profile's picture as SVG text, or undefined, which draws its initials: the pictures haven't come
 * yet, the computer is too old to send them, it has none for this profile, or this one can't be read.
 */
export function profilePicture(pictures: ProfilePictures | undefined, profileRef: string | undefined): string | undefined {
  const url = profileRef ? pictures?.profiles[profileRef.split(':')[0]] : undefined;
  if (!url?.startsWith(SVG_DATA_URL)) return undefined;
  try {
    // Base64 of UTF-8.
    return decodeURIComponent(atob(url.slice(SVG_DATA_URL.length)).replace(/[\s\S]/g, byte => `%${byte.charCodeAt(0).toString(16).padStart(2, '0')}`));
  } catch {
    return undefined;
  }
}
