/**
 * Profiles text in bundled skills (T-63). A skill marks the parts that hold only while Profiles is on
 * with `<!-- pane:profiles -->` … `<!-- /pane:profiles -->`, and the text Pane had before Profiles with
 * `<!-- pane:no-profiles -->` … `<!-- /pane:no-profiles -->`, either as lines of their own around a
 * block or inline around part of a line. `withProfilesText` keeps one side, without its markers, and
 * drops the other, so with Profiles off an agent reads what it read before T-63.
 */
const TAGS = { on: 'pane:profiles', off: 'pane:no-profiles' } as const;

function block(tag: string): RegExp {
  return new RegExp(`^[ \\t]*<!-- ${tag} -->[ \\t]*\\r?\\n([\\s\\S]*?)^[ \\t]*<!-- /${tag} -->[ \\t]*(?:\\r?\\n|$)`, 'gm');
}

function inline(tag: string): RegExp {
  return new RegExp(`<!-- ${tag} -->([\\s\\S]*?)<!-- /${tag} -->`, 'g');
}

export function withProfilesText(text: string, profilesOn: boolean): string {
  return withSideOfText(text, TAGS, profilesOn);
}

/** Keeps the parts of `text` marked for the switch's side, without their markers, and drops the other side's. */
export function withSideOfText(text: string, tags: { on: string; off: string }, on: boolean): string {
  if (!text.includes(`<!-- ${tags.on} -->`) && !text.includes(`<!-- ${tags.off} -->`)) return text;
  const keep = on ? tags.on : tags.off;
  const drop = on ? tags.off : tags.on;
  return text
    .replace(block(drop), '').replace(inline(drop), '')
    .replace(block(keep), '$1').replace(inline(keep), '$1');
}
