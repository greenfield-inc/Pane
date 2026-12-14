import { useState, type ReactNode } from 'react';
import { Platform } from 'react-native';

import { documentFileName, documentFileType } from '@shared/utils/documentFile';

import { StateScreen } from '@/features/tabs/StateScreen';
import { useTheme } from '@/theme';
import { Button, Icon, toastFailure } from '@/ui';

import { handOverFile } from './fileCopy';
import { docCopy, fileCardLine, handOverTitle } from './fileDoc';
import { useDocMachine, useReadDocBytes, type DocSource } from './useDoc';

/** Hands a file on from any screen that shows it: `handOver` runs it, `onNote` gets what the person should know after. */
export function useHandOver(source: DocSource, onNote: (note: string) => void, data?: string) {
  const machine = useDocMachine(source);
  const readBytes = useReadDocBytes();
  const [busy, setBusy] = useState(false);
  const name = documentFileName(source.path);
  const handOver = async () => {
    setBusy(true);
    try {
      const copy = data === undefined ? docCopy(await readBytes(source), machine.label) : { data, mime: documentFileType(source.path).mime };
      if ('problem' in copy) onNote(copy.problem);
      else if (await handOverFile({ name, ...copy }) && Platform.OS === 'android') onNote(`Saved a copy of ${name}.`);
    } catch (error) {
      toastFailure(Platform.OS === 'android' ? `Couldn’t save a copy of ${name}` : `Couldn’t share ${name}`, error);
    }
    setBusy(false);
  };
  return { handOver, busy };
}

/**
 * Share (iPhone, iPad) or Save a copy (Android) for a linked file. `data` is the file when the
 * phone already has it (a PDF it is showing); otherwise the bytes are read from the computer on
 * the tap. `onNote` gets one line to show: the copy was saved, or the file is too big to send.
 */
export function HandOverButton({ source, data, compact, onNote }: { source: DocSource; data?: string; compact?: boolean; onNote: (note: string) => void }) {
  const { handOver, busy } = useHandOver(source, onNote, data);
  const { colors } = useTheme();
  const title = handOverTitle(Platform.OS);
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
export function FileCard({ source, size, data, note, canHandOver = true, testID = 'autopilot-doc-file' }: {
  source: DocSource;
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
  const { path } = source;
  const line = fileCardLine(path, size);
  const shownNote = said ?? note;
  let actions: ReactNode;
  if (canHandOver) actions = <HandOverButton source={source} data={data} onNote={setSaid} />;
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
