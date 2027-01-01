import { createContext } from 'react';
import type { RemoteComputer } from '../../../../shared/types/remoteComputers';

/** The computer named on host settings. A missing OS calls for platform-neutral instructions. */
export const SettingsHost = createContext<{ label: string; os?: RemoteComputer['os']; unavailable: boolean } | null>(null);
