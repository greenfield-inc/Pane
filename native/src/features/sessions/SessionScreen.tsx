import { useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { useJourneyMark, useScreenJourney } from '@/features/perf/usePerfMarks';
import { useTheme } from '@/theme';
import { ErrorState, SkeletonSwap } from '@/ui';

import { TerminalScreen } from '../terminal/TerminalScreen';
import { CHAT_LIST, ChatRowsSkeleton } from '../chatTab/ChatTabRows';
import { PanelTabsSkeleton } from '../terminal/TerminalSkeletons';
import { TerminalTopBar } from '../terminal/TerminalTopBar';
import { useWideLayout } from '../layout/wideLayout';
import { useSessionView } from './hooks';
import { SessionTopBar } from './SessionTopBar';

/** Opens a Session: its workspace pane with the agent chat as the first tab. */
export function SessionScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const theme = useTheme();
  useScreenJourney('session', sessionId);
  const view = useSessionView(sessionId);
  const wide = useWideLayout(state => state.wide);
  const topBar = wide ? <TerminalTopBar paneName="" /> : <SessionTopBar sessionId={sessionId} segment="chat" />;
  useJourneyMark('session', 'data', view.data !== undefined);

  return (
    // The skeleton draws the header (beside Home, the top bar and tab strip), so the Session doesn't fade them in again.
    <SkeletonSwap
      loading={view.data === undefined && !view.isError}
      fade={false}
      skeleton={(
        <View testID="session-skeleton" style={[styles.fill, { backgroundColor: theme.colors.surface }]}>
          {topBar}
          {wide ? <PanelTabsSkeleton /> : null}
          {/* A Session opens on its agent chat. */}
          <View testID="session-chat-skeleton" accessible accessibilityLabel="Loading the Session" style={[styles.fill, styles.rows, { backgroundColor: theme.chat.background }]}>
            <ChatRowsSkeleton />
          </View>
        </View>
      )}
      style={styles.fill}
    >
      {view.data ? <TerminalScreen paneId={view.data.internalSession.id} session={view.data} /> : (
        <View testID="session-error-screen" style={[styles.fill, { backgroundColor: theme.colors.surface }]}>
          {topBar}
          <View style={[styles.fill, { backgroundColor: theme.terminal.background }]}>
            <ErrorState title="Couldn’t open the Session" error={view.error} onRetry={() => void view.refetch()} />
          </View>
        </View>
      )}
    </SkeletonSwap>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // Where the chat's rows go.
  rows: { paddingHorizontal: CHAT_LIST.side, paddingTop: CHAT_LIST.top, gap: CHAT_LIST.gap },
});
