import { router } from 'expo-router';

/** A screen's own back arrow: the screen it was opened from, or Home when nothing is under it (a link that started the app). */
export function goBack(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/** Back to the Home already in the stack, closing what is over it. `replace('/')` would put a second Home on top of it. */
export function goHome(): void {
  router.dismissTo('/');
}
