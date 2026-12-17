import { LegendList } from '@legendapp/list/react-native';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { SessionFile } from '@shared/types/sessionFiles';

import { useDaemon } from '@/daemon';
import { BesideColumn, ScrollRest, useFolded, useScrolledBy, useSidebarInset } from '@/features/layout/BesideColumn';
import { STRIP_CLEARANCE } from '@/features/layout/statusColumn';
import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { Focusable } from '../controller/Focusable';
import { Empty, OfflineNote, useClock } from '../home/HomeNotes';
import { useConnectionPresence } from '../hosts/useConnectionPresence';
import { RowTouch } from '../panes/RowTouch';
import { FileRowCard, FileTile } from './FileTiles';
import { useFilesView } from './filesViewPreference';
import { useReadFilesAgain, useReadOnOpen, useReadPicturesAgain, useSessionFiles } from './hooks';
import { openFileViewer } from './openFile';
import { fileFacts, fileKey, fileRows, gridColumns, type FileRow } from './sessionFiles';

const LIST_PICTURE = { width: 46, height: 46 };

/** A Session's Files: every page, picture, pull request and other file Pane recorded for it, as a grid or a list. It shows only once there is a list (`hidden`). */
export function SessionFilesTab({ sessionId }: { sessionId: string }) {
  const { profile } = useDaemon();
  const { live } = useConnectionPresence();
  const { files } = useSessionFiles(sessionId);
  // On the folded Duo the list runs under the status column: rows beside it step aside, the last clears its buttons.
  const folded = useFolded();
  const rest = useScrolledBy();
  const readAgain = useReadFilesAgain(sessionId);
  const readPictures = useReadPicturesAgain();
  useReadOnOpen(sessionId);
  const now = useClock();
  const view = useFilesView(state => state.view);
  const [width, setWidth] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    readPictures();
    void readAgain().then(() => setRefreshing(false));
  };
  const rows = fileRows(files, view, gridColumns(width));
  const open = (file: SessionFile) => openFileViewer({ sessionId }, file);

  return (
    <View testID="session-files" style={styles.fill} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      {files.length === 0 ? (
        <Empty testID="session-files-empty" icon={{ ios: 'folder', android: 'folder' }} title="No files yet" message="Pages, mock-ups, screenshots and pull requests from this Session collect here." />
      ) : (
        <ScrollRest scrolledBy={rest.scrolledBy} epoch={rest.epoch}>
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
          contentContainerStyle={[styles.content, folded ? { paddingBottom: STRIP_CLEARANCE } : null]}
          ListHeaderComponent={live ? null : <OfflineNote testID="session-files-offline-note" title={`${profile.label} is offline.`} text="These are the files it last listed. Opening one needs it back online." />}
          onScroll={event => rest.onOffset(event.nativeEvent.contentOffset.y)}
          renderItem={({ item }) => <BesideColumn><Row row={item} now={now} onOpen={open} /></BesideColumn>}
        />
        </ScrollRest>
      )}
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
});
