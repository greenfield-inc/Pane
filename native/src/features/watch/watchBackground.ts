/**
 * Answers tapped on the Apple Watch. The watch has no token and never talks to a computer: it
 * sends the tap to this iPhone (modules/pane-widgets/ios/WatchLink.swift), which wakes Pane in
 * the background if it must. This sends the answer exactly as an alert's button does
 * (features/notify/notifyActions.ts), tells the watch what happened, and refreshes the snapshot
 * so the watch's card moves on. "Open on iPhone" on the watch posts an alert here instead: an
 * app can't bring itself to the front, so the alert is what the person taps. Imported from the
 * app entry (index.ts), so a background launch runs it too.
 */
import * as Notifications from 'expo-notifications';

import { loadHosts } from '@/auth/hosts';
import { secureStore } from '@/auth/secureStore';
import { CLIENT_LABEL, DEVICE_LABEL, getRuntimeId } from '@/daemon/createClient';
import { machineFetch } from '@/daemon/direct/checkedAddress';
import { LOUD_NOTICE } from '@/features/notifications/device';
import { sendNotifyCommand } from '@/features/notify/notifyActions';
import { refreshWidgetsNow } from '@/features/widgets/widgetSync';

import { finishWatchAnswer, onWatchAnswer, takeWatchAnswers } from '../../../modules/pane-widgets';

import { commandForWatchAnswer, openForWatch, WATCH_NOT_AN_ANSWER, WATCH_NOT_PAIRED, WATCH_OPEN, watchAnswerHandler, watchResult, type WatchAnswer, type WatchAnswerResult } from './watchAnswers';

/** Posts the alert that opens the question (or the Pane) when tapped. It shows even while Pane is open. */
function openOnPhone(question: string): Promise<WatchAnswerResult> {
  return openForWatch(question, {
    allowed: async () => (await Notifications.getPermissionsAsync()).granted,
    post: target => Notifications.scheduleNotificationAsync({
      content: { title: 'Pane', body: 'Tap to open what you were looking at on your Apple Watch.', data: { ...target, [LOUD_NOTICE]: '1' }, sound: 'default' },
      trigger: null,
    }),
  });
}

async function send(answer: WatchAnswer): Promise<WatchAnswerResult> {
  if (answer.value === WATCH_OPEN) return openOnPhone(answer.question);
  const target = commandForWatchAnswer(answer);
  if (!target) return WATCH_NOT_AN_ANSWER;
  const profile = (await loadHosts(secureStore).catch(() => null))?.profiles.find(candidate => candidate.id === target.host);
  if (!profile) return WATCH_NOT_PAIRED;
  const sender = { fetch: machineFetch(profile), runtimeId: await getRuntimeId(), clientLabel: CLIENT_LABEL, deviceLabel: DEVICE_LABEL };
  return watchResult(await sendNotifyCommand(sender, profile, target.command));
}

const handle = watchAnswerHandler({
  take: takeWatchAnswers,
  send,
  finish: finishWatchAnswer,
  settled: () => void refreshWidgetsNow(),
});

onWatchAnswer(() => void handle());
// A tap that launched Pane arrives before this listener exists.
void handle();
