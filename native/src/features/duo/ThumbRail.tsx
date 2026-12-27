import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import type { NotifyItem } from '@shared/types/notify';

import { approvalParts, type ApprovalPart } from '@/features/approvals/approvalRules';
import { StripButton } from '@/features/layout/ControlStrip';
import { useNotifyShared } from '@/features/notify/hooks';
import { STRIP_TOP_INNER } from '@/features/layout/statusColumn';
import { ProfileButton, type SessionFace } from '@/features/sessions/SessionProfile';
import { useTheme, withAlpha } from '@/theme';
import { Glass, Icon, pressedOpacity, Text } from '@/ui';

import { BACK, FULL, back, backTarget, itemApproval, showPart, sideShown, toggleFull, toggleSide, type DuoState } from './duoSteps';
import { duoLeave, useDuo, useRightTab, useSessionThumbs, type SessionThumbs } from './duoStore';
import { CAPSULE_PADDING, fitThumbs, THUMB, THUMB_BOTTOM, THUMB_CAPSULE, THUMB_SPACING } from './duoLayout';

type Glyph = { ios: Parameters<typeof Icon>[0]['ios']; android: Parameters<typeof Icon>[0]['android'] };
export interface Thumb extends Glyph { key: string; label: string; on: boolean; badge?: number; /** An agent is at work there. */ dot?: boolean; /** What VoiceOver adds for the badge. */ counts?: string; onPress: () => void; /** Drawn in place of the symbol; a hold opens the card about them. */ who?: { face: SessionFace; onAbout: () => void } }

/**
 * A Session's views as thumb buttons, the same on the unfolded Duo's rail and the folded Duo's
 * strip: Chat, Page with a dot while an agent is using one, Approvals with how many wait, and Files
 * (when the computer lists them for this phone).
 */
export function sessionViews({ views, files, waiting, agentOnPage, select, pressPage }: Pick<SessionThumbs, 'views' | 'files' | 'waiting' | 'agentOnPage' | 'select' | 'pressPage'>): Thumb[] {
  const on = (segment: SessionThumbs['views'][number]) => views.includes(segment);
  return [
    { key: 'chat', label: 'Chat', ios: 'bubble.left', android: 'chat_bubble', on: on('chat'), onPress: () => select('chat') },
    ...(agentOnPage === null ? [] : [{ key: 'page', label: agentOnPage ? 'Page, an agent is using one' : 'Page', ios: 'globe', android: 'language', on: on('page'), dot: agentOnPage && !on('page'), onPress: pressPage } as Thumb]),
    { key: 'approvals', label: 'Approvals', ios: 'tray', android: 'inbox', on: on('approvals'), badge: waiting, counts: `${waiting} waiting`, onPress: () => select('approvals') },
    ...(files === null ? [] : [{ key: 'files', label: files === 1 ? 'Files, 1 file' : `Files, ${files} files`, ios: 'folder', android: 'folder', on: on('files'), onPress: () => select('files') } as Thumb]),
  ];
}

const PART_ICONS: Record<ApprovalPart, Glyph> = {
  questions: { ios: 'questionmark.bubble', android: 'help' },
  files: { ios: 'folder', android: 'folder' },
  explainer: { ios: 'text.book.closed', android: 'menu_book' },
  activity: { ios: 'clock.arrow.circlepath', android: 'history' },
};

/** An approval's parts as thumb buttons, the same on the unfolded Duo's rail and the folded Duo's strip. */
export function approvalViews(item: NotifyItem, current: ApprovalPart, select: (part: ApprovalPart) => void): Thumb[] {
  return approvalParts(item).map(part => ({
    key: part.id, label: part.title, ...PART_ICONS[part.id], on: part.id === current, badge: part.count, counts: `${part.count} ${part.counts}`,
    onPress: () => select(part.id),
  }));
}

/** A thumb button as the folded Duo's strip draws it. */
export function StripThumb({ thumb, testID }: { thumb: Thumb; testID: string }) {
  const { colors } = useTheme();
  return (
    <StripButton testID={testID} ios={thumb.on ? filled(thumb.ios) : thumb.ios} android={thumb.android}
      label={thumb.badge ? `${thumb.label}, ${thumb.counts}` : thumb.label} tint={thumb.on ? colors.accentText : undefined} on={thumb.on} dot={thumb.dot}
      badge={thumb.badge ? badgeText(thumb.badge) : undefined} onPress={thumb.onPress} />
  );
}

