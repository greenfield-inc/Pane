import { useConfigStore } from '../../stores/configStore';
import { showActionError } from '../../stores/errorStore';
import { pinnedFirst, qualified } from '../../../../shared/profilePins';

/**
 * Pinned profiles (T-63, build-6 feedback item 2): `plugin/profile` refs saved per user in Pane's
 * config (`pinnedProfiles`), shown first in the Profiles list and in New Session.
 */

const EMPTY: readonly string[] = [];

export function usePinnedProfiles(): readonly string[] {
  return useConfigStore(state => state.config?.pinnedProfiles ?? EMPTY);
}

/** The pins with `ref` added (at the end) or removed. */
export function toggledPins(pins: readonly string[], ref: string): string[] {
  const name = qualified(ref);
  return pins.includes(name) ? pins.filter(pin => pin !== name) : [...pins, name];
}

export function isPinned(pins: readonly string[], ref: string): boolean {
  return pins.includes(qualified(ref));
}

/**
 * Every plugin's profiles as the list and the sidebar show them (round 5): the pinned ones in pin
 * order, then the rest in Agent Farm's order.
 */
export function splitPinned<Plugin extends { profiles: readonly { ref: string }[] }>(plugins: readonly Plugin[], pins: readonly string[]) {
  const all = plugins.flatMap(plugin => plugin.profiles.map((profile: Plugin['profiles'][number]) => ({ plugin, profile })));
  return {
    pinned: pinnedFirst(all.filter(item => isPinned(pins, item.profile.ref)), pins, item => item.profile.ref),
    rest: all.filter(item => !isPinned(pins, item.profile.ref)),
  };
}

/** Pins or unpins a profile for this user. */
export function togglePinnedProfile(ref: string): void {
  const store = useConfigStore.getState();
  const next = toggledPins(store.config?.pinnedProfiles ?? EMPTY, ref);
  store.updateConfig({ pinnedProfiles: next }).catch(error => showActionError('Pane couldn\'t save the pin', error));
}
