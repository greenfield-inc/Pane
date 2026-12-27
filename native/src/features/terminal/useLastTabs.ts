import { lastTabsFiles } from '@/daemon/savedStateFiles';
import { DEMO_PROFILE } from '@/features/demo/demoHost';

import { createLastTabs } from './lastTabs';

/** The tabs this phone last showed in each Pane and Session, by machine. The demo's are never saved. */
export const useLastTabs = createLastTabs(lastTabsFiles, { saves: id => id !== DEMO_PROFILE.id });
