import { useEffect, useState } from 'react';
import type { NotifyChoice, NotifyItem } from '../../../../shared/types/notify';
import { readMachineDoc } from '../approvals/machineDoc';

/** A picture option's image, as a data URL; `failed` falls back to the option's text (missing, too large, unreadable). */
type Picture = string | 'loading' | 'failed';

/** A shared read of one picture, held until `release`. */
interface PictureRead {
  read: Promise<string | null>;
  release: () => void;
}

/** Pictures on screen: each read is shared while something shows it, and let go after. */
const pictures = new Map<string, { read: Promise<string | null>; users: number }>();

/**
 * Reads an option's picture through the read every machine serves for an approval's linked files.
 * The caller lets go of it with `release`; a failed read is not kept, so the next showing tries again.
 */
function readPicture(item: NotifyItem, path: string): PictureRead {
  const key = `${item.machineId ?? 'local'}\n${item.id}\n${path}`;
  let entry = pictures.get(key);
  if (!entry) {
    const read = readMachineDoc(item, path).then((doc) => (doc.kind === 'image' ? doc.dataUrl : null), () => null);
    const created = { read, users: 0 };
    entry = created;
    pictures.set(key, created);
    void read.then((url) => { if (url === null && pictures.get(key) === created) pictures.delete(key); });
  }
  const held = entry;
  held.users += 1;
  return {
    read: held.read,
    release: () => {
      held.users -= 1;
      if (held.users === 0 && pictures.get(key) === held) pictures.delete(key);
    },
  };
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
    const releases = choices.flatMap((choice, index) => {
      if (!choice.image) return [];
      const { read, release } = readPicture(item, choice.image);
      void read.then((url) => {
        if (!live) return;
        setShown((current) => new Map(current).set(index, url ?? 'failed'));
      });
      return [release];
    });
    return () => {
      live = false;
      releases.forEach((release) => release());
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the paths stand for the choices: a new version with the same pictures keeps them
  }, [item.id, item.machineId, paths]);
  return shown;
}
