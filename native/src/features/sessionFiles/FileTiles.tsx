import { Image, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import type { SessionFile } from '@shared/types/sessionFiles';

import { Focusable } from '@/features/controller/Focusable';
import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';
import type { IconProps } from '@/ui/Icon';

import { useFilePreview } from './hooks';
import { fileIcon, fileLine, fileWords } from './sessionFiles';

type Glyph = Pick<IconProps, 'ios' | 'android'>;

/** The design's tile, which the computer's previews are drawn for. */
const TILE_RATIO = 171 / 128;

/** A file's picture cut from its top, or its icon while there is none. */
function FilePicture({ file, iconSize }: { file: SessionFile; iconSize: number }) {
  const { colors } = useTheme();
  const picture = useFilePreview(file);
  if (picture) return <Image accessible={false} source={{ uri: picture }} resizeMode="cover" style={StyleSheet.absoluteFill} />;
  return <Icon {...fileIcon(file)} size={iconSize} color={colors.textSecondary} />;
}

/** In place of the picture a web page or pull request never has: its icon, what it is and its title. */
function LinkFace({ file }: { file: SessionFile }) {
  const { colors } = useTheme();
  return (
    <View style={styles.link}>
      <View style={styles.linkKind}>
        <Icon {...fileIcon(file)} size={20} color={colors.textSecondary} />
        <Text variant="rowDetail" tone="secondary" numberOfLines={1} style={styles.shrink}>{fileWords(file)}</Text>
      </View>
      <Text variant="callout" numberOfLines={3} style={styles.rowName}>{file.label}</Text>
    </View>
  );
}

/** One tile of the grid: the picture (or an icon) over its name and one line. */
export function Tile({ title, detail, icon, file, label, onPress, testID }: {
  title: string;
  detail: string;
  icon: Glyph;
  /** Draws its picture; without one the tile shows `icon` large (a Pane tab, another approval). */
  file?: SessionFile;
  label: string;
  onPress: () => void;
  testID: string;
}) {
  const { colors } = useTheme();
  return (
    <Focusable onActivate={onPress} style={styles.tile}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => ({ opacity: pressedOpacity(pressed) })}>
        <View style={[styles.picture, styles.tilePicture, { borderColor: colors.cardBorder, backgroundColor: colors.card }]}>
          {file?.url ? <LinkFace file={file} /> : file ? <FilePicture file={file} iconSize={30} /> : <Icon {...icon} size={30} color={colors.textSecondary} />}
        </View>
        <Text variant="callout" numberOfLines={1} style={styles.tileName}>{title}</Text>
        <View style={styles.tileLine}>
          <Icon {...icon} size={14} color={colors.textMuted} />
          <Text variant="rowDetail" tone="muted" numberOfLines={1} style={styles.shrink}>{detail}</Text>
        </View>
      </Pressable>
    </Focusable>
  );
}

/** A Session's or approval's file in the grid. */
export function FileTile({ file, now, onPress, testID }: { file: SessionFile; now: number; onPress: () => void; testID: string }) {
  return <Tile file={file} icon={fileIcon(file)} title={file.label} detail={fileLine(file, now, false)} label={`${file.label}, ${fileLine(file, now)}`} onPress={onPress} testID={testID} />;
}

/** A file as a row: a small picture, its name, what it is, and a chevron. The Files tab's list and the chat's cards. */
export function FileRowCard({ file, line, picture, onPress, testID, style }: {
  file: SessionFile;
  line: string;
  picture: { width: number; height: number };
  onPress: () => void;
  testID: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  return (
    <Focusable onActivate={onPress}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${file.label}, ${line}`} onPress={onPress} style={({ pressed }) => [styles.row, { backgroundColor: colors.card, borderColor: colors.cardBorder }, style, { opacity: pressedOpacity(pressed) }]}>
        <View style={[styles.picture, picture, styles.rowPicture, { borderColor: colors.cardBorder, backgroundColor: colors.skeleton }]}><FilePicture file={file} iconSize={20} /></View>
        <View style={styles.fill}>
          <Text variant="rowValue" numberOfLines={1} style={styles.rowName}>{file.label}</Text>
          <Text variant="rowDetail" tone="muted" numberOfLines={1}>{line}</Text>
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
  link: { ...StyleSheet.absoluteFill, padding: 12, gap: 6, justifyContent: 'center' },
  linkKind: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tileName: { fontWeight: '600', marginTop: 8 },
  tileLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  rowPicture: { borderRadius: 10 },
  rowName: { fontWeight: '600' },
});
