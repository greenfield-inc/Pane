import { router } from 'expo-router';

import type { SessionFile } from '@shared/types/sessionFiles';

import { fileKey } from './sessionFiles';

/** Where the viewer takes its files from: a Session's list, or one approval's attachments. */
export type FilesSource = { sessionId: string } | { notifyId: string };

/** Opens a file full screen, with the rest of its list a swipe away. */
export function openFileViewer(source: FilesSource, file: SessionFile): void {
  router.push({ pathname: '/viewer', params: { ...source, file: fileKey(file) } });
}
