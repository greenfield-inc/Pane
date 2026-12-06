/**
 * The house springs, in Apple's two-knob form (response, damping ratio) rather than
 * duration: they retarget from wherever they are, so every motion can be interrupted.
 * Critically damped by default; a touch of bounce only where a gesture threw something.
 */
export const SPRING = {
  /** Things that answer a tap: rings, highlights. Quick and dead calm. */
  snap: { duration: 260, dampingRatio: 1 },
  /** Surfaces that move across the screen: columns, panels. */
  move: { duration: 420, dampingRatio: 1 },
  /** Settling after a throw that carried momentum. */
  thrown: { duration: 460, dampingRatio: 0.82 },
} as const;

/**
 * Glass M3's motion (round 2): durations in ms, scales as a share of full size. With Reduce Motion
 * on, each of these is a `crossfade` instead: nothing recedes, slides or docks.
 */
export const GLASS_MOTION = {
  /** Home over a Pane on a folded phone: in, out, how far the Pane recedes, and how much of it stays in view (dp). */
  homeOver: { in: 300, out: 220, scale: 0.92, peek: 48 },
  /** A sheet: the screen behind steps back as it rises, and comes forward as it drops. */
  sheet: { in: 320, out: 240, scale: 0.94 },
  /** Fold unfolded, switching what is open beside Home: the new screen slides in this far (dp). */
  switchPane: { duration: 280, offset: 120 },
  /** Fold unfolded: Home docking from the rail (in) and back to it (out). */
  dock: { in: 220, out: 170 },
  crossfade: 120,
} as const;
