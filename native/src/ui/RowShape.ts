import { createContext } from 'react';

import type { RowCorners } from './groupShape';

/**
 * The corners of the grouped row a control sits in (GroupedRow), or null outside a group. A swipe
 * row clips to them, and the controller's focus ring takes them, so both follow the row's shape.
 */
export const RowShape = createContext<RowCorners | null>(null);
