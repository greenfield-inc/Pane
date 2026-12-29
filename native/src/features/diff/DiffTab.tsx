import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { ChangedFileSummary, DiffScope } from '@shared/types/gitDiff';
import type { EditorPanelState, ToolPanel } from '@shared/types/panels';

import { useDaemon } from '@/daemon';
import { monoFontFamily, useTheme, withAlpha } from '@/theme';
import { EmptyState, ErrorState, Icon, Skeleton, SkeletonSwap, Text } from '@/ui';

import { shareText } from '../share/share';
import { KeptList, type ListPlace } from '../tabs/KeptList';
import { TabFooter } from '../tabs/TabFooter';
import { changeBadge, DiffError, inlinePatch, parsePatch, versusLabel, type PatchRow } from './diff';
import { BRANCH_SCOPE, useChanges, useFileDiff, useFollowChanges, useRefreshChanges } from './useDiff';

// Switching tabs unmounts Diff; this keeps how each tab was left until the app closes.
const places = new Map<string, Place>();
interface Place {
  open: ReadonlySet<string>;
  /** A patch too long to draw inside the list, open whole in its own scrolling view. */
  full: string | null;
  /** Where the files stand, and the patch that fills the tab. */
  files?: ListPlace;
  patch?: ListPlace;
}
const placeOf = (panelId: string): Place => places.get(panelId) ?? { open: new Set(), full: null };
const keep = (panelId: string, change: Partial<Place>): Place => {
  const next = { ...placeOf(panelId), ...change };
  places.set(panelId, next);
  return next;
};

/** The branch's changes, read-only: each file with its counts, tapped open to its patch. */
export function DiffTab({ panel }: { panel: ToolPanel }) {
  const theme = useTheme();
  const { colors } = theme;
  const { profile } = useDaemon();
  const changes = useChanges(panel.sessionId);
  const refresh = useRefreshChanges(panel.sessionId);
  const [{ open, full: fullPath, files, patch }, setPlace] = useState(() => placeOf(panel.id));
  const toggle = (path: string) => {
    const next = new Set(placeOf(panel.id).open);
    if (!next.delete(path)) next.add(path);
    setPlace(keep(panel.id, { open: next }));
  };
  const setFullPath = (path: string | null) => setPlace(keep(panel.id, { full: path, patch: undefined }));
  const full = fullPath === null ? undefined : changes.data?.files.find(file => file.path === fullPath);

  let body: ReactNode = null;
  if (full) {
    body = (
      <>
        <Pressable
          testID="diff-full-back"
          accessibilityRole="button"
          accessibilityLabel="Back to all changes"
          onPress={() => setFullPath(null)}
          style={({ pressed }) => [styles.fileRow, styles.fullHeader, { borderBottomColor: colors.border }, pressed && { backgroundColor: colors.surfacePressed }]}
        >
          <Icon ios="chevron.left" android="arrow_back" size={14} color={colors.accentText} />
          <ChangeBadge file={full} />
          <FilePath path={full.path} />
          <Counts additions={full.additions} deletions={full.deletions} />
        </Pressable>
        <FilePatch sessionId={panel.sessionId} scope={BRANCH_SCOPE} file={full} fill={{ place: patch, onPlace: at => keep(panel.id, { patch: at }) }} />
      </>
    );
  } else if (changes.isPending) {
    // Drawn by the skeleton below.
  } else if (changes.isError) body = <ErrorState title="Couldn’t read this branch’s changes" error={changes.error} onRetry={() => void changes.refetch()} testID="diff-error" />;
  else if (changes.data.files.length === 0) body = <EmptyState testID="diff-empty" title="No changes" message={`This branch matches ${versusLabel(changes.data.resolvedBase).replace(/^vs /, '') || 'its base'}.`} />;
  else {
    const { stats } = changes.data;
    body = (
      <>
        <View style={[styles.summary, { borderBottomColor: colors.border }]}>
          <Text variant="callout" style={styles.semibold}>{stats.filesChanged} {stats.filesChanged === 1 ? 'file' : 'files'}</Text>
          <Counts additions={stats.additions} deletions={stats.deletions} />
          <Text variant="subhead" tone="muted" style={styles.versus}>{versusLabel(changes.data.resolvedBase)}</Text>
        </View>
        <KeptList
          testID="diff-list"
          place={files}
          onPlace={at => keep(panel.id, { files: at })}
          data={changes.data.files}
          keyExtractor={file => file.path}
          estimatedItemSize={48}
          extraData={open}
          refreshing={changes.isRefetching}
          onRefresh={refresh}
          renderItem={({ item }) => (
            <View style={[styles.file, { borderBottomColor: colors.border }]}>
              <Pressable
                testID={`diff-file-${item.path}`}
                accessibilityRole="button"
                accessibilityState={{ expanded: open.has(item.path) }}
                onPress={() => toggle(item.path)}
                style={({ pressed }) => [styles.fileRow, pressed && { backgroundColor: colors.surfacePressed }]}
              >
                <Icon ios={open.has(item.path) ? 'chevron.down' : 'chevron.right'} android={open.has(item.path) ? 'expand_more' : 'chevron_right'} size={12} color={colors.textMuted} />
                <ChangeBadge file={item} />
                <FilePath path={item.path} />
                <Counts additions={item.additions} deletions={item.deletions} />
              </Pressable>
              {open.has(item.path) ? <FilePatch sessionId={panel.sessionId} scope={BRANCH_SCOPE} file={item} onShowAll={() => setFullPath(item.path)} /> : null}
            </View>
          )}
        />
      </>
    );
  }
  return (
    <View testID="diff-tab" style={[styles.fill, { backgroundColor: colors.background }]}>
      <View style={styles.fill}>
        <SkeletonSwap loading={changes.isPending} skeleton={<ChangesSkeleton />} style={styles.fill}>{body}</SkeletonSwap>
      </View>
      <TabFooter left="Read-only on the phone" right={`Commit and revert on ${profile.label}`} />
    </View>
  );
}

