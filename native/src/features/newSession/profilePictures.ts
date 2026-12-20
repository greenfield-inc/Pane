import type { AgentFarmProfileList } from '@shared/types/agentFarmProfiles';
import type { ProfilePhotos } from '@shared/types/profileEditor';

import { channelUnavailable } from '../allMachines/machineSnapshotRead';

const SVG_DATA_URL = 'data:image/svg+xml;base64,';

/** What `profiles:photos` gives a phone: pictures by `plugin/profile`, without where each came from. */
export type ProfilePictures = Pick<ProfilePhotos, 'profiles'>;

/** What a computer with Profiles off answers, for its profiles and for their pictures. */
const OFF = 'Profiles is off on this computer';

/** Whether a computer's list of profiles is empty because Profiles is off there. */
export const profilesOff = (list: AgentFarmProfileList | undefined): boolean => !!list?.error?.includes(OFF);

/**
 * Whether asking a computer for its pictures again could help. One too old to have the channel, or with
 * Profiles off, answers the same each time, so New asks it once and then not until it is opened again.
 */
export const picturesMayCome = (error: Error | null): boolean => !channelUnavailable(error) && !error?.message.includes(OFF);

/** How long until New asks for the pictures again, or false: less often after a few failures. A read that failed isn't "no pictures"; an empty answer is. */
export const picturesRetryMs = (error: Error | null, failures = 1): number | false => (error && picturesMayCome(error) ? (failures < 5 ? 15_000 : 5 * 60_000) : false);

/** How a screen reads `profiles:photos`: pictures only add to what shows, so a failure leaves initials. */
export const PICTURES_READ = {
  retry: false, staleTime: 5 * 60_000,
  refetchInterval: ({ state }: { state: { error: Error | null; errorUpdateCount: number } }) => picturesRetryMs(state.error, state.errorUpdateCount),
};

/**
 * A profile's picture as SVG text, or undefined, which draws its initials: the pictures haven't come
 * yet, the computer is too old to send them, it has none for this profile, or this one can't be read
 * or would take too long to draw.
 */
export function profilePicture(pictures: ProfilePictures | undefined, profileRef: string | undefined): string | undefined {
  return svgPicture(profileRef ? pictures?.profiles[profileRef.split(':')[0]] : undefined);
}

/** The SVG text in a data URL, or undefined for another kind of picture, or one that can't be read or would take too long to draw. */
export function svgPicture(url: string | undefined): string | undefined {
  if (!url?.startsWith(SVG_DATA_URL)) return undefined;
  try {
    // Base64 of UTF-8.
    const svg = decodeURIComponent(atob(url.slice(SVG_DATA_URL.length)).replace(/[\s\S]/g, byte => `%${byte.charCodeAt(0).toString(16).padStart(2, '0')}`));
    return drawsQuickly(svg) ? svg : undefined;
  } catch {
    return undefined;
  }
}

/** An attribute that points at another part, under any of the names it has. */
const isLink = (key: string) => /href$/i.test(key);

/** Far more than a face needs, and quick to draw. */
const MAX_REPEATED_ELEMENTS = 10_000;

/**
 * Whether a picture is safe to draw. `<use>` draws another part of the picture again, so a part that
 * is used and itself uses others multiplies: about 1 KB of them froze a desktop browser for over 15
 * seconds. Any such nesting is refused, and so is one level of it that repeats too much. Agent Farm's
 * check, which every picture has passed, allows nothing else that draws a part again (no patterns,
 * masks or clip paths). Anything but plain tags, text and plain comments between them (CDATA, a
 * DOCTYPE, a `<` inside an attribute) is refused: what draws it could read parts there that this misses.
 */
export function drawsQuickly(svg: string): boolean {
  /** Elements inside each id, itself included, and the ids that have a `<use>` inside. */
  const sizes = new Map<string, number>();
  const using = new Set<string>();
  const targets: string[] = [];
  const open: (string | undefined)[] = [];
  const body = svg.replace(/^\s*<\?xml[^?<]*\?>/, '');
  // Left to right, with nothing skipped: a comment (Illustrator and Sketch write one; none with `--` inside, or that ends as it opens), a tag, or text.
  const parts = [...body.matchAll(/<!--(?!-?>)[^-]*(?:-[^-]+)*-->|<(\/?)([\w:.-]+)((?:"[^"<]*"|'[^'<]*'|[^<>"'])*?)(\/?)>|[^<]+/gy)];
  if (parts.reduce((read, [part]) => read + part.length, 0) !== body.length) return false;
  const tags = parts.filter(([, , name]) => name !== undefined);
  for (const [, closing, name, attributes = '', selfClosing] of tags) {
    if (closing) {
      open.pop();
      continue;
    }
    const values = [...attributes.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)].map(([, key = '', double, single]) => ({ key, value: double ?? single ?? '' }));
    // A name spelled with character references can't be followed here.
    if (values.some(({ key, value }) => (key === 'id' || isLink(key)) && value.includes('&'))) return false;
    open.push(values.find(({ key }) => key === 'id')?.value);
    const inside = open.filter(id => id !== undefined);
    for (const id of inside) sizes.set(id, (sizes.get(id) ?? 0) + 1);
    if (name === 'use') {
      for (const id of inside) using.add(id);
      for (const { key, value } of values) {
        if (isLink(key)) targets.push(value.trim().replace(/^#/, ''));
      }
    }
    if (selfClosing) open.pop();
  }
  return !targets.some(id => using.has(id)) && targets.reduce((total, id) => total + (sizes.get(id) ?? 0), 0) <= MAX_REPEATED_ELEMENTS;
}
