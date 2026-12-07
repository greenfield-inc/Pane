import { router } from 'expo-router';
import { useEffect } from 'react';

import { useNavigatorReady } from '@/features/app/useNavigatorReady';
import { linkHref, parseIncomingLink } from '@/features/links/links';

import { onMenuLink, takeMenuLink } from '../../../modules/pane-widgets';

/**
 * Opens what an item of the iPhone's hold menu (quick actions on Pane's icon) links to, the tap
 * that launched Pane included. Android's items are links the system opens, through
 * `+native-intent`, so this never fires there.
 */
export function HoldMenuRouter(): null {
  // A tap that starts the app arrives before the navigator is ready.
  const ready = useNavigatorReady();
  useEffect(() => {
    if (!ready) return;
    const open = () => {
      takeMenuLink().then(link => {
        const href = link ? linkHref(parseIncomingLink(link)) : null;
        if (href) router.navigate(href as never);
      }, (error: unknown) => console.warn(`[hold-menu] The tapped item was not opened (${error instanceof Error ? error.name : typeof error}).`));
    };
    open();
    const subscription = onMenuLink(open);
    return () => subscription.remove();
  }, [ready]);
  return null;
}
