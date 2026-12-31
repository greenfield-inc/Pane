import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';

import type { AttachedFile } from '@shared/attachedFiles';
import { RemoteRequestError } from '@shared/remoteClient';
import { COMMENT_IMAGE_CHANNEL, isImageDataUrl, type CommentImageRead } from '@shared/types/approvalPage';

import { useDaemon } from '@/daemon';
import { useMachineQuery } from '@/daemon/machines';
import { PictureViewer } from '@/features/pages/PictureViewer';
import type { PagePicture } from '@/features/pages/pagePictures';
import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

const smallArgs = (approval: string | undefined, path: string) => [approval, path, { small: true }];
const smallSource = (read: CommentImageRead | undefined) => (read?.kind === 'image' && isImageDataUrl(read.dataUrl) ? read.dataUrl : '');

/**
 * The files sent with a comment, as chips under its words, as on the desktop. A picture's opens it over the whole
 * screen, the comment's others a swipe away. `approval` is absent while the comment is on its way: its computer has
 * no such comment to read a picture for yet.
 */
export function CommentFiles({ approval, files }: { approval?: string; files: readonly AttachedFile[] }) {
  const { profile } = useDaemon();
  const queryClient = useQueryClient();
  const [viewing, setViewing] = useState<{ pictures: PagePicture[]; at: number }>();
  if (files.length === 0) return null;
  const open = (file: AttachedFile) => {
    const read = (path: string) => queryClient.getQueryData<CommentImageRead>([profile.id, COMMENT_IMAGE_CHANNEL, ...smallArgs(approval, path)]);
    const shown = files.filter(other => other.image && read(other.path)?.kind !== 'missing');
    setViewing({ pictures: shown.map(({ path, name }) => ({ src: smallSource(read(path)), label: name, file: path })), at: shown.indexOf(file) });
  };
  return (
    <View testID="comment-files" style={styles.files}>
      {files.map(file => (file.image ? <PictureChip key={file.path} approval={approval} file={file} onOpen={() => open(file)} />
        : <Chip key={file.path} name={file.name} mark={<Icon ios="doc" android="description" size={17} />} />))}
      <PictureViewer pictures={viewing?.pictures ?? []} open={viewing?.at ?? null} source={approval ? { approval } : undefined} onClose={() => setViewing(undefined)} />
    </View>
  );
}

function PictureChip({ approval, file, onOpen }: { approval?: string; file: AttachedFile; onOpen: () => void }) {
  const { profile } = useDaemon();
  const read = useMachineQuery<CommentImageRead>(profile, COMMENT_IMAGE_CHANNEL, smallArgs(approval, file.path), { enabled: approval !== undefined, retry: false, staleTime: Infinity });
  const source = smallSource(read.data);
  // An older computer answers that it doesn't know the read: its chip has no picture, and nothing is wrong.
  const outdated = read.error instanceof RemoteRequestError;
  const offline = read.isError && !outdated;
  const why = offline ? `${profile.label} is offline` : read.data?.kind !== 'missing' ? undefined : read.data.deleted ? 'Deleted' : 'Can’t be shown';
  const mark = source ? <Image accessible={false} source={{ uri: source }} resizeMode="cover" style={styles.picture} />
    : offline ? <Icon ios="wifi.slash" android="wifi_off" size={17} />
      : why ? <Icon ios="photo.badge.exclamationmark" android="hide_image" size={17} /> : <Icon ios="photo" android="image" size={17} />;
  return <Chip name={file.name} mark={mark} picture={!why} why={why} onOpen={approval !== undefined && !why && !outdated ? onOpen : undefined} />;
}

/** `picture`: the mark has a picture's own box, so the chip keeps its size when the picture comes. */
function Chip({ name, mark, picture = false, why, onOpen }: { name: string; mark: ReactNode; picture?: boolean; why?: string; onOpen?: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable testID="comment-file" disabled={!onOpen} onPress={onOpen} accessible accessibilityRole={onOpen ? 'imagebutton' : 'text'} accessibilityLabel={[name, why].filter(Boolean).join(', ')} accessibilityHint={onOpen && 'Opens it full screen'}
      style={({ pressed }) => [styles.chip, { backgroundColor: colors.card, borderColor: colors.border, opacity: pressedOpacity(pressed) }]}>
      <View style={[styles.mark, picture && styles.picture]}>{mark}</View>
      <Text variant="subhead" numberOfLines={1} ellipsizeMode="middle" style={styles.name}>{name}</Text>
      {why ? <Text variant="rowDetail" tone="muted" numberOfLines={1} style={styles.why}>{why}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  files: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginVertical: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, maxWidth: '100%', paddingVertical: 5, paddingLeft: 5, paddingRight: 12, borderRadius: 11, borderWidth: StyleSheet.hairlineWidth * 2 },
  mark: { width: 26, alignItems: 'center', justifyContent: 'center' },
  picture: { width: 32, height: 32, borderRadius: 6 },
  name: { flexShrink: 1 },
  why: { flexShrink: 0, maxWidth: '55%' },
});
