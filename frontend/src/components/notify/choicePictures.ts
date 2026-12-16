import { useEffect, useState } from 'react';
import type { NotifyChoice, NotifyItem } from '../../../../shared/types/notify';
import { readMachineDoc } from '../approvals/machineDoc';

/** A picture option's image, as a data URL; `failed` falls back to the option's text (missing, too large, unreadable). */
type Picture = string | 'loading' | 'failed';

const pictures = new Map<string, Promise<string | null>>();

/** Reads an option's picture once per approval, through the read every machine serves for an approval's linked files. */
function readPicture(item: NotifyItem, path: string): Promise<string | null> {
  const key = `${item.machineId ?? 'local'}\n${item.id}\n${path}`;
  let read = pictures.get(key);
  if (!read) {
    read = readMachineDoc(item, path).then((doc) => (doc.kind === 'image' ? doc.dataUrl : null));
    pictures.set(key, read);
  }
  return read;
}

/** Each choice's picture, by index; choices without one are absent. */
export function useChoicePictures(item: NotifyItem, choices: readonly NotifyChoice[]): Map<number, Picture> {
  const paths = choices.map((choice) => choice.image ?? '').join('\n');
  const [shown, setShown] = useState<Map<number, Picture>>(() => new Map());
  useEffect(() => {
    let live = true;
    const next = new Map<number, Picture>();
    choices.forEach((choice, index) => { if (choice.image) next.set(index, 'loading'); });
    setShown(next);
    choices.forEach((choice, index) => {
      if (!choice.image) return;
      void readPicture(item, choice.image).then((url) => {
        if (!live) return;
        setShown((current) => new Map(current).set(index, url ?? 'failed'));
      });
    });
    return () => { live = false; };
    // oxlint-disable-next-line react/exhaustive-deps -- the paths stand for the choices: a new version with the same pictures keeps them
  }, [item.id, item.machineId, paths]);
  return shown;
}
