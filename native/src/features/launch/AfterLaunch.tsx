import type { ReactNode } from 'react';

import { useLaunch } from './launchStore';

/** Mounts its children once the launch cover is gone: work that the first screen doesn't need. */
export function AfterLaunch({ children }: { children: ReactNode }) {
  const revealed = useLaunch(state => state.revealed);
  return revealed ? children : null;
}
