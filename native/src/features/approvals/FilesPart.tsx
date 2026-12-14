import { StyleSheet, View } from 'react-native';

import type { NotifyItem, NotifyLink } from '@shared/types/notify';

import { useDaemon } from '@/daemon';
import { Empty, useClock } from '@/features/home/HomeNotes';
import { FileTile, Tile } from '@/features/sessionFiles/FileTiles';
import { approvalFile } from '@/features/sessionFiles/sessionFiles';

import { linkKind } from './approvalLinks';
import { linkIcon } from './approvals';

const COLUMNS = 2;

/** The files, pages, tabs and other approvals the asker attached, as a grid. */
export function FilesPart({ item, onOpen }: { item: NotifyItem; onOpen: (link: NotifyLink) => void }) {
  const { profile } = useDaemon();
  const now = useClock();
  const links = item.links ?? [];
  if (links.length === 0) return <Empty testID="approval-files-empty" icon={{ ios: 'doc.text', android: 'description' }} title="No files" message="Nothing is attached to this approval." />;
  const lines = Array.from({ length: Math.ceil(links.length / COLUMNS) }, (_, line) => line * COLUMNS);
  return (
    <View testID="approval-files" style={styles.grid}>
      {lines.map(from => (
        <View key={from} style={styles.line}>
          {links.slice(from, from + COLUMNS).map((link, index) => {
            const testID = `approval-link-${from + index}`;
            const file = approvalFile(item, link, profile.label);
            return file
              ? <FileTile key={testID} testID={testID} file={file} now={now} onPress={() => onOpen(link)} />
              : <Tile key={testID} testID={testID} icon={linkIcon(link)} title={link.label} facts={{ lead: linkKind(link) }} label={`${link.label}, ${linkKind(link)}`} onPress={() => onOpen(link)} />;
          })}
          {links.length - from < COLUMNS ? <View style={styles.rest} /> : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { paddingHorizontal: 16, paddingTop: 14, gap: 14 },
  line: { flexDirection: 'row', gap: 12 },
  rest: { flex: 1 },
});
