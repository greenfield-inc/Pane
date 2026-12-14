import { router } from 'expo-router';

import { useHostsStore } from '@/auth/hostsStore';

/**
 * A screen's own back arrow or Cancel: the screen it was opened from. With nothing under it (a link
 * started the app) it goes to Home, or to the connect screen while signed out, when there is no Home.
 */
export function goBack(): void {
  if (router.canGoBack()) router.back();
  else router.replace(signedIn() ? '/' : '/connect');
}

function signedIn(): boolean {
  const { demo, profiles, activeId } = useHostsStore.getState();
  return demo || profiles.some(profile => profile.id === activeId);
}

/** Back to the Home already in the stack, closing what is over it. `replace('/')` would put a second Home on top of it. */
export function goHome(): void {
  router.dismissTo('/');
}
