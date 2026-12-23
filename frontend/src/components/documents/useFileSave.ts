import { useCallback, useMemo, useRef, useState } from 'react';
import { canShareFile, downloadFile, fileFromBase64, readFailedLine, shareFile, tooBigToSendLine } from './documentFiles';

/** Where a file to save comes from: its bytes in base64, or nothing when the computer sent none (it is over the limit). */
export type FileBytesSource = () => Promise<string | undefined>;

export interface FileSave {
  download: () => void;
  share: () => void;
  /** This browser can share the file: show Share. */
  canShare: boolean;
  /** A read is under way. */
  busy: boolean;
  /** What went wrong and the next step, or null. */
  line: string | null;
}

/**
 * Download and Share for a file whose bytes come from another computer: read once on the first
 * tap, kept for the next. A failed or refused read is a line for the card, never an alert.
 */
export function useFileSave({ name, mime, machine, read }: { name: string; mime: string; machine: string; read: FileBytesSource }): FileSave {
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const kept = useRef<{ read: FileBytesSource; file: File } | null>(null);
  const canShare = useMemo(() => canShareFile(name, mime), [name, mime]);

  const run = useCallback(async (use: (file: File) => Promise<string | null> | string | null) => {
    setLine(null);
    let file = kept.current?.read === read ? kept.current.file : null;
    if (!file) {
      setBusy(true);
      try {
        const data = await read();
        if (data === undefined) {
          setLine(tooBigToSendLine(name, machine));
          return;
        }
        file = fileFromBase64(data, name, mime);
        kept.current = { read, file };
      } catch {
        setLine(readFailedLine(name, machine));
        return;
      } finally {
        setBusy(false);
      }
    }
    setLine(await use(file));
  }, [name, mime, machine, read]);

  const download = useCallback(() => {
    void run((file) => { downloadFile(file); return null; });
  }, [run]);
  const share = useCallback(() => {
    void run(async (file) => {
      const result = await shareFile(file);
      if (result === 'tap-again') return `${name} is ready. Tap Share again.`;
      return result === 'failed' ? `Couldn't share ${name}. Download it instead.` : null;
    });
  }, [run, name]);
  return { download, share, canShare, busy, line };
}
