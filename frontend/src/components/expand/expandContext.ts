import { createContext, useContext } from 'react';

/** The expandable region a page is shown in (T-161), so its own Esc can collapse it. */
export const ExpandIdContext = createContext<string | null>(null);

export function useExpandId(): string | null {
  return useContext(ExpandIdContext);
}
