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
