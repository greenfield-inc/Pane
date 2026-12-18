import { useEffect, useRef, useState } from 'react';
import { Image, Platform, Pressable, StyleSheet, useWindowDimensions, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import type { SessionFile } from '@shared/types/sessionFiles';

import { browserPage } from '@/features/browser/browserPage';
import { usePorts } from '@/features/browser/usePorts';
import { Focusable } from '@/features/controller/Focusable';
import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';
import type { IconProps } from '@/ui/Icon';
import { WebView } from '@/ui/WebView';

import { useFilePreview } from './hooks';
import { factsLine, fileFacts, fileIcon, isFarLocalPage, isGitHubPageRoute, previewsLive, type FileFacts } from './sessionFiles';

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

/** A page is laid out in a phone's window, as in the viewer, then shrunk into its tile, which shows its top. */
const PAGE_WIDTH = 390;
const PAGE_HEIGHT = 844;
/** How often a tile checks whether it is on screen, and how long it stays live after it leaves. */
const LOOK_MS = 400;
const LEAVE_MS = 2_000;
/** At most this many pages are live at once, across every grid: a tile past it keeps its icon until one is let go. */
const LIVE_MAX = 4;
const livePages = new Set<object>();

/**
 * Whether the tile's page may be live: it wants one, it is on screen or left it less than `LEAVE_MS` ago, and it
 * holds one of the `LIVE_MAX` places. A page that scrolls away is let go and its place passes to another tile.
 */
function useLivePage(wants: boolean) {
  const ref = useRef<View>(null);
  const [place] = useState(() => ({}));
  const [live, setLive] = useState(false);
  const { width, height } = useWindowDimensions();
  useEffect(() => {
    if (!wants) return undefined;
    let lastSeen = 0;
    const look = () => ref.current?.measureInWindow((x, y, w, h) => {
      const now = Date.now();
      if (w > 0 && x < width && x + w > 0 && y < height && y + h > 0) lastSeen = now;
      if (lastSeen > 0 && now - lastSeen < LEAVE_MS && (livePages.has(place) || livePages.size < LIVE_MAX)) livePages.add(place);
      else livePages.delete(place);
      setLive(livePages.has(place));
    });
    look();
    const timer = setInterval(look, LOOK_MS);
    return () => {
      clearInterval(timer);
      livePages.delete(place);
      setLive(false);
    };
  }, [wants, width, height, place]);
  return { ref, live };
}

/** Only the page's own addresses load in a tile: nothing it does opens another app. */
const stayInTile = ({ url }: { url: string }) => /^(?:https?|about|data|blob):/iu.test(url);
/**
 * On Android a tile's page runs no script and goes nowhere but a GitHub pull request or issue page, so nothing in it
 * can start a download. (The library lets a navigation through when the app is too busy to answer in time; with
 * scripts off, a server redirect is the only navigation left.)
 */
const stayOnGitHubPage = ({ url }: { url: string }) => isGitHubPageRoute(url);
const ANDROID = Platform.OS === 'android';

/**
 * A web page or pull request's top: the page itself, loaded as the viewer loads it and shrunk, once its tile has
 * been on screen. Its icon until the page has drawn, and for good when it can't load, as a private GitHub page
 * signed out answers 404. The viewer's web views share one cookie store, so a page signed in there is here too.
 * A page that scrolls away is let go, and draws again from its icon when it comes back. At most `LIVE_MAX` are live.
 */
function PagePicture({ file, iconSize }: { file: SessionFile; iconSize: number }) {
  const { colors } = useTheme();
  const url = file.url ?? '';
  const page = browserPage(isFarLocalPage(file) || !previewsLive(url, Platform.OS) ? '' : url, usePorts(), 'autopilot');
  const src = page.kind === 'web' ? page.src : null;
  const { ref, live } = useLivePage(src !== null);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  // Kept by address, so another link in the same place starts again from its icon.
  const [load, setLoad] = useState<{ src: string; state: 'drawn' | 'failed' } | null>(null);
  // A drawn page that was let go loads again from its icon; a failed one stays failed.
  if (!live && load?.state === 'drawn') setLoad(null);
  const state = load && load.src === src ? load.state : 'loading';
  const scale = box ? box.width / PAGE_WIDTH : 0;
  return (
    <View ref={ref} style={[StyleSheet.absoluteFill, styles.center]} onLayout={({ nativeEvent: { layout } }) => setBox(box?.width === layout.width && box.height === layout.height ? box : { width: layout.width, height: layout.height })}>
      {state === 'drawn' ? null : <Icon {...fileIcon(file)} size={iconSize} color={colors.textSecondary} />}
      {live && box && src && state !== 'failed' ? (
        <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, { opacity: state === 'drawn' ? 1 : 0 }]}>
          <WebView
            key={src}
            source={{ uri: src }}
            originWhitelist={['*']}
            onShouldStartLoadWithRequest={ANDROID ? stayOnGitHubPage : stayInTile}
            javaScriptEnabled={!ANDROID}
            setSupportMultipleWindows={false}
            scrollEnabled={false}
            mediaPlaybackRequiresUserAction
            onLoad={() => setLoad({ src, state: 'drawn' })}
            onError={() => setLoad({ src, state: 'failed' })}
            onHttpError={() => setLoad({ src, state: 'failed' })}
            style={[styles.page, { transform: [{ scale }] }]}
          />
        </View>
      ) : null}
    </View>
  );
}

