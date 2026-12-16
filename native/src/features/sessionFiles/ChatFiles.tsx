import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import type { SessionFile } from '@shared/types/sessionFiles';

import { Text } from '@/ui';

import { useClock } from '../home/HomeNotes';
import { rowTime } from '../home/homeSessions';
import { RowTouch } from '../panes/RowTouch';
import { sessionFilesTabId } from '../terminal/panels';
import { FileRowCard } from './FileTiles';
import { openFileViewer } from './openFile';
import { fileKey, fileWords } from './sessionFiles';

const PICTURE = { width: 62, height: 48 };

/** The files a turn added, as cards in the chat, and the way to the rest in the Files tab. */
export function ChatFiles({ sessionId, files, more }: { sessionId: string; files: readonly SessionFile[]; more: number }) {
  const now = useClock();
  return (
    <RowTouch style={styles.cards}>
      {files.map(file => (
        <FileRowCard
          key={fileKey(file)}
          testID={`chat-file-${fileKey(file)}`}
          file={file}
          facts={{ lead: fileWords(file), time: rowTime(file.addedAt ?? now, now) }}
          picture={PICTURE}
          onPress={() => openFileViewer({ sessionId }, file)}
          style={styles.card}
        />
      ))}
      {more > 0 ? (
        <Pressable testID="chat-more-files" accessibilityRole="button" hitSlop={8} onPress={() => router.setParams({ panelId: sessionFilesTabId(sessionId) })}>
          <Text variant="subhead" tone="accent">{`${more} more ${more === 1 ? 'file' : 'files'} in Files`}</Text>
        </Pressable>
      ) : null}
    </RowTouch>
  );
}

const styles = StyleSheet.create({
  cards: { gap: 10 },
  card: { borderWidth: StyleSheet.hairlineWidth * 2, borderRadius: 16, paddingHorizontal: 9, paddingVertical: 8, paddingRight: 14 },
});
