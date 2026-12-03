/**
 * Machine colours, shared by the desktop and the phone so one machine looks the
 * same everywhere. Nothing is stored: the colour comes from the machine's name.
 * A colour a person picks on one computer is saved there only (`machineMarks.ts`).
 */

/** Slot names in palette order; slot n uses the `machine-<n+1>` theme colour. */
export const MACHINE_COLOR_NAMES = ['Violet', 'Cyan', 'Pink', 'Lime', 'Orange', 'Rose'] as const;

export const MACHINE_COLOR_COUNT = MACHINE_COLOR_NAMES.length;

/** The slot a name asks for on its own (FNV-1a over the lowercased name). */
export function preferredMachineColorSlot(name: string): number {
  let hash = 0x811c9dc5;
  for (const char of name.trim().toLowerCase()) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % MACHINE_COLOR_COUNT;
}

/**
 * The slots in hue order round the colour wheel: Rose, Orange, Lime, Cyan, Violet, Pink. Two
 * slots next to each other here are the closest pairs in the palette (at least 0.1 apart in OKLab);
 * any other two are at least 0.2 apart (machineColor.test.ts measures both).
 */
export const MACHINE_COLOR_WHEEL = [5, 4, 3, 1, 0, 2] as const;

const wheelPlace = (slot: number) => MACHINE_COLOR_WHEEL.findIndex((entry) => entry === slot);

/** Two slots that are one colour, or neighbours on the wheel. */
export function machineColorsClose(a: number, b: number): boolean {
  if (a === b) return true;
  const apart = Math.abs(wheelPlace(a) - wheelPlace(b));
  return apart === 1 || apart === MACHINE_COLOR_COUNT - 1;
}

/** The slots from `own` on, in slot order, wrapping round. */
const slotsFrom = (own: number) => Array.from({ length: MACHINE_COLOR_COUNT }, (_, step) => (own + step) % MACHINE_COLOR_COUNT);

/**
 * The slot a machine that wants `own` gets beside the slots already `taken`: its own when it is
 * free and close to none of `avoid`, else the first slot after it that is, else its own if free,
 * else the first free one, else (past six machines) its own.
 */
function freeMachineColorSlot(own: number, taken: ReadonlySet<number>, avoid: Iterable<number> = taken): number {
  const near = [...avoid];
  const after = slotsFrom(own);
  return after.find((slot) => !taken.has(slot) && near.every((other) => !machineColorsClose(slot, other)))
    ?? after.find((slot) => !taken.has(slot))
    ?? own;
}

const byLowerName = (a: string, b: string) => {
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  return left < right ? -1 : left > right ? 1 : 0;
};

/** How many machines can have colours no two of which are neighbours on the wheel: every other place round it. */
const APART_MACHINES = MACHINE_COLOR_COUNT / 2;

/**
 * Gives each machine name a slot, settled in sorted order so the result never depends on the
 * order machines were added. The first three names take every other place round the colour wheel,
 * on the half the first name's own slot is on: each keeps the slot it asks for when that is on
 * that half and free, else takes the next free one there. So up to three machines never get
 * neighbouring colours. From the fourth on, a name keeps its slot if free, else takes the next free
 * one; up to six never share one, and past six a name keeps its own (D-42).
 */
export function assignMachineColorSlots(names: Iterable<string>): Map<string, number> {
  const taken = new Set<number>();
  const slots = new Map<string, number>();
  let half: number | null = null;
  for (const name of [...new Set(names)].sort(byLowerName)) {
    const own = preferredMachineColorSlot(name);
    half ??= wheelPlace(own) % 2;
    const onHalf = taken.size < APART_MACHINES ? half : null;
    const slot = slotsFrom(own).find((candidate) => !taken.has(candidate) && (onHalf === null || wheelPlace(candidate) % 2 === onHalf)) ?? own;
    taken.add(slot);
    slots.set(name, slot);
  }
  return slots;
}

/** A machine whose colour is being settled against the others a person has. */
export interface MachineColorClaim {
  /** What the result is keyed by. */
  id: string;
  /** Settles ties in sorted order, as `assignMachineColorSlots` does. */
  name: string;
  /** Its automatic slot (`assignMachineColorSlots`). */
  auto: number;
  /** The slot picked for it by hand on this computer, if any. */
  picked?: number | null;
  /** One of the person's own machines (this computer or a saved one), not only seen on Tailscale: it is settled first. */
  own?: boolean;
}

/** Where a machine's colour settled; `repaired` when its hand-picked colour had to move off another machine's. */
export interface SettledMachineColor {
  slot: number;
  repaired: boolean;
}

/**
 * Gives every machine (keyed by id) its colour once colours picked by hand on this computer are
 * in. A pick stays unless an earlier pick is the same colour, and then moves (`repaired`, to be
 * saved). An automatic colour stays unless a pick or an earlier machine has it, or a pick has
 * one next to it on the wheel, and then moves clear of them. Picks go first, then the person's own machines,
 * then ones only seen on Tailscale, each in sorted name order.
 */
export function settleMachineColorSlots(machines: readonly MachineColorClaim[]): Map<string, SettledMachineColor> {
  const rank = (machine: MachineColorClaim) => (machine.picked != null ? 0 : 2) + (machine.own ? 0 : 1);
  const ordered = [...machines].sort((a, b) => rank(a) - rank(b) || byLowerName(a.name, b.name));
  const taken = new Set<number>();
  const picks = new Set<number>();
  const settled = new Map<string, SettledMachineColor>();
  for (const machine of ordered) {
    const picked = machine.picked ?? null;
    // A pick is the person's: it moves only off another pick's very colour. An automatic colour
    // already keeps clear of the other automatic ones (assignMachineColorSlots), so it moves only
    // off a colour taken, or a pick's colour or its neighbours.
    const slot = picked !== null
      ? (taken.has(picked) ? freeMachineColorSlot(picked, taken) : picked)
      : freeMachineColorSlot(machine.auto, taken, picks);
    if (picked !== null) picks.add(slot);
    taken.add(slot);
    settled.set(machine.id, { slot, repaired: picked !== null && slot !== picked });
  }
  return settled;
}
