import { Platform, Share } from 'react-native';

import { toastFailure } from '@/ui/toast';

import { shareContent, type Shareable } from './shareContent';

/**
 * Hands text or a link to the phone's share sheet (Messages, Mail, Notes, another app). Closing
 * the sheet without picking anything is not a failure.
 */
export function shareText(shareable: Shareable): void {
  const content = shareContent(shareable, Platform.OS);
  if (!content) return;
  Share.share(content.content, content.options).catch((error: unknown) => toastFailure('Couldn’t open the share sheet', error));
}