/** One tile of the grid: a card with the picture (or an icon) on top and its name and one line under it. */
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
  let picture;
  if (file?.url) picture = <PagePicture file={file} iconSize={30} />;
  else if (file) picture = <FilePicture file={file} iconSize={30} />;
  else picture = <Icon {...icon} size={30} color={colors.textSecondary} />;
  return (
    <Focusable onActivate={onPress} style={styles.tile}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.tileCard, { borderColor: colors.cardBorder, backgroundColor: colors.card, opacity: pressedOpacity(pressed) }]}>
        <View style={[styles.picture, styles.tilePicture, { borderColor: colors.cardBorder, backgroundColor: colors.skeleton }]}>{picture}</View>
        <View style={styles.tileWords}>
          <Text variant="callout" maxScale={MAX_TEXT_SCALE} numberOfLines={large ? 3 : 1} style={styles.rowName}>{title}</Text>
          <View style={styles.tileLine}>
            <Icon {...icon} size={14} color={colors.textMuted} />
            <FactsText facts={facts} />
          </View>
        </View>
      </Pressable>
    </Focusable>
  );
}

/** A Session's or approval's file in the grid. */
export function FileTile({ file, now, onPress, testID }: { file: SessionFile; now: number; onPress: () => void; testID: string }) {
  return <Tile file={file} icon={fileIcon(file)} title={file.label} facts={fileFacts(file, now, file.url !== undefined)} label={`${file.label}, ${factsLine(fileFacts(file, now))}`} onPress={onPress} testID={testID} />;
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
  center: { alignItems: 'center', justifyContent: 'center' },
  tile: { flex: 1, minWidth: 0 },
  tileCard: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth * 2, overflow: 'hidden' },
  // The card draws the outer edge; the picture keeps only the line under it. Its own top corners clip a page,
  // which on iOS draws past the card's rounded corner when it is scaled up.
  tilePicture: { aspectRatio: TILE_RATIO, borderWidth: 0, borderBottomWidth: StyleSheet.hairlineWidth * 2, borderTopLeftRadius: 15, borderTopRightRadius: 15 },
  page: { position: 'absolute', top: 0, left: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, transformOrigin: 'left top' },
  tileWords: { paddingHorizontal: 11, paddingTop: 9, paddingBottom: 10, gap: 2 },
  facts: { flexDirection: 'row', flexShrink: 1, minWidth: 0 },
  tileLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  rowPicture: { borderRadius: 10 },
  rowName: { fontWeight: '600' },
});
