import { Pressable, StyleSheet, View } from 'react-native';

import { approvalParts } from '@/features/approvals/ApprovalPage';
import type { ApprovalPart } from '@/features/approvals/approvalRules';
import { useNotifyShared } from '@/features/notify/hooks';
import { STRIP_TOP_INNER } from '@/features/layout/statusColumn';
import { useTheme, withAlpha } from '@/theme';
import { Glass, Icon, pressedOpacity, Text } from '@/ui';

import { itemApproval, showPart, toggleFull, type DuoState } from './duoSteps';
import { duoLeave, useDuo, useSessionThumbs } from './duoStore';
import { THUMB, THUMB_BOTTOM, THUMB_CAPSULE } from './duoLayout';

type Glyph = { ios: Parameters<typeof Icon>[0]['ios']; android: Parameters<typeof Icon>[0]['android'] };
interface Thumb extends Glyph { key: string; label: string; on: boolean; badge?: number; /** What VoiceOver adds for the badge. */ counts?: string; onPress: () => void }

/**
 * A Session's three views as thumb buttons, the same on the unfolded Duo's rail and the folded Duo's
 * strip: Chat, Files with how many there are (when the computer lists them for this phone), and
 * Approvals with how many wait.
 */
export function sessionViews({ segment, files, waiting, select }: { segment: 'chat' | 'files' | 'approvals' | null; files: number | null; waiting: number; select(segment: 'chat' | 'files' | 'approvals'): void }): Thumb[] {
  return [
    { key: 'chat', label: 'Chat', ios: 'bubble.left', android: 'chat_bubble', on: segment === 'chat', onPress: () => select('chat') },
    ...(files === null ? [] : [{ key: 'files', label: 'Files', ios: 'folder', android: 'folder', on: segment === 'files', badge: files, counts: files === 1 ? '1 file' : `${files} files`, onPress: () => select('files') } as Thumb]),
    { key: 'approvals', label: 'Approvals', ios: 'tray', android: 'inbox', on: segment === 'approvals', badge: waiting, counts: `${waiting} waiting`, onPress: () => select('approvals') },
  ];
}

const PART_ICONS: Record<ApprovalPart, Glyph> = {
  questions: { ios: 'questionmark.bubble', android: 'help' },
  files: { ios: 'folder', android: 'folder' },
  explainer: { ios: 'text.book.closed', android: 'menu_book' },
  activity: { ios: 'clock.arrow.circlepath', android: 'history' },
};

/** A badge's count as it fits on a button. */
export const badgeText = (count: number) => (count > 99 ? '99+' : String(count));

/**
 * The thumb buttons on the right edge, over the status column's width and clear of its clock (HIG,
 * Designing for iPhone Duo): at the bottom, where the right thumb rests, a Session's three views
 * (Chat, Files, Approvals) or an open approval's parts (Questions, Files, Explainer, Activity);
 * Full screen at the top for a Session's chat. In full screen of the chat, one button brings the
 * sidebar back.
 */
export function ThumbRail({ inset }: { inset: number }) {
  const duo = useDuo();
  const session = useSessionThumbs(state => state.shown);
  const shared = useNotifyShared();
  const go = duo.go;
  const set = (step: (state: DuoState) => DuoState) => () => go(step);
  let bottom: Thumb[] = [];
  let top: Thumb | null = null;

  const approvalId = itemApproval(duo.item);
  if (approvalId) {
    const item = shared.data?.items.find(candidate => candidate.id === approvalId);
    // With one of its files open, Files is the part it came from.
    const current = duo.item?.kind === 'ref' && !duo.pair ? 'files' : duo.part;
    bottom = (item ? approvalParts(item) : []).map(part => ({
      key: part.id, label: part.title, ...PART_ICONS[part.id], on: part.id === current, badge: part.count, counts: `${part.count} ${part.counts}`,
      onPress: set(state => showPart(state, approvalId, part.id)),
    }));
  } else if (duo.chatFull) {
    bottom = [{ key: 'exit', label: 'Leave full screen', ios: 'arrow.down.right.and.arrow.up.left', android: 'close_fullscreen', on: false, onPress: set(toggleFull) }];
  } else if (session && !duo.full) {
    // A file open beside the chat keeps the views, marking the one it came from; picking one closes the file.
    bottom = sessionViews({ ...session, select: segment => {
      duoLeave();
      session.select(segment);
    } });
    if (!duo.item) top = { key: 'full', label: 'Full screen', ios: 'arrow.up.left.and.arrow.down.right', android: 'open_in_full', on: false, onPress: set(toggleFull) };
  }
  const right = (inset - THUMB_CAPSULE) / 2;
  return (
    <>
      {top ? <Capsule thumbs={[top]} style={{ right, top: STRIP_TOP_INNER }} /> : null}
      {bottom.length > 0 ? <Capsule thumbs={bottom} style={{ right, bottom: THUMB_BOTTOM }} /> : null}
    </>
  );
}

function Capsule({ thumbs, style }: { thumbs: readonly Thumb[]; style: { right: number; top?: number; bottom?: number } }) {
  const { colors } = useTheme();
  return (
    <View testID="duo-thumbs" style={[styles.capsule, style, { shadowColor: colors.shadow }]}>
      {/* The glass clips what it holds, so it sits behind the buttons: a badge on the top one shows whole. */}
      <Glass pointerEvents="none" style={styles.glass} />
      {thumbs.map(thumb => (
        <Pressable key={thumb.key} testID={`duo-thumb-${thumb.key}`} accessibilityRole="button" accessibilityLabel={thumb.badge ? `${thumb.label}, ${thumb.counts}` : thumb.label}
          accessibilityState={{ selected: thumb.on }} onPress={thumb.onPress}
          style={({ pressed }) => [styles.thumb, thumb.on ? { backgroundColor: withAlpha(colors.accent, 0.15) } : null, { opacity: pressedOpacity(pressed), transform: [{ scale: pressed ? 0.92 : 1 }] }]}>
          <Icon ios={thumb.on ? filled(thumb.ios) : thumb.ios} android={thumb.android} size={22} color={thumb.on ? colors.accentText : colors.text} />
          {thumb.badge ? (
            <View style={[styles.badge, { backgroundColor: colors.warning }]}><Text variant="footnote" maxScale={1} style={[styles.badgeText, { color: colors.onWarning }]}>{badgeText(thumb.badge)}</Text></View>
          ) : null}
        </Pressable>
      ))}
    </View>
  );
}

/** The selected view's symbol is the filled one (HIG, Tab bars). */
export function filled(ios: Glyph['ios']): Glyph['ios'] {
  return ({ 'bubble.left': 'bubble.left.fill', folder: 'folder.fill', tray: 'tray.fill', 'questionmark.bubble': 'questionmark.bubble.fill', 'text.book.closed': 'text.book.closed.fill' } as Partial<Record<string, Glyph['ios']>>)[ios] ?? ios;
}

const styles = StyleSheet.create({
  capsule: { position: 'absolute', width: THUMB_CAPSULE, borderRadius: THUMB_CAPSULE / 2, paddingVertical: 4, gap: 6, alignItems: 'center', shadowOpacity: 0.16, shadowRadius: 14, shadowOffset: { width: 0, height: 6 } },
  glass: { ...StyleSheet.absoluteFill, borderRadius: THUMB_CAPSULE / 2 },
  thumb: { width: THUMB, height: THUMB, borderRadius: THUMB / 2, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -3, right: -3, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 11, lineHeight: 13, fontWeight: '700' },
});