/** A badge's count as it fits on a button. */
export const badgeText = (count: number) => (count > 99 ? '99+' : String(count));

/**
 * The thumb buttons on the right edge, over the status column's width and clear of its clock (HIG,
 * Designing for iPhone Duo): at the bottom, where the right thumb rests, a Session's views
 * (Chat, Page, Approvals, Files) or an open approval's parts (Questions, Files, Explainer, Activity), then
 * Full screen for the item or tab on the right and, lowest, an approval's own one step back, which closes it.
 * In full screen the lowest button leads back to the split view;
 * at the top, Full screen (which hides the sidebar and nothing else; beside an item or a tab, the sidebar
 * button, which slides the sidebar over), the picture of who the Session is with, which opens its ••• menu, and the switcher
 * between the Session's terminals and chats when it has more than one.
 */
export function ThumbRail({ inset }: { inset: number }) {
  const duo = useDuo();
  const session = useSessionThumbs(state => state.shown);
  const rightTab = useRightTab(state => state.shown);
  const shared = useNotifyShared();
  const { height } = useWindowDimensions();
  const go = duo.go;
  const set = (step: (state: DuoState) => DuoState) => () => go(step);
  let bottom: Thumb[] = [];
  // Under those, and always in sight: Full screen and the way back.
  const steps: Thumb[] = [];
  let top: Thumb[] = [];

  const approvalId = itemApproval(duo.item);
  if (approvalId) {
    const item = shared.data?.items.find(candidate => candidate.id === approvalId);
    // With one of its files open, Files is the part it came from.
    const current = duo.item?.kind === 'ref' && !duo.pair ? 'files' : duo.part;
    if (item) bottom = approvalViews(item, current, part => go(state => showPart(state, approvalId, part)));
  } else if (session && !duo.full) {
    // A file open beside the chat keeps the views, marking the one it came from; picking one closes the file.
    bottom = sessionViews({
      ...session,
      select: segment => {
        duoLeave();
        session.select(segment);
      },
      pressPage: () => {
        duoLeave();
        session.pressPage();
      },
    });
  }
  if (duo.item) {
    if (!duo.full) steps.push({ key: 'full', ...FULL, on: false, onPress: set(toggleFull) });
    if (approvalId || duo.full) steps.push({ key: 'back', ...BACK[backTarget(duo)], on: false, onPress: set(back) });
  } else if (rightTab) {
    steps.push({ key: 'full', ...(rightTab.expanded ? BACK.split : FULL), on: false, onPress: rightTab.toggleFull });
  }
  if (session && !duo.full) {
    top = [
      // Beside an item or a tab, full screen is the right side's own (in the bottom capsule), and this button slides the sidebar over.
      duo.item || duo.tabBeside
        ? { key: 'side', label: 'Show the sidebar', ios: 'sidebar.left', android: 'left_panel_open', on: false, onPress: set(toggleSide) }
        : sideShown(duo)
          ? { key: 'full', ...FULL, on: false, onPress: set(toggleFull) }
          : { key: 'full', label: 'Leave full screen', ios: 'arrow.down.right.and.arrow.up.left', android: 'close_fullscreen', on: false, onPress: set(toggleFull) },
      { key: 'more', label: 'More', ios: 'ellipsis', android: 'more_horiz', on: false, onPress: session.openMenu, who: session.face && { face: session.face, onAbout: session.openAbout } },
      ...(session.openTabs ? [{ key: 'tabs', label: 'Switch tab', ios: 'square.on.square', android: 'tab', on: false, onPress: session.openTabs } as Thumb] : []),
    ];
  }
  const right = (inset - THUMB_CAPSULE) / 2;
  // The bottom capsule stops short of the top one: its buttons close up, and past that all but the pinned ones scroll.
  const topEnd = top.length > 0 ? STRIP_TOP_INNER + capsuleHeight(top.length) + CAPSULE_GAP : 0;
  return (
    <>
      {top.length > 0 ? <Capsule thumbs={top} style={{ right, top: STRIP_TOP_INNER }} /> : null}
      {bottom.length + steps.length > 0 ? <Capsule thumbs={bottom} pinned={steps} style={{ right, bottom: THUMB_BOTTOM }} maxHeight={height - THUMB_BOTTOM - topEnd} /> : null}
    </>
  );
}

