import { useLocalSearchParams, useNavigation } from 'expo-router';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { KeepsSidebar, useSidebarInset } from '@/features/layout/BesideColumn';
import { FloatTop } from '@/features/layout/floating';
import { useDaemon } from '@/daemon';
import { useJourneyMark, useScreenJourney } from '@/features/perf/usePerfMarks';
import { useTheme } from '@/theme';
import { BottomGap, ErrorState, KeyboardAvoider, SkeletonSwap } from '@/ui';

import { AnsweringProvider } from '../approvals/Answering';
import { SessionApprovalsTab } from '../approvals/SessionApprovalsTab';
import { useSessionFiles } from '../sessionFiles/hooks';
import { SessionFilesTab } from '../sessionFiles/SessionFilesTab';
import { sessionApprovalsTabId, sessionFilesTabId } from '../terminal/panels';
import { focusedTab } from '../terminal/sessionSplit';
import { TerminalScreen } from '../terminal/TerminalScreen';
import { useLastTabs } from '../terminal/useLastTabs';
import { CHAT_LIST, ChatRowsSkeleton } from '../chatTab/ChatTabRows';
import { PanelTabsSkeleton } from '../terminal/TerminalSkeletons';
import { TerminalTopBar } from '../terminal/TerminalTopBar';
import { useDuo } from '../duo/duoStore';
import { useAvoidsKeyboard, useWideLayout } from '../layout/wideLayout';
import { useSessionView } from './hooks';
import { SessionTopBar, useSessionTop } from './SessionTopBar';
import { useReadOnOpen } from './useReadAhead';

/**
 * Opens a Session: its workspace pane with the agent chat as the first tab, on the tab this phone last
 * showed there unless the route names one. Until the Session is read,
 * which a computer that doesn't answer can hold up for long, a phone's switch already works: the
 * route keeps what was picked, Files and Approvals show by themselves, and the Session then opens on that tab.
 */
export function SessionScreen() {
  const { sessionId, panelId: named } = useLocalSearchParams<{ sessionId: string; panelId?: string }>();
  const { profile } = useDaemon();
  const last = useLastTabs(state => state.last[profile.id]?.[sessionId]);
  const panelId = named ?? (last && focusedTab(last));
  const navigation = useNavigation<{ setParams(params: { panelId: string | undefined }): void }>();
  const theme = useTheme();
  useScreenJourney('session', sessionId);
  const view = useSessionView(sessionId);
  useReadOnOpen(sessionId, view.data !== undefined);
  // The unfolded Duo on its side lays a Session out as a phone does (its thumb buttons are the tabs).
  const duo = useDuo(state => state.active);
  const wide = useWideLayout(state => state.wide) && !duo;
  // On the folded iPhone Duo it keeps the sidebar, as the opened Session does.
  const sidebar = useSidebarInset();
  const avoidsKeyboard = useAvoidsKeyboard();
  const files = useSessionFiles(sessionId);
  // As in the opened Session: Files is picked only where there is a list, else the chat shows.
  const picked = wide ? 'chat' : panelId === sessionApprovalsTabId(sessionId) ? 'approvals' : panelId === sessionFilesTabId(sessionId) && !files.hidden ? 'files' : 'chat';
  const { top } = useSessionTop([picked]);
  /** The screen before the Session is read: its controls, over Files or Approvals when picked, else `chat`. */
  const early = (testID: string, chat: ReactNode) => (
    <KeepsSidebar>
    <FloatTop value={wide ? 0 : top}>
    <KeyboardAvoider testID={testID} enabled={avoidsKeyboard} style={[styles.fill, { backgroundColor: picked !== 'chat' ? theme.chat.background : theme.colors.surface }, sidebar]}>
      {wide ? <TerminalTopBar paneName="" /> : (
        <SessionTopBar
          sessionId={sessionId}
          views={[picked]}
          onSegment={segment => {
            // The chat's own tab isn't known yet: with no tab named and none kept, the Session opens on it.
            if (segment === 'chat') useLastTabs.getState().record(profile.id, sessionId, null);
            navigation.setParams({ panelId: segment === 'files' ? sessionFilesTabId(sessionId) : segment === 'approvals' ? sessionApprovalsTabId(sessionId) : undefined });
          }}
        />
      )}
      {picked === 'chat' ? chat : <>{picked === 'files' ? <SessionFilesTab sessionId={sessionId} /> : <SessionApprovalsTab sessionId={sessionId} />}<BottomGap low /></>}
    </KeyboardAvoider>
    </FloatTop>
    </KeepsSidebar>
  );
  useJourneyMark('session', 'data', view.data !== undefined);

  return (
    <AnsweringProvider>
    <SkeletonSwap
      loading={view.data === undefined && !view.isError}
      // The skeleton draws the header (beside Home, the top bar and tab strip), so the Session doesn't fade them in again.
      fade={false}
      skeleton={early('session-skeleton', (
        <>
          {wide ? <PanelTabsSkeleton /> : null}
          <View testID="session-chat-skeleton" accessible accessibilityLabel="Loading the Session" style={[styles.fill, styles.rows, { backgroundColor: theme.chat.background, paddingTop: CHAT_LIST.top + (wide ? 0 : top) }]}>
            <ChatRowsSkeleton />
          </View>
        </>
      ))}
      style={styles.fill}
    >
      {view.data ? <TerminalScreen paneId={view.data.internalSession.id} session={view.data} /> : early('session-error-screen', (
        <View style={[styles.fill, { backgroundColor: theme.terminal.background, paddingTop: wide ? 0 : top }]}>
          <ErrorState title="Couldn’t open the Session" error={view.error} onRetry={() => void view.refetch()} />
        </View>
      ))}
    </SkeletonSwap>
    </AnsweringProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // Where the chat's rows go.
  rows: { paddingHorizontal: CHAT_LIST.side, paddingTop: CHAT_LIST.top, gap: CHAT_LIST.gap },
});
