import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { AppState, Platform } from 'react-native';

import { isReadOnlyProfile } from '@/auth/access';
import { loadHosts } from '@/auth/hosts';
import { secureStore } from '@/auth/secureStore';
import { CLIENT_LABEL, createDaemonClient, DEVICE_LABEL, getRuntimeId } from '@/daemon/createClient';
import { machineFetch } from '@/daemon/direct/checkedAddress';
import { invokeChannel } from '@/daemon/invoke';
import { isComputerPush, parseGrantPush, parseNotifyPush, type NotifyPush } from '@/features/links/links';
import { clearPaneNotifications, devicePush, dismissNotifyAlerts, getInstallationId, LOUD_NOTICE } from '@/features/notifications/device';
import { requestPushRegistration } from '@/features/notifications/usePushSetup';
import { refreshWidgetsNow } from '@/features/widgets/widgetSync';

import { commandForAction, IOS_BUTTONS_OPEN_APP, NOTIFY_CATEGORY, notifyCategories, optionsCategory, sendNotifyCommand, type NotifySendResult } from './notifyActions';

/**
 * Notify's alert buttons, loaded from the app entry (index.ts) before the router so a background
 * launch runs it too. A button press reaches this code through the response listener (iPhone, and
 * Android while Pane is open) or the background task (Android otherwise). The task also takes
 * Android's data-only question messages, which it draws as alerts, both platforms' silent clears,
 * and the relay's grants, which go back to the computer they name. Every push from a computer
 * also refreshes the home-screen widgets: its alerts carry `content-available`, and a phone with a
 * widget gets a silent push when the computer's agents change state, so iOS and Android run this
 * task with Pane in the background. Neither system runs it for an app the person swiped away.
 */

const TASK = 'pane-notify-background';
const ANDROID_CHANNEL = 'pane-notify';
const opensApp = Platform.OS === 'ios' && IOS_BUTTONS_OPEN_APP;
// Presses already handled, by alert and button; declared before the launch response below is answered.
const answered = new Set<string>();

const setup = (async () => {
  // One at a time: each call rewrites the whole category set, so parallel calls drop each other's.
  for (const category of notifyCategories(opensApp)) await Notifications.setNotificationCategoryAsync(category.identifier, category.actions);
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL, { name: 'Questions from agents', importance: Notifications.AndroidImportance.HIGH });
  }
})().catch(() => undefined);

TaskManager.defineTask<Notifications.NotificationTaskPayload>(TASK, async ({ data }) => {
  if ('actionIdentifier' in data) await answerFromAlert(data);
  else await receive(data);
});
void Notifications.registerTaskAsync(TASK).catch(() => undefined);

Notifications.addNotificationResponseReceivedListener(response => {
  // Android runs the task instead while Pane is in the background; answering twice would report "Already answered".
  if (Platform.OS === 'android' && AppState.currentState !== 'active') return;
  void answerFromAlert(response);
});
// iPhone: a button that launched Pane in the background arrives before any listener exists.
const launchResponse = Notifications.getLastNotificationResponse();
if (launchResponse) void answerFromAlert(launchResponse);

// iPhone while Pane is open: the alert itself arrives here, not in the task. An Android grant may
// arrive here or in the task; handing it back twice is harmless.
Notifications.addNotificationReceivedListener(notification => {
  if (Platform.OS === 'ios') void receive(notification.request);
  else void handBackGrant(notification.request);
});

async function answerFromAlert(response: Notifications.NotificationResponse): Promise<void> {
  if (response.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) return;
  const request = response.notification.request;
  const key = `${request.identifier}:${response.actionIdentifier}`;
  // Stops the same press arriving twice at once; a press that sent nothing frees its key for the next one.
  if (answered.has(key)) return;
  answered.add(key);
  let done = false;
  try {
    const push = parseNotifyPush(request);
    const command = push && commandForAction(push, response.actionIdentifier, response.userText);
    if (!push || !command) return;
    const profile = (await loadHosts(secureStore).catch(() => null))?.profiles.find(candidate => candidate.id === push.host);
    const result: NotifySendResult = profile
      ? await sendNotifyCommand({ fetch: machineFetch(profile), runtimeId: await getRuntimeId(), clientLabel: CLIENT_LABEL, deviceLabel: DEVICE_LABEL }, profile, command)
      : { status: 'refused', message: 'Not sent: this phone is no longer paired with that host. Pair with it again in Pane.' };
    done = result.status !== 'retry';
    // A question that may still be waiting keeps its alert, so it can be answered again.
    if (done) await Notifications.dismissNotificationAsync(request.identifier).catch(() => undefined);
    if (result.status !== 'sent') await postNotice(push, request.content.title, result);
  } finally {
    if (!done) answered.delete(key);
  }
}

