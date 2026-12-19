import { isSessionGroupGlyph, sessionGroupGlyph, type SessionGroup } from '../../../../shared/types/sessionGroups';
import { isLightTheme, useTheme } from '../../contexts/ThemeContext';
import { GROUP_GLYPHS, shownGroupColor } from './groupIcons';

/** A group's icon with nothing behind it: its picked icon or letter in the group's colour, an emoji, or its picture. */
export function GroupIcon({ group, size }: { group: Pick<SessionGroup, 'icon' | 'glyph' | 'color'>; size: number }) {
  const { theme } = useTheme();
  const { icon } = group;
  // The colour is the person's choice for the group, not the theme's.
  const color = shownGroupColor(group.color, isLightTheme(theme));
  if (icon.kind === 'image') {
    const side = Math.round(size * 1.2);
    return <img src={icon.dataUrl} alt="" draggable={false} className="shrink-0 object-cover" style={{ width: side, height: side, borderRadius: side * 0.2 }} />;
  }
  const glyph = sessionGroupGlyph(group);
  if (glyph && isSessionGroupGlyph(glyph)) {
    const Glyph = GROUP_GLYPHS[glyph];
    return <Glyph aria-hidden="true" data-group-glyph={glyph} size={size} className="shrink-0" style={{ color }} />;
  }
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 select-none items-center justify-center font-semibold leading-none" style={{ width: size, height: size, color, fontSize: size * 0.9 }}>
      {icon.kind === 'letter' ? icon.letter : icon.emoji}
    </span>
  );
}
