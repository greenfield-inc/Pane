import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import type { ChangedFileSummary } from '@shared/types/gitDiff';
import type { ToolPanel } from '@shared/types/panels';

import { useTheme } from '@/theme';
import { EmptyState, ErrorState, Icon, Skeleton, SkeletonSwap, Text } from '@/ui';

import { ChangeBadge } from '../diff/DiffTab';
import { useChanges } from '../diff/useDiff';
import { KeptList, type ListPlace } from '../tabs/KeptList';
import { FileViewer } from './FileViewer';
import { folderRows, formatSize, parentOf, pathCrumbs, type FileEntry, type FolderRow } from './files';
import { useFileSearch, useFolder } from './useFiles';

/** How long typing pauses before Explorer searches the worktree. */
const SEARCH_DELAY_MS = 250;

// Switching tabs unmounts Explorer; this keeps each tab's folder, search and open file until the app closes.
const places = new Map<string, Place>();
interface Place {
  folder: string;
  file: FileEntry | null;
  /** What the search box holds. */
  query: string;
  /** Where the folder or the search's results stand. */
  list?: ListPlace;
}
const placeOf = (panelId: string): Place => places.get(panelId) ?? { folder: '', file: null, query: '' };

/**
 * The worktree, one folder at a time: a path bar back up, a search box, then folders and files.
 * A file opens in the read-only viewer, with a row back to its folder, or to the search it came from.
 */
export function ExplorerTab({ panel, rootName }: { panel: ToolPanel; rootName: string }) {
  const [place, setPlace] = useState(() => placeOf(panel.id));
  const go = (change: Partial<Place>) => {
    const next = { ...placeOf(panel.id), ...change };
    places.set(panel.id, next);
    setPlace(next);
  };
  const searching = place.query.trim().length > 0;
  if (place.file) {
    const folderName = place.folder.split('/').pop() || rootName;
    return (
      <FileViewer
        key={place.file.path}
        sessionId={panel.sessionId}
        path={place.file.path}
        size={place.file.size}
        back={{ label: searching ? 'Search results' : folderName, onPress: () => go({ file: null }) }}
      />
    );
  }
  return (
    <FolderView
      sessionId={panel.sessionId}
      rootName={rootName}
      place={place}
      onSearch={query => go({ query, list: undefined })}
      onScroll={list => places.set(panel.id, { ...placeOf(panel.id), list })}
      onOpenFolder={folder => go({ folder, list: undefined })}
      // Back from a search's result is the search. A changed file listed at the top has a folder of its own to go back to.
      onOpenFile={file => go(searching || parentOf(file.path) === place.folder ? { file } : { file, folder: parentOf(file.path), list: undefined })}
    />
  );
}

