import { useMemo } from 'react';
import { bulletMarkers } from './composerBullets';

/** Each nesting level's indent, as the chat input draws it (ChatComposerEditor). */
export const BULLET_LEVEL_EM = 1.5;
/** Bullet looks by nesting level (filled, hollow, square), cycling past the third. */
export const BULLET_LOOKS = 3;

/**
 * Text drawn line by line as the chat input draws it: a bullet line's marker and indent become a
 * round bullet, and its wrapped lines hang under its text (T-198). Text from `dimFrom` on is in a
 * span with `dimClass` (words still being dictated).
 */
export function BulletLines({ text, dimFrom = text.length, dimClass }: { text: string; dimFrom?: number; dimClass?: string }) {
  const markers = useMemo(() => new Map(bulletMarkers(text).map(marker => [marker.index, marker.level])), [text]);
  let start = 0;
  return <>{text.split('\n').map((line, number) => {
    const from = start;
    start += line.length + 1;
    const marker = /^ *[-*] /.exec(line);
    const level = marker ? markers.get(from + marker[0].length - 2) : undefined;
    const textFrom = level === undefined ? from : from + marker![0].length;
    const piece = (a: number, b: number) => text.slice(a, b);
    const end = from + line.length;
    const split = Math.max(textFrom, Math.min(dimFrom, end));
    const body = [piece(textFrom, split), split < end && <span key="dim" className={dimClass}>{piece(split, end)}</span>];
    // An empty line takes its height from the zero-width space.
    const empty = textFrom === end ? '\u200b' : null;
    // SAFETY: a custom property is a valid style key; React's style type only lists the standard ones.
    const indent = { ['--chat-bullet-indent' as string]: `${((level ?? 0) + 1) * BULLET_LEVEL_EM}em` };
    return level === undefined
      ? <div key={number} className="chat-text-line">{body}{empty}</div>
      : <div key={number} className="chat-text-line chat-bullet-line" style={indent}>
        <span className="chat-bullet" data-level={level % BULLET_LOOKS} />{body}{empty}
      </div>;
  })}</>;
}
