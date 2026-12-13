import { useState, type ReactNode } from 'react';
import { Platform } from 'react-native';

import type { AutopilotDocument } from '@shared/types/autopilot';
import { documentFileName, documentFileType } from '@shared/utils/documentFile';

import { invokeChannel, useDaemon } from '@/daemon';
import { StateScreen } from '@/features/tabs/StateScreen';
import { useTheme } from '@/theme';
import { Button, Icon, toastFailure } from '@/ui';

import { handOverFile } from './fileCopy';
import { fileCardLine, handOverTitle, tooBigMessage } from './fileDoc';

/**
 * Share (iPhone, iPad) or Save a copy (Android) for a linked file. `data` is the file when the
 * phone already has it (a PDF it is showing); otherwise the bytes are read from the computer on
 * the tap. `onNote` gets one line to show: the copy was saved, or the file is too big to send.
 */
export function HandOverButton({ path, data, compact, onNote }: { path: string; data?: string; compact?: boolean; onNote: (note: string) => void }) {
  const { client, profile } = useDaemon();
  const { colors } = useTheme();
  const [busy, setBusy] = useState(false);
  const name = documentFileName(path);
  const title = handOverTitle(Platform.OS);
  const handOver = async () => {
    setBusy(true);
    try {
      let bytes = data;
      if (bytes === undefined) {
        const read = await invokeChannel<AutopilotDocument>(client, 'autopilot:read-doc', [path, { inline: true, bytes: true }]);
        if (read.kind === 'missing') return onNote(read.message);
        if (read.kind !== 'file' && read.kind !== 'pdf') return onNote(`${name} changed on ${profile.label}. Open it again.`);
        if (read.data === undefined) return onNote(tooBigMessage(read.size, profile.label));
        bytes = read.data;
      }
      const done = await handOverFile({ name, mime: documentFileType(path).mime, data: bytes });
      if (done && Platform.OS === 'android') onNote(`Saved a copy of ${name}.`);
    } catch (error) {
      toastFailure(Platform.OS === 'android' ? `Couldn’t save a copy of ${name}` : `Couldn’t share ${name}`, error);
    } finally {
      setBusy(false);
    }
  };
  const symbol = Platform.OS === 'android'
    ? <Icon ios="square.and.arrow.down" android="download" size={18} color={compact ? colors.accent : colors.text} />
    : <Icon ios="square.and.arrow.up" android="share" size={18} color={compact ? colors.accent : colors.text} />;
  return <Button testID="file-doc-hand-over" title={title} variant={compact ? 'plain' : 'secondary'} icon={symbol} loading={busy} onPress={() => void handOver()} />;
}

/**
 * A linked file the phone doesn't draw (an archive, a Word document, a PDF it can't show): its
 * name, type and size, one line when there is something to say, and a way to take it elsewhere.
 * Never its bytes as text.
 */
export function FileCard({ path, size, data, note, canHandOver = true, testID = 'autopilot-doc-file' }: {
  path: string;
  size: number;
  /** The file itself, when the phone already has it. */
  data?: string;
  /** Why it isn't shown, when that needs saying. */
  note?: string;
  /** False when the computer won't send the file (it is over the limit). */
  canHandOver?: boolean;
  testID?: string;
}) {
  const [said, setSaid] = useState<string | null>(null);
  const line = fileCardLine(path, size);
  const shownNote = said ?? note;
  let actions: ReactNode;
  if (canHandOver) actions = <HandOverButton path={path} data={data} onNote={setSaid} />;
  return (
    <StateScreen
      testID={testID}
      icon={documentFileType(path).mime === 'application/pdf' ? { ios: 'doc.richtext', android: 'picture_as_pdf' } : { ios: 'doc', android: 'draft' }}
      title={documentFileName(path)}
      message={shownNote ? `${line}\n${shownNote}` : line}
      actions={actions}
    />
  );
}
