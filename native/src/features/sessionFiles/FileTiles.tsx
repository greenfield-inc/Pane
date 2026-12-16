import { Image, Pressable, StyleSheet, useWindowDimensions, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import type { SessionFile } from '@shared/types/sessionFiles';

import { Focusable } from '@/features/controller/Focusable';
import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';
import type { IconProps } from '@/ui/Icon';

import { useFilePreview } from './hooks';
import { factsLine, fileFacts, fileIcon, fileWords, type FileFacts } from './sessionFiles';

type Glyph = Pick<IconProps, 'ios' | 'android'>;

/** The design's tile, which the computer's previews are drawn for. */
const TILE_RATIO = 171 / 128;

/** From here up, words take the lines they need in place of one. */
const LARGE_TEXT = 1.3;
/** Half a phone's width holds no larger words than this. */
const MAX_TEXT_SCALE = 1.6;

function useLargeText(): boolean {
  const { uiScale } = useTheme();
  return uiScale * useWindowDimensions().fontScale > LARGE_TEXT;
}

/** A file's second line, whose time always shows: what comes before it gives way, and larger text wraps. */
export function FactsText({ facts, style, maxScale = MAX_TEXT_SCALE }: { facts: FileFacts; style?: StyleProp<TextStyle>; maxScale?: number }) {
  const props = { variant: 'rowDetail', tone: 'muted', maxScale } as const;
  if (useLargeText() && maxScale > LARGE_TEXT) return <Text {...props} style={[styles.shrink, style]}>{factsLine(facts)}</Text>;
  return (
    <View style={styles.facts}>
      <Text {...props} numberOfLines={1} style={[styles.shrink, style]}>{facts.lead}</Text>
      {facts.time ? <Text {...props} numberOfLines={1} style={style}>{` · ${facts.time}`}</Text> : null}
    </View>
  );
}

/** A file's picture cut from its top, or its icon while there is none. */
function FilePicture({ file, iconSize }: { file: SessionFile; iconSize: number }) {
  const { colors } = useTheme();
  const picture = useFilePreview(file);
  if (picture) return <Image accessible={false} source={{ uri: picture }} resizeMode="cover" style={StyleSheet.absoluteFill} />;
  return <Icon {...fileIcon(file)} size={iconSize} color={colors.textSecondary} />;
}

/** In place of the picture a web page or pull request never has: its icon, what it is and its title. */
function LinkFace({ file, large }: { file: SessionFile; large: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.link, large ? styles.linkGrown : StyleSheet.absoluteFill]}>
      <View style={styles.linkKind}>
        <Icon {...fileIcon(file)} size={20} color={colors.textSecondary} />
        <Text variant="rowDetail" tone="secondary" maxScale={MAX_TEXT_SCALE} numberOfLines={large ? undefined : 1} style={styles.shrink}>{fileWords(file)}</Text>
      </View>
      <Text variant="callout" maxScale={MAX_TEXT_SCALE} numberOfLines={large ? undefined : 3} style={styles.rowName}>{file.label}</Text>
    </View>
  );
}

/** One tile of the grid: the picture (or an icon) over its name and one line. */
export function Tile({ title, facts, icon, file, label, onPress, testID }: {
  title: string;
  facts: FileFacts;
  icon: Glyph;
  /** Draws its picture; without one the tile shows `icon` large (a Pane tab, another approval). */
  file?: SessionFile;
  label: string;
  onPress: () => void;
  testID: string;
}) {
  const { colors } = useTheme();
  const large = useLargeText();
  return (
    <Focusable onActivate={onPress} style={styles.tile}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => ({ opacity: pressedOpacity(pressed) })}>
        <View style={[styles.picture, large && file?.url ? styles.grownPicture : styles.tilePicture, { borderColor: colors.cardBorder, backgroundColor: colors.card }]}>
          {file?.url ? <LinkFace file={file} large={large} /> : file ? <FilePicture file={file} iconSize={30} /> : <Icon {...icon} size={30} color={colors.textSecondary} />}
        </View>
        <Text variant="callout" maxScale={MAX_TEXT_SCALE} numberOfLines={large ? 3 : 1} style={styles.tileName}>{title}</Text>
        <View style={styles.tileLine}>
          <Icon {...icon} size={14} color={colors.textMuted} />
          <FactsText facts={facts} />
        </View>
      </Pressable>
    </Focusable>
  );
}

/** A Session's or approval's file in the grid. */
export function FileTile({ file, now, onPress, testID }: { file: SessionFile; now: number; onPress: () => void; testID: string }) {
  return <Tile file={file} icon={fileIcon(file)} title={file.label} facts={fileFacts(file, now, false)} label={`${file.label}, ${factsLine(fileFacts(file, now))}`} onPress={onPress} testID={testID} />;
}

/** A file as a row: a small picture, its name, what it is, and a chevron. The Files tab's list and the chat's cards. */
export function FileRowCard({ file, facts, picture, onPress, testID, style }: {
  file: SessionFile;
  facts: FileFacts;
  picture: { width: number; height: number };
  onPress: () => void;
  testID: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  const large = useLargeText();
  return (
    <Focusable onActivate={onPress}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${file.label}, ${factsLine(facts)}`} onPress={onPress} style={({ pressed }) => [styles.row, { backgroundColor: colors.card, borderColor: colors.cardBorder }, style, { opacity: pressedOpacity(pressed) }]}>
        <View style={[styles.picture, picture, styles.rowPicture, { borderColor: colors.cardBorder, backgroundColor: colors.skeleton }]}><FilePicture file={file} iconSize={20} /></View>
        <View style={styles.fill}>
          <Text variant="rowValue" maxScale={MAX_TEXT_SCALE} numberOfLines={large ? 3 : 1} style={styles.rowName}>{file.label}</Text>
          <FactsText facts={facts} />
        </View>
        <Icon ios="chevron.right" android="chevron_right" size={13} />
      </Pressable>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  picture: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth * 2 },
  tile: { flex: 1, minWidth: 0 },
  tilePicture: { aspectRatio: TILE_RATIO, borderRadius: 16 },
  grownPicture: { minHeight: 128, borderRadius: 16 },
  facts: { flexDirection: 'row', flexShrink: 1, minWidth: 0 },
  link: { padding: 12, gap: 6, justifyContent: 'center' },
  linkGrown: { alignSelf: 'stretch' },
  linkKind: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tileName: { fontWeight: '600', marginTop: 8 },
  tileLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  rowPicture: { borderRadius: 10 },
  rowName: { fontWeight: '600' },
});