function FolderView({ sessionId, rootName, place: { folder, query, list: left }, onSearch, onScroll, onOpenFolder, onOpenFile }: {
  sessionId: string;
  rootName: string;
  place: Place;
  onSearch: (query: string) => void;
  onScroll: (list: ListPlace) => void;
  onOpenFolder: (path: string) => void;
  onOpenFile: (file: FileEntry) => void;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const [pattern, setPattern] = useState(() => query.trim());
  useEffect(() => {
    const timer = setTimeout(() => setPattern(query.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const entries = useFolder(sessionId, folder);
  // The branch's changes: listed first at the top, and marked on their rows. An older computer or a
  // failed read just leaves them out.
  const changes = useChanges(sessionId);
  const changedFiles = changes.data?.files ?? [];
  const changed = new Map(changedFiles.map(file => [file.path, file]));
  const search = useFileSearch(sessionId, pattern);
  const searching = pattern.length > 0;
  const list = searching ? search : entries;
  // The changes stand above the folder's rows, so a list that opens at a place in them waits until they are read.
  const loading = list.isPending || (left !== undefined && changes.isLoading);
  const rows = list.data ? folderRows(list.data, changedFiles, { atTop: folder === '', searching }) : [];
  const crumbs = pathCrumbs(rootName, folder);

  const open = (entry: FileEntry) => {
    if (!entry.isDirectory) return onOpenFile(entry);
    onSearch('');
    setPattern('');
    onOpenFolder(entry.path);
  };

  return (
    <View testID="explorer-tab" style={[styles.fill, { backgroundColor: colors.background }]}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.crumbBar} contentContainerStyle={styles.crumbs} accessibilityRole="toolbar">
        {crumbs.map((crumb, index) => {
          const last = index === crumbs.length - 1;
          return (
            <View key={crumb.path} style={styles.crumb}>
              {index > 0 ? <Icon ios="chevron.right" android="chevron_right" size={11} color={colors.textMuted} /> : null}
              <Pressable
                testID={`explorer-crumb-${crumb.path || 'root'}`}
                accessibilityRole="button"
                accessibilityState={{ disabled: last }}
                disabled={last}
                hitSlop={6}
                onPress={() => onOpenFolder(crumb.path)}
              >
                <Text variant="subhead" tone={last ? 'primary' : 'secondary'} style={last ? styles.semibold : undefined}>{crumb.name}</Text>
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
      <View style={[styles.search, { borderRadius: theme.radius.lg, backgroundColor: colors.surfaceRaised }]}>
        <Icon ios="magnifyingglass" android="search" size={16} color={colors.textMuted} />
        <TextInput
          testID="explorer-search"
          accessibilityLabel="Search files"
          placeholder="Search files"
          placeholderTextColor={colors.textMuted}
          value={query}
          onChangeText={onSearch}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          clearButtonMode="while-editing"
          style={[theme.typography.body, styles.searchInput, { color: colors.text }]}
        />
      </View>
      <SkeletonSwap loading={loading} skeleton={<FolderSkeleton />} style={styles.fill}>
        {loading || list.isPending ? null : list.isError ? (
          <ErrorState title={searching ? 'Search didn’t finish' : 'Couldn’t open this folder'} error={list.error} onRetry={() => void list.refetch()} testID="explorer-error" />
        ) : rows.length === 0 ? (
          <EmptyState testID="explorer-empty" title={searching ? 'No matches' : 'Empty folder'} message={searching ? `No file name in ${rootName} contains “${pattern}”.` : undefined} />
        ) : (
          <KeptList
            // Another folder or search is another list, and opens at its top.
            key={`${folder}\n${pattern}`}
            testID="explorer-list"
            place={left}
            onPlace={onScroll}
            data={rows}
            keyExtractor={rowKey}
            getItemType={row => row.kind}
            estimatedItemSize={46}
            recycleItems
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            refreshing={list.isRefetching}
            onRefresh={() => void list.refetch()}
            renderItem={({ item }) => item.kind === 'label' ? <SectionLabel text={item.text} />
              : item.kind === 'changed' ? <ChangedRow file={item.file} onPress={() => open({ name: item.file.path.split('/').pop() ?? item.file.path, path: item.file.path, isDirectory: false })} />
              : <EntryRow entry={item.entry} change={changed.get(item.entry.path)} showFolder={searching} onPress={() => open(item.entry)} />}
          />
        )}
      </SkeletonSwap>
    </View>
  );
}

/** A folder's footprint while it loads: rows with an icon and a name. */
function FolderSkeleton() {
  const { colors } = useTheme();
  return (
    <View testID="explorer-skeleton" accessible accessibilityLabel="Loading files">
      {[0.35, 0.5, 0.3, 0.55, 0.4, 0.45].map(width => (
        <View key={width} style={styles.row}>
          <Skeleton width={20} height={20} />
          <View style={[styles.rowBody, { borderBottomColor: colors.border }]}>
            <Skeleton width={`${width * 100}%`} height={16} />
          </View>
        </View>
      ))}
    </View>
  );
}

function rowKey(row: FolderRow): string {
  if (row.kind === 'label') return `label:${row.text}`;
  return row.kind === 'changed' ? `changed:${row.file.path}` : row.entry.path;
}

function SectionLabel({ text }: { text: string }) {
  return <Text variant="caption" tone="muted" style={styles.section}>{text.toUpperCase()}</Text>;
}

function ChangedRow({ file, onPress }: { file: ChangedFileSummary; onPress: () => void }) {
  const { colors } = useTheme();
  const name = file.path.split('/').pop() ?? file.path;
  const deleted = file.kind === 'deleted';
  return (
    <Pressable
      testID={`explorer-changed-${file.path}`}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${file.kind}`}
      accessibilityState={{ disabled: deleted }}
      disabled={deleted}
      onPress={onPress}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.surfacePressed : 'transparent' }]}
    >
      <ChangeBadge file={file} />
      <View style={[styles.rowBody, { borderBottomColor: colors.border }]}>
        <Text variant="body" numberOfLines={1} style={[styles.name, deleted && { color: colors.textMuted }]}>{name}</Text>
        <Text variant="footnote" tone="muted" numberOfLines={1} style={styles.detail}>{parentOf(file.path)}</Text>
      </View>
    </Pressable>
  );
}

function EntryRow({ entry, change, showFolder, onPress }: { entry: FileEntry; change?: ChangedFileSummary; showFolder: boolean; onPress: () => void }) {
  const theme = useTheme();
  const { colors } = theme;
  const icon = entry.isDirectory
    ? { ios: 'folder', android: 'folder' } as const
    : /\.(md|markdown)$/i.test(entry.name) ? { ios: 'doc.richtext', android: 'article' } as const : { ios: 'doc.text', android: 'description' } as const;
  const folder = parentOf(entry.path);
  return (
    <Pressable
      testID={`explorer-row-${entry.path}`}
      accessibilityRole="button"
      accessibilityLabel={`${entry.name}, ${entry.isDirectory ? 'folder' : 'file'}`}
      onPress={onPress}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.surfacePressed : 'transparent' }]}
    >
      <Icon ios={icon.ios} android={icon.android} size={20} color={entry.isDirectory ? colors.accent : colors.textSecondary} />
      <View style={[styles.rowBody, { borderBottomColor: colors.border }]}>
        <Text variant="body" numberOfLines={1} style={styles.name}>{entry.name}</Text>
        {showFolder && folder ? <Text variant="footnote" tone="muted" numberOfLines={1} style={styles.detail}>{folder}</Text> : null}
        {change ? <ChangeBadge file={change} /> : null}
        {!showFolder && entry.size !== undefined ? <Text variant="footnote" tone="muted">{formatSize(entry.size)}</Text> : null}
        {entry.isDirectory ? <Icon ios="chevron.right" android="chevron_right" size={13} color={colors.textMuted} /> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  semibold: { fontWeight: '600' },
  crumbBar: { flexGrow: 0 },
  crumbs: { alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 },
  crumb: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 12, marginBottom: 6, paddingHorizontal: 12, height: 40 },
  searchInput: { flex: 1, padding: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 16, minHeight: 46 },
  rowBody: { flex: 1, minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10, paddingRight: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  name: { flex: 1 },
  section: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6, letterSpacing: 0.4 },
  detail: { flexShrink: 1, maxWidth: '45%' },
});