const CAPSULE_GAP = 8;
/** A picture inside its 48 pt button. */
const FACE = 42;
/** Down the window to the card about who the Session is with, beside its button, the second in the top capsule. */
export const ABOUT_TOP = STRIP_TOP_INNER + THUMB + THUMB_SPACING;
const capsuleHeight = (count: number) => count * THUMB + (count - 1) * THUMB_SPACING + 2 * CAPSULE_PADDING;

function Capsule({ thumbs, pinned = [], style, maxHeight = Infinity }: { thumbs: readonly Thumb[]; /** Under `thumbs`, in sight also when those scroll. */ pinned?: readonly Thumb[]; style: { right: number; top?: number; bottom?: number }; maxHeight?: number }) {
  const { colors } = useTheme();
  const { gap, scrolls } = fitThumbs(thumbs.length + pinned.length, maxHeight);
  const buttons = (shown: readonly Thumb[]) => (
    <>
      {shown.map(thumb => thumb.who ? <ProfileButton key={thumb.key} testID={`duo-thumb-${thumb.key}`} size={FACE} onPress={thumb.onPress} {...thumb.who} /> : (
        <Pressable key={thumb.key} testID={`duo-thumb-${thumb.key}`} accessibilityRole="button" accessibilityLabel={thumb.badge ? `${thumb.label}, ${thumb.counts}` : thumb.label}
          accessibilityState={{ selected: thumb.on }} onPress={thumb.onPress}
          style={({ pressed }) => [styles.thumb, thumb.on ? { backgroundColor: withAlpha(colors.accent, 0.15) } : null, { opacity: pressedOpacity(pressed), transform: [{ scale: pressed ? 0.92 : 1 }] }]}>
          <Icon ios={thumb.on ? filled(thumb.ios) : thumb.ios} android={thumb.android} size={22} color={thumb.on ? colors.accentText : colors.text} />
          {thumb.dot ? <View style={[styles.dot, { backgroundColor: colors.accent }]} /> : null}
          {thumb.badge ? (
            <View style={[styles.badge, { backgroundColor: colors.warning }]}><Text variant="footnote" maxScale={1} style={[styles.badgeText, { color: colors.onWarning }]}>{badgeText(thumb.badge)}</Text></View>
          ) : null}
        </Pressable>
      ))}
    </>
  );
  return (
    <View testID="duo-thumbs" style={[styles.capsule, { gap }, style, scrolls ? { height: maxHeight } : null, { shadowColor: colors.shadow }]}>
      {/* The glass clips what it holds, so it sits behind the buttons: a badge on the top one shows whole. */}
      <Glass pointerEvents="none" style={styles.glass} />
      {scrolls ? <ScrollView style={styles.scroll} contentContainerStyle={styles.scrolled} showsVerticalScrollIndicator={false}>{buttons(thumbs)}</ScrollView> : buttons(thumbs)}
      {buttons(pinned)}
    </View>
  );
}

/** The selected view's symbol is the filled one (HIG, Tab bars). */
function filled(ios: Glyph['ios']): Glyph['ios'] {
  return ({ 'bubble.left': 'bubble.left.fill', folder: 'folder.fill', tray: 'tray.fill', 'questionmark.bubble': 'questionmark.bubble.fill', 'text.book.closed': 'text.book.closed.fill' } as Partial<Record<string, Glyph['ios']>>)[ios] ?? ios;
}

const styles = StyleSheet.create({
  capsule: { position: 'absolute', width: THUMB_CAPSULE, borderRadius: THUMB_CAPSULE / 2, paddingVertical: CAPSULE_PADDING, alignItems: 'center', shadowOpacity: 0.16, shadowRadius: 14, shadowOffset: { width: 0, height: 6 } },
  glass: { ...StyleSheet.absoluteFill, borderRadius: THUMB_CAPSULE / 2 },
  scroll: { alignSelf: 'stretch', flex: 1 },
  // Room for a badge, which sits 3 pt past its button.
  scrolled: { gap: THUMB_SPACING, alignItems: 'center', paddingVertical: 3 },
  thumb: { width: THUMB, height: THUMB, borderRadius: THUMB / 2, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -3, right: -3, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', top: 8, right: 8, width: 8, height: 8, borderRadius: 4 },
  badgeText: { fontSize: 11, lineHeight: 13, fontWeight: '700' },
});
