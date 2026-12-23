/**
 * Grouped lists on the phone read as one block (Layers, muted): rows in a group touch, only the
 * group's first row has rounded top corners and only its last row rounded bottom corners, and a
 * group of one is rounded on all four. Everything a row draws (its pressed tint, the open mark,
 * controller focus, its computer's wash) takes the row's shape, so a middle row's is square.
 */

/** A row's corner radii, in React Native's style names. */
export interface RowCorners {
  borderTopLeftRadius: number;
  borderTopRightRadius: number;
  borderBottomLeftRadius: number;
  borderBottomRightRadius: number;
}

/** The corners of row `index` in a group of `count` rows, rounded by `radius` on the group's outer edge. */
export function groupCorners(index: number, count: number, radius: number): RowCorners {
  const top = index === 0 ? radius : 0;
  const bottom = index === count - 1 ? radius : 0;
  return { borderTopLeftRadius: top, borderTopRightRadius: top, borderBottomLeftRadius: bottom, borderBottomRightRadius: bottom };
}

/** The same corners grown by `pad` (a focus ring drawn `pad` outside the row); a square corner stays square. */
export function cornersAround(corners: RowCorners, pad: number): RowCorners {
  const grow = (radius: number) => (radius > 0 ? radius + pad : 0);
  return {
    borderTopLeftRadius: grow(corners.borderTopLeftRadius),
    borderTopRightRadius: grow(corners.borderTopRightRadius),
    borderBottomLeftRadius: grow(corners.borderBottomLeftRadius),
    borderBottomRightRadius: grow(corners.borderBottomRightRadius),
  };
}
