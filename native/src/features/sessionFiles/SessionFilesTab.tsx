import { LegendList } from '@legendapp/list/react-native';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { SessionFile } from '@shared/types/sessionFiles';

import { useDaemon } from '@/daemon';
import { useTheme } from '@/theme';
import { ErrorState, Icon, Skeleton, SkeletonSwap, Text } from '@/ui';

import { Focusable } from '../controller/Focusable';
import { Empty, OfflineNote, useClock } from '../home/HomeNotes';
import { useConnectionPresence } from '../hosts/useConnectionPresence';
import { RowTouch } from '../panes/RowTouch';
import { FileRowCard, FileTile } from './FileTiles';
import { useFilesView } from './filesViewPreference';
import { useReadFilesAgain, useReadOnOpen, useSessionFiles } from './hooks';
import { openFileViewer } from './openFile';
import { fileFacts, fileKey, fileRows, gridColumns, type FileRow, type FilesView } from './sessionFiles';

const LIST_PICTURE = { width: 46, height: 46 };

/** A Session's Files: every page, picture, pull request and other file Pane recorded for it, as a grid or a list. */
export function SessionFilesTab({ sessionId }: { sessionId: string }) {
  const { profile } = useDaemon();
  const { live } = useConnectionPresence();
  const { data, files, isPending, isError, error } = useSessionFiles(sessionId);
  const readAgain = useReadFilesAgain(sessionId);
  useReadOnOpen(sessionId);
  const now = useClock();
  const view = useFilesView(state => state.view);
  const [width, setWidth] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void readAgain().then(() => setRefreshing(false));
  };
  const rows = fileRows(files, view, gridColumns(width));
  const open = (file: SessionFile) => openFileViewer({ sessionId }, file);

  let empty = null;
  if (!data && !live) {
    empty = <Empty testID="session-files-offline" icon={{ ios: 'desktopcomputer', android: 'desktop_windows' }} title={`${profile.label} is offline`} message="This Session’s files show here once it’s back online." />;
  } else if (!data && isError) {
    empty = <ErrorState testID="session-files-error" title="Couldn’t read the files" error={error} onRetry={() => void readAgain()} />;
  } else if (files.length === 0) {
    empty = <Empty testID="session-files-empty" icon={{ ios: 'folder', android: 'folder' }} title="No files yet" message="Pages, mock-ups, screenshots and pull requests from this Session collect here." />;
  }
  return (
    <View testID="session-files" style={styles.fill} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <SkeletonSwap loading={!data && isPending && live} skeleton={<FilesSkeleton view={view} />} style={styles.fill}>
        {empty ?? (
          <LegendList
            testID="session-files-list"
            data={rows}
            keyExtractor={row => row.key}
            getItemType={row => row.kind}
            estimatedItemSize={view === 'grid' ? 190 : 70}
            recycleItems={false}
            extraData={now}
            refreshing={refreshing}
            onRefresh={refresh}
            style={styles.fill}
            contentContainerStyle={styles.content}
            ListHeaderComponent={live ? null : <OfflineNote testID="session-files-offline-note" title={`${profile.label} is offline.`} text="These are the files it last listed. Opening one needs it back online." />}
            renderItem={({ item }) => <Row row={item} now={now} onOpen={open} />}
          />
        )}
      </SkeletonSwap>
    </View>
  );
}

function Row({ row, now, onOpen }: { row: FileRow; now: number; onOpen: (file: SessionFile) => void }) {
  const { colors } = useTheme();
  if (row.kind === 'label') {
    return (
      <View style={[styles.label, row.first && styles.firstLabel]}>
        <View accessible accessibilityRole="header" accessibilityLabel={`${row.title}, ${row.count}`} style={styles.labelWords}>
          <Text variant="callout" tone="secondary" style={styles.bold}>{row.title}</Text>
          <Text variant="rowDetail" tone="muted">{row.count}</Text>
        </View>
        {row.first ? <ViewToggle /> : null}
      </View>
    );
  }
  if (row.kind === 'card') {
    return (
      <RowTouch style={styles.side}>
        <FileRowCard
          testID={`session-file-${fileKey(row.file)}`}
          file={row.file}
          facts={fileFacts(row.file, now)}
          picture={LIST_PICTURE}
          onPress={() => onOpen(row.file)}
          // One card per section: its rows share their edges.
          style={[styles.listRow, row.first ? styles.listFirst : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }, row.last && styles.listLast]}
        />
      </RowTouch>
    );
  }
  return (
    <RowTouch style={[styles.side, styles.tiles]}>
      {row.files.map(file => <FileTile key={fileKey(file)} testID={`session-file-${fileKey(file)}`} file={file} now={now} onPress={() => onOpen(file)} />)}
      {Array.from({ length: row.columns - row.files.length }, (_, index) => <View key={index} style={styles.fill} />)}
    </RowTouch>
  );
}

const VIEWS = [
  { id: 'grid', label: 'Grid', ios: 'square.grid.2x2', android: 'grid_view' },
  { id: 'list', label: 'List', ios: 'list.bullet', android: 'format_list_bulleted' },
] as const;

function ViewToggle() {
  const { colors } = useTheme();
  const { view, setView } = useFilesView();
  return (
    <View accessibilityRole="tablist" style={[styles.toggle, { backgroundColor: colors.skeleton }]}>
      {VIEWS.map(({ id, label, ios, android }) => {
        const press = () => {
          if (id === view) return;
          void Haptics.selectionAsync();
          setView(id);
        };
        return (
          <Focusable key={id} onActivate={press}>
            <Pressable testID={`session-files-${id}`} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: id === view }} hitSlop={{ top: 7, bottom: 7 }} onPress={press} style={[styles.toggleButton, id === view && { backgroundColor: colors.card }]}>
              <Icon ios={ios} android={android} size={17} color={id === view ? colors.text : colors.textSecondary} />
            </Pressable>
          </Focusable>
        );
      })}
    </View>
  );
}

/** Two tiles a line, or rows, where the files will be. */
function FilesSkeleton({ view }: { view: FilesView }) {
  return (
    <View testID="session-files-skeleton" accessible accessibilityLabel="Loading files" style={[styles.side, styles.bones]}>
      <Skeleton width="35%" height={16} />
      {[0, 1, 2].map(line => (view === 'list' ? <Skeleton key={line} height={70} radius={16} /> : (
        <View key={line} style={styles.boneTiles}>{[0, 1].map(tile => <View key={tile} style={[styles.fill, styles.boneTile]}><Skeleton height={128} radius={16} /><Skeleton width="70%" height={14} /></View>)}</View>
      )))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  side: { marginHorizontal: 16 },
  content: { paddingTop: 10, paddingBottom: 24 },
  bold: { fontWeight: '600' },
  label: { flexDirection: 'row', alignItems: 'center', minHeight: 34, paddingHorizontal: 16, marginTop: 8, marginBottom: 8 },
  firstLabel: { marginTop: 0 },
  labelWords: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5 },
  toggle: { flexDirection: 'row', padding: 2, borderRadius: 17 },
  toggleButton: { width: 40, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  tiles: { flexDirection: 'row', gap: 12, paddingBottom: 14 },
  listRow: { borderLeftWidth: StyleSheet.hairlineWidth * 2, borderRightWidth: StyleSheet.hairlineWidth * 2 },
  listFirst: { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  listLast: { borderBottomWidth: StyleSheet.hairlineWidth * 2, borderBottomLeftRadius: 16, borderBottomRightRadius: 16 },
  bones: { gap: 14, paddingTop: 18 },
  boneTiles: { flexDirection: 'row', gap: 12 },
  boneTile: { gap: 8 },
});