/** The changes' footprint while they load: the summary line, then file rows. */
function ChangesSkeleton() {
  const { colors } = useTheme();
  return (
    <View testID="diff-skeleton" accessible accessibilityLabel="Loading changes">
      <View style={[styles.summary, { borderBottomColor: colors.border }]}>
        <Skeleton width={60} height={14} style={styles.boneCallout} />
        <Skeleton width={70} height={14} style={styles.boneCallout} />
        <Skeleton width={90} height={14} style={styles.versus} />
      </View>
      {[0.55, 0.7, 0.45, 0.6, 0.5].map(width => (
        <View key={width} style={[styles.file, styles.fileRow, { borderBottomColor: colors.border }]}>
          <Skeleton width={12} height={12} />
          <Skeleton width={20} height={20} />
          <View style={styles.path}><Skeleton width={`${width * 100}%`} height={14} /></View>
          <Skeleton width={44} height={14} />
        </View>
      ))}
    </View>
  );
}

/** A patch's footprint while it loads: lines of varied length, four inside the file list. */
function PatchSkeleton({ fill }: { fill?: boolean }) {
  const widths = fill ? [0.5, 0.8, 0.65, 0.9, 0.4, 0.75, 0.6, 0.85, 0.55, 0.7, 0.45, 0.8] : [0.5, 0.8, 0.65, 0.9];
  return (
    <View testID="diff-patch-skeleton" accessible accessibilityLabel="Loading the patch" style={[styles.patch, fill && styles.fill]}>
      {widths.map((width, index) => (
        <View key={index} style={styles.patchBone}><Skeleton width={`${width * 100}%`} height={12} /></View>
      ))}
    </View>
  );
}

/** An Editor tab showing one file's changes: its patch, read-only. */
export function DiffEditorTab({ panel }: { panel: ToolPanel }) {
  const { colors } = useTheme();
  const { profile } = useDaemon();
  const state = panel.state.customState as EditorPanelState;
  const scope: DiffScope = state.diff?.scope ?? BRANCH_SCOPE;
  const [{ patch }] = useState(() => placeOf(panel.id));
  useFollowChanges(panel.sessionId);
  return (
    <View testID="diff-editor-tab" style={[styles.fill, { backgroundColor: colors.background }]}>
      <View style={styles.fill}>
        <FilePatch sessionId={panel.sessionId} scope={scope} file={{ path: state.filePath, previousPath: state.diff?.previousPath }} fill={{ place: patch, onPlace: at => keep(panel.id, { patch: at }) }} />
      </View>
      <TabFooter left="Read-only on the phone" right={`Commit and revert on ${profile.label}`} />
    </View>
  );
}

interface PatchFill { place: ListPlace | undefined; onPlace: (place: ListPlace) => void }

function FilePatch({ sessionId, scope, file, fill, onShowAll }: {
  sessionId: string;
  scope: DiffScope;
  file: Pick<ChangedFileSummary, 'path' | 'previousPath'>;
  /** Fills the tab and scrolls on its own from its place, instead of sitting inside the file list. */
  fill?: PatchFill;
  /** Inside the file list: opens a patch too long to draw there in its own view. */
  onShowAll?: () => void;
}) {
  const diff = useFileDiff(sessionId, scope, file.previousPath ? { path: file.path, previousPath: file.previousPath } : { path: file.path });
  return (
    <SkeletonSwap loading={diff.isPending} skeleton={<PatchSkeleton fill={fill !== undefined} />} style={fill ? styles.fill : undefined}>
      {diff.isPending ? null : <PatchBody path={file.path} diff={diff} fill={fill} onShowAll={onShowAll} />}
    </SkeletonSwap>
  );
}

