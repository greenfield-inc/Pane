/**
 * Answers tapped on the Apple Watch. The watch has no token and never talks to a computer: it
 * sends the tap to this iPhone (modules/pane-widgets/ios/WatchLink.swift), which wakes Pane in
 * the background if it must. This sends the answer exactly as an alert's button does
 * (features/notify/notifyActions.ts), tells the watch what happened, and refreshes the snapshot
 * so the watch's card moves on. Imported from the app entry (index.ts), so a background launch
 * runs it too.
 */
import { loadHosts } from '@/auth/hosts';
import { secureStore } from '@/auth/secureStore';
import { CLIENT_LABEL, DEVICE_LABEL, getRuntimeId, streamingFetch } from '@/daemon/createClient';
import { sendNotifyCommand } from '@/features/notify/notifyActions';
import { refreshWidgetsNow } from '@/features/widgets/widgetSync';

import { finishWatchAnswer, onWatchAnswer, takeWatchAnswers } from '../../../modules/pane-widgets';

import { commandForWatchAnswer, WATCH_NOT_AN_ANSWER, WATCH_NOT_PAIRED, watchAnswerHandler, watchResult, type WatchAnswer, type WatchAnswerResult } from './watchAnswers';

async function send(answer: WatchAnswer): Promise<WatchAnswerResult> {
  const target = commandForWatchAnswer(answer);
  if (!target) return WATCH_NOT_AN_ANSWER;
  const profile = (await loadHosts(secureStore).catch(() => null))?.profiles.find(candidate => candidate.id === target.host);
  if (!profile) return WATCH_NOT_PAIRED;
  const sender = { fetch: streamingFetch, runtimeId: await getRuntimeId(), clientLabel: CLIENT_LABEL, deviceLabel: DEVICE_LABEL };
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
