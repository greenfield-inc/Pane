import { router } from 'expo-router';

import type { SessionFile } from '@shared/types/sessionFiles';

import { duoOpensFile } from '../duo/duoStore';
import { opensInGitHubApp } from '../links/links';
import { openOutside } from '../links/openOutside';
import { fileKey } from './sessionFiles';

/** Where the viewer takes its files from: a Session's list, or one approval's attachments. */
export type FilesSource = { sessionId: string } | { notifyId: string };

/**
 * Opens a file full screen, with the rest of its list a swipe away; on the Duo on its side, beside what it came from.
 * A GitHub page goes to the GitHub app instead.
 */
export function openFileViewer(source: FilesSource, file: SessionFile): void {
  if (!file.path && file.url && opensInGitHubApp(file.url)) {
    openOutside(file.url);
    return;
  }
  if (duoOpensFile(source, fileKey(file))) return;
  router.push({ pathname: '/viewer', params: { ...source, file: fileKey(file) } });
}