function PatchBody({ path, diff, fill, onShowAll }: { path: string; diff: Exclude<ReturnType<typeof useFileDiff>, { isPending: true }>; fill?: PatchFill; onShowAll?: () => void }) {
  const { colors } = useTheme();
  if (diff.isError) {
    const tooLarge = diff.error instanceof DiffError && diff.error.code === 'diff-too-large';
    return (
      <View testID="diff-patch-error" style={[styles.patchState, fill && styles.center]}>
        <Text variant="subhead" tone="secondary" style={styles.centerText}>
          {tooLarge ? 'This patch is too large for the phone. Open it on the computer.' : diff.error.message}
        </Text>
      </View>
    );
  }
  if (diff.data.status === 'no-longer-changed') {
    return <View style={[styles.patchState, fill && styles.center]}><Text variant="subhead" tone="secondary">This file no longer has changes.</Text></View>;
  }
  const rows = parsePatch(diff.data.patch);
  if (rows.length === 0) {
    return <View style={[styles.patchState, fill && styles.center]}><Text variant="subhead" tone="secondary">No text changes (a binary file, or only its mode changed).</Text></View>;
  }
  // The patch as text, for a review comment, a chat or a note.
  const { patch } = diff.data;
  const share = (
    <Pressable
      testID="diff-patch-share"
      accessibilityRole="button"
      accessibilityLabel={`Share the patch of ${path}`}
      onPress={() => shareText({ title: path, text: patch })}
      style={({ pressed }) => [styles.patchShare, { opacity: pressed ? 0.6 : 1 }]}
    >
      <Icon ios="square.and.arrow.up" android="share" size={14} color={colors.accentText} />
      <Text variant="subhead" style={{ color: colors.accentText }}>Share patch</Text>
    </Pressable>
  );
  if (fill) {
    return (
      <KeptList
        testID="diff-patch"
        place={fill.place}
        onPlace={fill.onPlace}
        data={rows}
        // By file too: an Editor tab can show another one, whose place this is not.
        keyExtractor={(_row, index) => `${path}:${index}`}
        estimatedItemSize={20}
        recycleItems
        renderItem={({ item }) => <PatchLine row={item} />}
        ListFooterComponent={share}
      />
    );
  }
  const inline = inlinePatch(rows);
  return (
    <View testID="diff-patch" style={styles.patch}>
      {inline.rows.map((row, index) => <PatchLine key={index} row={row} />)}
      {inline.hidden > 0 ? (
        <Pressable testID="diff-patch-more" accessibilityRole="button" onPress={onShowAll} style={styles.patchState}>
          <Text variant="subhead" style={{ color: colors.accentText }}>{`${inline.hidden.toLocaleString()} more lines · Show the whole patch`}</Text>
        </Pressable>
      ) : null}
      {share}
    </View>
  );
}

function PatchLine({ row }: { row: PatchRow }) {
  const { colors } = useTheme();
  const background = row.kind === 'added' ? withAlpha(colors.success, 0.14)
    : row.kind === 'removed' ? withAlpha(colors.danger, 0.12)
      : row.kind === 'hunk' ? colors.surfaceRaised : 'transparent';
  const color = row.kind === 'removed' ? colors.danger : row.kind === 'hunk' || row.kind === 'note' ? colors.textMuted : colors.text;
  return <Text selectable style={[styles.mono, styles.patchLine, { backgroundColor: background, color }]}>{row.text || ' '}</Text>;
}

/** The change's letter in a tinted box: M amber, A green, D red. */
export function ChangeBadge({ file }: { file: Pick<ChangedFileSummary, 'kind'> }) {
  const theme = useTheme();
  const tone = file.kind === 'added' ? theme.colors.success : file.kind === 'deleted' ? theme.colors.danger : theme.colors.warning;
  return (
    <View style={[styles.badge, { borderRadius: theme.radius.sm, backgroundColor: withAlpha(tone, 0.15) }]}>
      <Text style={[styles.mono, styles.badgeText, { color: tone }]}>{changeBadge(file.kind)}</Text>
    </View>
  );
}

function FilePath({ path }: { path: string }) {
  const slash = path.lastIndexOf('/');
  return (
    <Text variant="subhead" numberOfLines={1} ellipsizeMode="head" style={styles.path}>
      {slash >= 0 ? <Text variant="subhead" tone="muted">{path.slice(0, slash + 1)}</Text> : null}
      {path.slice(slash + 1)}
    </Text>
  );
}

function Counts({ additions, deletions }: { additions: number | null; deletions: number | null }) {
  const { colors } = useTheme();
  return (
    <View style={styles.counts}>
      {additions ? <Text variant="callout" style={{ color: colors.success }}>+{additions}</Text> : null}
      {deletions ? <Text variant="callout" style={{ color: colors.danger }}>−{deletions}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  centerText: { textAlign: 'center' },
  semibold: { fontWeight: '600' },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1 },
  versus: { marginLeft: 'auto' },
  file: { borderBottomWidth: StyleSheet.hairlineWidth },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, minHeight: 48 },
  fullHeader: { borderBottomWidth: 1 },
  path: { flex: 1 },
  counts: { flexDirection: 'row', gap: 8 },
  badge: { width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 12, fontWeight: '700' },
  mono: { fontFamily: monoFontFamily },
  patch: { paddingBottom: 4 },
  patchLine: { fontSize: 13, lineHeight: 20, paddingHorizontal: 10 },
  patchState: { padding: 16 },
  patchShare: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 16 },
  // A patch line is 20 pt; the summary's callout text 20.
  patchBone: { height: 20, justifyContent: 'center', paddingHorizontal: 10 },
  boneCallout: { marginVertical: 3 },
});
