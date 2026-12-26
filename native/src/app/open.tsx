import { router, useLocalSearchParams, useNavigationContainerRef } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useHostsStore } from '@/auth/hostsStore';
import { useDaemon } from '@/daemon';
import { useAfterWords } from '@/features/approvals/ReplyVoice';
import { modalIsOpen } from '@/features/app/openModals';
import { openOverScreens } from '@/features/app/reopenScreen';
import { useNavigatorReady } from '@/features/app/useNavigatorReady';
import { openChatAtNewest } from '@/features/chatTab/useChatTab';
import { useWideLayout } from '@/features/layout/wideLayout';
import { openRoute, resolveOpenTarget } from '@/features/links/links';
import { useMachinePrefs } from '@/features/machines/machinePrefs';
import { useSessions } from '@/features/sessions/hooks';
import { useTheme } from '@/theme';
import { Button, EmptyState } from '@/ui';

/** Whether this tap switched computers. The switch mounts this screen again, so it is kept outside of it. */
let switched = false;

/**
 * Opens a pane named by a `pane://pane/…?host=` link, a notification tap (a Notify question's
 * approval screen when the tap names one), a row of All machines (a pane, a Session, an
 * approval) or a widget's computer (`only`: Home on that computer alone), switching to its host
 * first. A Pane that is a Session's own chat (an agent alert from an orchestrator, say) opens as that Session, unless a link names
 * one of its tabs. It only ever
 * connects to a saved host.
 */
export default function OpenScreen() {
  const theme = useTheme();
  const navigation = useNavigationContainerRef();
  const { host, paneId, panelId, notifyId, sessionId, sessionPaneId, list, only, from } = useLocalSearchParams<{
    host?: string; paneId?: string; panelId?: string; notifyId?: string; sessionId?: string; sessionPaneId?: string; list?: string; only?: string; from?: string;
  }>();
  const profiles = useHostsStore(state => state.profiles);
  const activeId = useHostsStore(state => state.activeId);
  const setActive = useHostsStore(state => state.setActive);
  const { client } = useDaemon();
  // Switching computers closes this one's dictation: a reply being dictated lands its words first.
  const afterWords = useAfterWords();
  const switching = useRef(false);
  const resolved = host ? resolveOpenTarget({ host, paneId, panelId }, { profiles, activeId }) : { type: 'unknown-host' as const };

  const hostId = resolved.type === 'open' ? resolved.hostId : null;
  const switchHost = resolved.type === 'open' && resolved.switchHost;
  // A link that starts the app mounts this screen before the navigator is ready.
  const ready = useNavigatorReady();
  // Which Session a bare Pane is the chat of; a host without Sessions answers with an error, and the Pane opens.
  // A link naming a tab (`panel=`) opens that tab in its Pane; an alert's tab is the Session's chat, so an alert opens the Session, on that chat.
  const sessions = useSessions();
  const bare = Boolean(paneId && !notifyId && !sessionId && (!panelId || from === 'alert'));
  const chatOf = bare ? sessions.data?.sessions.find(session => session.internalSessionId === paneId)?.id : undefined;
  // At most this long: a computer that doesn't answer opens the Pane, as before.
  const [gaveUp, setGaveUp] = useState(false);
  const waiting = bare && sessions.isPending && !gaveUp;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => setGaveUp(true), SESSIONS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  const opened = useRef(false);

  useEffect(() => {
    if (!hostId || !ready || opened.current) return;
    // Switching hosts remounts the signed-in stack; this screen runs again on the new host.
    if (switchHost) {
      if (switching.current) return;
      switching.current = true;
      switched = true;
      afterWords(() => void setActive(hostId));
      return;
    }
    if (waiting) return;
    opened.current = true;
    // A widget's computer line: Home lists that computer, not All.
    if (only) useMachinePrefs.getState().setAll(false);
    const route = openRoute({ paneId, panelId, notifyId, sessionId: sessionId ?? chatOf, sessionPaneId, list });
    if (from === 'alert' && panelId) openChatAtNewest(hostId, panelId, client);
    const cameFromAnother = switched;
    switched = false;
    // An alert about this computer leaves what was open where it is, and Back returns to it. Beside the docked Home one screen shows at a time.
    if (route && from === 'alert' && !cameFromAnother && !useWideLayout.getState().wide && !modalIsOpen()) {
      const how = openOverScreens(navigation.getRootState(), route);
      if (how === 'there') return router.dismissTo(route);
      if (how === 'over') {
        // This route is a sheet, and a screen pushed over it would be one too.
        router.back();
        return router.push(route);
      }
    }
    // Start from the host's pane list, so Back never lands on another host's screens.
    router.dismissTo('/');
    // Stepped to or opened from Approvals, on another host: Back goes to the list, as it does here.
    if (from === 'approvals') router.push('/approvals');
    if (route) router.push(route);
  }, [navigation, ready, hostId, switchHost, waiting, paneId, panelId, notifyId, sessionId, chatOf, sessionPaneId, list, only, from, client, setActive, afterWords]);

  if (resolved.type === 'unknown-host') {
    return (
      <View style={[styles.fill, { backgroundColor: theme.colors.background }]}>
        <EmptyState
          testID="open-unknown-host"
          title="Host not on this phone"
          message="This link or notification is for a Pane host this phone isn't connected to. Pair with that host, then try again."
          action={<Button testID="open-dismiss" title="OK" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />}
        />
      </View>
    );
  }
  // Only a frame or two, with the screen under it showing through: the one it opens draws its own skeleton.
  return <View testID="open-loading" accessibilityLabel="Opening" style={styles.fill} />;
}

const SESSIONS_WAIT_MS = 1_500;

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
