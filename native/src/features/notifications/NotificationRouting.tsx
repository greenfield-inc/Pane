import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect } from 'react';

import { useNavigatorReady } from '@/features/app/useNavigatorReady';
import { openHref, parsePushTarget } from '@/features/links/links';
import { useClearResolvedNotifyAlerts } from '@/features/notify/hooks';

let handledResponseId: string | null = null;

/**
 * Opens the pane a tapped notification is about, or the Notify question's
 * sheet, including the tap that launched the app. Render it once, after saved
 * hosts have loaded. Alert buttons are handled in features/notify/notifyBackground.
 */
export function NotificationTapRouter() {
  const response = Notifications.useLastNotificationResponse();
  // A tap that starts the app arrives before the navigator is ready.
  const ready = useNavigatorReady();

  useEffect(() => {
    if (!ready || !response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const id = response.notification.request.identifier;
    if (id === handledResponseId) return;
    handledResponseId = id;
    const target = parsePushTarget(response.notification.request);
    // `from=alert`: an alert on a Session's chat opens the Session, even though it names the chat's tab.
    if (target) router.push(`${openHref(target)}&from=alert` as never);
  }, [ready, response]);

  return null;
}

/** Removes the active host's alerts for questions answered elsewhere. Render it inside `DaemonProvider`. */
export function NotifyAlertCleanup() {
  useClearResolvedNotifyAlerts();
  return null;
}
