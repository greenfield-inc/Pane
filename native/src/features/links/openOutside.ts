import * as Linking from 'expo-linking';

import { toastFailure } from '@/ui';

/** Hands a link to the phone, which opens it in the app that claims it or the browser. */
export function openOutside(url: string): void {
  // The link itself stays out of the toast: it can be long, or carry a token.
  Linking.openURL(url).catch(() => toastFailure('Couldn’t open the link', 'No app on this phone opens it.'));
}
