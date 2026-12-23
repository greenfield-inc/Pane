import { Image } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { SvgCss } from 'react-native-svg/css';

import { isSessionGroupGlyph, sessionGroupGlyph, sessionGroupLetter, shownGroupColor, type SessionGroup } from '@shared/types/sessionGroups';

import { svgPicture } from '@/features/newSession/profilePictures';
import { useTheme } from '@/theme';
import { Text } from '@/ui';

import { GROUP_GLYPHS } from './groupGlyphs';

/**
 * A group's icon with nothing behind it, as the desktop draws it: its picked icon or letter in the
 * group's colour, its emoji, or its picture. A picture that can't be drawn leaves the name's letter.
 */
export function GroupIcon({ group, size }: { group: SessionGroup; size: number }) {
  const { scheme } = useTheme();
  const { icon } = group;
  // The colour is the person's choice for the group, not the theme's.
  const color = shownGroupColor(group.color, scheme === 'light');
  const characters = (text: string) => (
    <Text maxScale={1} accessible={false} style={{ color, fontSize: size * 0.9, lineHeight: size * 1.15, fontWeight: '600' }}>{text}</Text>
  );
  if (icon.kind === 'image') {
    const side = Math.round(size * 1.2);
    if (!icon.dataUrl.startsWith('data:image/svg')) return <Image source={{ uri: icon.dataUrl }} accessibilityIgnoresInvertColors style={{ width: side, height: side, borderRadius: side * 0.2 }} />;
    const letter = characters(sessionGroupLetter(group.name));
    const svg = svgPicture(icon.dataUrl);
    return svg ? <SvgCss xml={svg} width={side} height={side} fallback={letter} onError={() => undefined} /> : letter;
  }
  const glyph = sessionGroupGlyph(group);
  if (glyph && isSessionGroupGlyph(glyph)) {
    return <SvgXml xml={`<svg viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${GROUP_GLYPHS[glyph]}</svg>`} width={size} height={size} />;
  }
  return characters(icon.kind === 'letter' ? icon.letter : icon.emoji);
}
