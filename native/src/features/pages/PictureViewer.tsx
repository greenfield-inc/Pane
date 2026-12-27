import { StatusBar } from 'expo-status-bar';
import { useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useModalOpen } from '@/features/app/openModals';
import { COMMENT_IMAGE_CHANNEL, isImageDataUrl, PAGE_IMAGE_CHANNEL, type PageImageRead, type PageImageSource } from '@shared/types/approvalPage';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { useDaemon } from '@/daemon';
import { useMachineQuery } from '@/daemon/machines';
import { ZoomableImage } from '@/features/files/ZoomableImage';
import { viewerColors, withAlpha } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import type { PagePicture } from './pagePictures';

/** The approval's page the pictures are in, or its comments: its computer has the originals of the ones it shrank to send. */
export interface PictureSource {
  approval: string;
  /** Absent for pictures sent with a comment. */
  page?: PageImageSource;
  /** The saved computer that holds the approval, when it isn't the one the phone is on. */
  machine?: RemotePaneConnectionProfile;
}

interface PictureViewerProps {
  pictures: readonly PagePicture[];
  /** The picture to open at, or null while closed. */
  open: number | null;
  source?: PictureSource;
  onClose: () => void;
}

/**
 * Pictures over the whole screen, as Photos shows them: pinch to zoom, swipe between them, and a tap,
 * a swipe down or the X closes. What is underneath stays as it was, its scroll position included.
 */
export function PictureViewer({ pictures, open, source, onClose }: PictureViewerProps) {
  useModalOpen(open !== null);
  return (
    <Modal visible={open !== null} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      {open === null ? null : <Pictures pictures={pictures} open={open} source={source} onClose={onClose} />}
    </Modal>
  );
}

function Pictures({ pictures, open, source, onClose }: PictureViewerProps & { open: number }) {
  const insets = useSafeAreaInsets();
  const [at, setAt] = useState(open);
  const [width, setWidth] = useState(0);
  return (
    <GestureHandlerRootView testID="picture-viewer" accessibilityViewIsModal style={styles.screen} onLayout={({ nativeEvent: { layout } }) => setWidth(layout.width)}>
      <StatusBar style="light" />
      {/* A turn or a fold lays the pictures out afresh at the one in view. */}
      {width > 0 ? <Pager key={width} pictures={pictures} at={at} width={width} source={source} onAt={setAt} onClose={onClose} /> : null}
      <View pointerEvents="box-none" style={[styles.bar, { top: insets.top + 2, left: insets.left + 14 }]}>
        <Pressable testID="picture-close" accessibilityRole="button" accessibilityLabel="Close picture" hitSlop={4} onPress={onClose} style={({ pressed }) => [styles.close, { opacity: pressedOpacity(pressed) }]}>
          <Icon ios="xmark" android="close" size={18} color={viewerColors.text} />
        </Pressable>
        {pictures.length > 1 ? <View pointerEvents="none" style={styles.count}><Text testID="picture-place" variant="rowDetail" style={styles.text}>{`${at + 1} / ${pictures.length}`}</Text></View> : null}
      </View>
    </GestureHandlerRootView>
  );
}

function Pager({ pictures, at, width, source, onAt, onClose }: { pictures: readonly PagePicture[]; at: number; width: number; source?: PictureSource; onAt: (index: number) => void; onClose: () => void }) {
  const [start] = useState(at * width);
  const [zoomed, setZoomed] = useState(false);
  const list = useRef<ScrollView>(null);
  return (
    <ScrollView
      ref={list}
      horizontal
      pagingEnabled
      scrollEnabled={!zoomed}
      contentOffset={{ x: start, y: 0 }}
      // Android clamps the starting offset until the pictures have their width.
      onContentSizeChange={() => list.current?.scrollTo({ x: start, animated: false })}
      onMomentumScrollEnd={({ nativeEvent: { contentOffset } }) => {
        setZoomed(false);
        onAt(Math.max(0, Math.min(pictures.length - 1, Math.round(contentOffset.x / width))));
      }}
      showsHorizontalScrollIndicator={false}
      contentInsetAdjustmentBehavior="never"
    >
      {pictures.map((picture, index) => (
        <View key={index} accessibilityElementsHidden={index !== at} importantForAccessibility={index === at ? 'auto' : 'no-hide-descendants'} style={{ width }}>
          {Math.abs(index - at) <= 1 ? <Picture picture={picture} source={source} onZoomed={setZoomed} onClose={onClose} /> : null}
        </View>
      ))}
    </ScrollView>
  );
}

function Picture({ picture, source, onZoomed, onClose }: { picture: PagePicture; source?: PictureSource; onZoomed: (zoomed: boolean) => void; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { profile } = useDaemon();
  const shrunk = picture.original !== undefined || picture.file !== undefined;
  const [channel, args] = picture.file === undefined ? [PAGE_IMAGE_CHANNEL, [source?.approval, source?.page, picture.original]] : [COMMENT_IMAGE_CHANNEL, [source?.approval, picture.file]];
  const read = useMachineQuery<PageImageRead>(source?.machine ?? profile, channel, args, { enabled: shrunk && source !== undefined, retry: false, gcTime: 60_000, timeoutMs: 60_000 });
  const original = read.data?.kind === 'image' && isImageDataUrl(read.data.dataUrl) ? read.data.dataUrl : undefined;
  const uri = original ?? picture.src;
  // Only a comment's picture can have nothing to draw yet.
  const note = !shrunk || original ? undefined : read.isFetching ? !uri && 'Getting the picture…' : uri ? 'Reduced to send' : read.data?.kind === 'missing' ? read.data.message : 'Couldn’t get the picture';
  return (
    <>
      {uri ? <ZoomableImage testID="picture" uri={uri} label={picture.label} backdrop={viewerColors.background} onZoomed={onZoomed} onTap={onClose} onSwipeDown={onClose} /> : null}
      {/* An older computer can't send the original, and a file can be gone. */}
      {note ? <View pointerEvents="none" style={[styles.note, { bottom: insets.bottom + 12 }]}><Text variant="footnote" style={styles.text}>{note}</Text></View> : null}
    </>
  );
}

/** Dark behind the white controls, which can sit over a light picture. */
const BACKING = withAlpha(viewerColors.background, 0.65);

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: viewerColors.background },
  bar: { position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: 10 },
  close: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: BACKING },
  count: { height: 30, borderRadius: 15, paddingHorizontal: 12, justifyContent: 'center', backgroundColor: BACKING },
  note: { position: 'absolute', alignSelf: 'center', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 4, backgroundColor: BACKING },
  text: { color: viewerColors.text },
});