/** A short local alert, only when a button's answer didn't surely reach the agent. */
async function postNotice(push: NotifyPush, title: string | null, result: Exclude<NotifySendResult, { status: 'sent' }>): Promise<void> {
  // Tapping it opens the question while it may still be waiting (a changed one does, with its new
  // version to read) or its answer needs checking, otherwise the Pane.
  const data: Record<string, string> = { hostProfileId: push.host, [LOUD_NOTICE]: '1' };
  if (result.status !== 'refused' || result.changed) data.notifyId = push.notifyId;
  if (push.paneId) data.paneId = push.paneId;
  await Notifications.scheduleNotificationAsync({
    content: { title: title || 'Pane', body: result.message, data, sound: 'default' },
    trigger: Platform.OS === 'android' ? { channelId: ANDROID_CHANNEL } : null,
  }).catch(() => undefined);
}

async function receive(payload: unknown): Promise<void> {
  if (await handBackGrant(payload)) return;
  if (!isComputerPush(payload)) return;
  // Something changed on that computer: the home-screen widgets show it without waiting for
  // their next refresh. Awaited, so a background launch isn't suspended before the snapshot is saved.
  const widgets = refreshWidgetsNow();
  const push = parseNotifyPush(payload);
  if (push) await receiveQuestion(push);
  await widgets;
}

async function receiveQuestion(push: NotifyPush): Promise<void> {
  if (push.clear) {
    await dismissNotifyAlerts(alert => alert.host === push.host && alert.notifyId === push.notifyId);
    if (Platform.OS === 'android') await Notifications.deleteNotificationCategoryAsync(`${NOTIFY_CATEGORY.options}.${push.notifyId}`).catch(() => false);
    return;
  }
  // One alert per question replaces the Pane's "is blocked" alert, which the host can't remove.
  if (push.paneId) await clearPaneNotifications(push.paneId);
  if (Platform.OS === 'android' && push.title) await showAndroidAlert(push);
}

/**
 * Hands the relay's grant to the saved computer it names, which then sends this phone's alerts
 * through Pane's servers. True when `payload` was a grant push.
 */
async function handBackGrant(payload: unknown): Promise<boolean> {
  const push = parseGrantPush(payload);
  if (!push) return false;
  const profile = (await loadHosts(secureStore).catch(() => null))?.profiles.find(candidate => candidate.id === push.host);
  if (!profile || isReadOnlyProfile(profile)) return true;
  const request = { platform: devicePush.platform, installationId: await getInstallationId(), grant: push.grant };
  // Best effort: a grant that doesn't arrive is asked for again the next time the phone connects.
  const kept = await invokeChannel<{ ok: boolean }>(createDaemonClient(profile), 'mobile:push-grant', [request]).catch(() => null);
  // With Pane open, refresh Settings › Notifications so the computer's row turns On.
  if (kept?.ok && AppState.currentState === 'active') requestPushRegistration();
  return true;
}

/** Android: draw the question's alert, with its buttons, from the data-only message. */
async function showAndroidAlert(push: NotifyPush): Promise<void> {
  await setup;
  // The host's tag, so a later alert for the same question replaces this one.
  const identifier = push.tag ?? push.notifyId;
  // The question waits again (an Undo, or a new version): its buttons answer once more.
  for (const key of answered) if (key.startsWith(`${identifier}:`)) answered.delete(key);
  let categoryIdentifier: string | undefined;
  if (push.ui === 'approve') categoryIdentifier = NOTIFY_CATEGORY.approve;
  if (push.ui === 'ask') categoryIdentifier = NOTIFY_CATEGORY.ask;
  if (push.ui === 'options' && push.choices.length > 0) {
    const category = optionsCategory(push.notifyId, push.choices, false);
    await Notifications.setNotificationCategoryAsync(category.identifier, category.actions);
    categoryIdentifier = category.identifier;
  }
  // The routing keys again, so a tap or a button finds the question.
  const data: Record<string, string | string[]> = { hostProfileId: push.host, notifyId: push.notifyId, notifyChoices: push.choices };
  if (push.ui) data.notifyUi = push.ui;
  if (push.version !== undefined) data.notifyVersion = String(push.version);
  if (push.paneId) data.paneId = push.paneId;
  if (push.sessionPaneId) data.sessionPaneId = push.sessionPaneId;
  if (push.panelId) data.panelId = push.panelId;
  await Notifications.scheduleNotificationAsync({
    identifier,
    // Who asked goes in the header (Android's sub-text); expanded, the alert shows the whole body.
    content: { title: push.title, ...(push.subtitle ? { subtitle: push.subtitle } : {}), body: push.body, data, categoryIdentifier, sound: 'default' },
    trigger: { channelId: ANDROID_CHANNEL },
  });
}
