import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useMarkdown } from 'react-native-marked';
import Svg, { Path } from 'react-native-svg';

import { splitAttached } from '@shared/attachedFiles';
import { answerMarkdown, approvalTimeline, foldedTalk, LONG_MESSAGE, newestReply, plainAnswer, submittedNote, type ApprovalRound, type VersionChange } from '@shared/approvalConversation';
import { askingAgent, speakerName, speakerProfile, talkLine, type TalkLine } from '@shared/approvalTalk';
import type { AgentFarmProfileList } from '@shared/types/agentFarmProfiles';
import type { NotifyItem } from '@shared/types/notify';

import { useInvokeQuery, useReadOnlyHost } from '@/daemon';
import { useClock } from '@/features/home/HomeNotes';
import { rowTime } from '@/features/home/homeSessions';
import { WorkingRing } from '@/features/home/SessionRows';
import { useLinkRenderer } from '@/features/links/LinkMenu';
import { LOGO_PATHS, ProfileAvatar } from '@/features/newSession/ProfileAvatar';
import { PICTURES_READ, profilePicture, type ProfilePictures } from '@/features/newSession/profilePictures';
import { monoFontFamily, useTheme, withAlpha } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import { CommentFiles } from './CommentFiles';
import { useCommentGoing } from './commentsGoing';

/** The marks down the line, and the room between one and its words. */
const MARK = 28;
const GAP = 11;
const LINE = 2;

/**
 * Under an approval's options, on one line that starts at them: what the person said, what the agent
 * answered, what each new version changed, where the person's last words stand, and `add`, the way to
 * say more. `latest`: only where it stands now, for a card of a few lines.
 */
export function ApprovalConversation({ item, latest = false, add }: { item: NotifyItem; latest?: boolean; add?: ReactNode }) {
  const now = useClock();
  const [showAll, setShowAll] = useState(false);
  const going = useCommentGoing(item);
  const timeline = approvalTimeline(item);
  const status: TalkLine | null = going ? { text: `Sending to ${askingAgent(item)}`, moving: true, tone: 'muted' } : talkLine(item);
  if (timeline.length === 0 && !going && !add) return null;
  const fold = foldedTalk(timeline);
  const newest = newestReply(timeline);
  const from = latest ? Math.max(0, timeline.length - 1) : showAll ? 0 : fold.from;
  return (
    <View testID="approval-conversation">
      {latest ? null : <Lead />}
      {from > 0 && !latest ? (
        <TalkRow small mark={<Icon ios="chevron.up.chevron.down" android="unfold_more" size={16} />}>
          <Text testID="approval-conversation-earlier" variant="rowValue" tone="accent" accessibilityRole="button" onPress={() => setShowAll(true)}>{`Show ${fold.earlier} earlier ${fold.earlier === 1 ? 'comment' : 'comments'}`}</Text>
        </TalkRow>
      ) : null}
      {timeline.slice(from).map((entry, at) => {
        const whole = from + at === newest;
        if ('round' in entry) return <Round key={`${item.id}:v${entry.round.version}`} round={entry.round} item={item} now={now} whole={whole} />;
        const { said } = entry;
        const time = rowTime(said.at, now);
        return said.by ? <Answer key={`${item.id}:${said.id}`} item={item} by={said.by} at={time} text={said.text} whole={whole} /> : <You key={`${item.id}:${said.id}`} approval={item.id} text={said.text} at={time} note={submittedNote(said)} />;
      })}
      {going ? <You text={going} at="now" /> : null}
      {status ? <Status line={status} item={item} /> : null}
      {add}
    </View>
  );
}

/** A border's own colour is lost against a dark page. */
const useLineColor = () => withAlpha(useTheme().colors.textMuted, 0.4);

/** The line where nothing hangs on it: from the options, and on to the box a comment is typed in. */
function Lead() {
  return <View style={[styles.lead, { backgroundColor: useLineColor() }]} />;
}

/** The end of the talk: opens the box for a comment, or while that is open under it (`open`), leads to it. */
export function AddComment({ item, draft, open, disabled, onPress, testID }: { item: NotifyItem; /** Typed and not sent. */ draft: string; open: boolean; disabled: boolean; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  if (open) return <Lead />;
  const title = item.ui === 'ask' ? 'Ask or comment' : 'Add a comment';
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={draft ? `Your comment, not sent: ${draft}` : title} accessibilityHint="Opens the composer" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.add, { opacity: pressedOpacity(pressed) }]}>
      <View style={[styles.mark, styles.plus, { borderColor: colors.textMuted }]}><Icon ios="plus" android="add" size={14} color={colors.textSecondary} /></View>
      <Text variant="body" tone={draft ? 'primary' : 'secondary'} numberOfLines={3} style={styles.fill}>{draft ? `“${draft}”` : title}</Text>
    </Pressable>
  );
}

function TalkRow({ mark, small = false, children }: { mark: ReactNode; small?: boolean; children: ReactNode }) {
  const line = useLineColor();
  return (
    <View style={styles.row}>
      <View style={styles.rail}>
        <View style={[styles.mark, small && styles.small]}>{mark}</View>
        <View style={[styles.line, { backgroundColor: line }]} />
      </View>
      <View style={[styles.words, small && styles.smallWords]}>{children}</View>
    </View>
  );
}

/** `approval` is absent while the words are on their way. */
function You({ approval, text, at, note }: { approval?: string; text: string; at?: string; note?: string }) {
  const { colors } = useTheme();
  const { words, files } = splitAttached(text);
  return (
    <TalkRow mark={<View style={[styles.mark, styles.round, { backgroundColor: withAlpha(colors.accent, 0.14) }]}><Icon ios="person.fill" android="person" size={14} color={colors.accentText} /></View>}>
      <View style={[styles.you, { backgroundColor: colors.surfaceRaised, borderColor: colors.cardBorder }]}>
        <Name name="You" at={at} />
        {words ? (
          <LongWords text={words}>
            {lines => <Text testID="approval-said" variant="body" accessibilityLabel={`You wrote, ${words}`} selectable numberOfLines={lines}>{words}</Text>}
          </LongWords>
        ) : null}
        <CommentFiles approval={approval} files={files} />
        {note ? <Text testID="approval-submitted" variant="rowDetail" tone="muted">{note}</Text> : null}
      </View>
    </TalkRow>
  );
}

/**
 * A long message shows its first lines and "Show all". `children` draws the words, in that many lines
 * when given. `whole`: the agent's newest reply, which stays open, also once a newer one comes while
 * it is on screen.
 */
export function LongWords({ text, whole = false, children }: { text: string; whole?: boolean; children: (lines?: number) => ReactNode }) {
  const [open, setOpen] = useState(whole);
  // At least this many; the count below adds the lines that wrap.
  const [drawn, setDrawn] = useState(() => text.split('\n').length);
  const long = !whole && drawn > LONG_MESSAGE.over;
  return (
    <View style={styles.long}>
      {children(long && !open ? LONG_MESSAGE.shown : undefined)}
      {whole ? null : (
        // Unseen, to count the lines: a text held to a few reports no more than those.
        <View style={styles.counted} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text variant="body" onTextLayout={({ nativeEvent }) => setDrawn(nativeEvent.lines.length)}>{text}</Text>
        </View>
      )}
      {long ? <Text testID="approval-long-words" variant="rowValue" tone="accent" accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</Text> : null}
    </View>
  );
}

/** `by` said the words beside it; without it, whoever has the person's. */
export function AgentMark({ item, by, size = MARK }: { item: NotifyItem; by?: string; size?: number }) {
  const { colors } = useTheme();
  const profile = speakerProfile(item, by);
  if (profile) return <ProfileMark profile={profile} size={size} />;
  const logo = LOGO_PATHS[item.source.agent.toLowerCase()];
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.mark, { width: size, height: size, borderRadius: size * 0.29, backgroundColor: colors.skeleton }]}>
      {logo ? <Svg width={size * 0.6} height={size * 0.6} viewBox="0 0 24 24"><Path d={logo} fill={colors.text} /></Svg>
        : <Text variant={size < MARK ? 'caption' : 'rowDetail'} maxScale={1} style={styles.bold}>{item.source.agent.charAt(0).toUpperCase()}</Text>}
    </View>
  );
}

/** The profile's picture from the card's own computer, and until it comes its initials. */
function ProfileMark({ profile, size }: { profile: string; size: number }) {
  // A Read only phone is refused both reads.
  const quiet = { meta: { onScreen: false }, refetchOnWindowFocus: false, refetchOnReconnect: false, enabled: !useReadOnlyHost() };
  const profiles = useInvokeQuery<AgentFarmProfileList>('chat-tab:profiles', [], { retry: false, staleTime: 60_000, ...quiet });
  const pictures = useInvokeQuery<ProfilePictures>('profiles:photos', [], { ...PICTURES_READ, ...quiet });
  const title = profiles.data?.profiles.find(entry => entry.ref === profile.split(':')[0])?.title;
  return <ProfileAvatar profileRef={profile} title={title} picture={profilePicture(pictures.data, profile)} size={size} />;
}

function Name({ name, at }: { name: string; at?: string }) {
  return <Text variant="rowValue" style={styles.bold}>{name}{at ? <Text variant="rowDetail" tone="muted">{`  ${at}`}</Text> : null}</Text>;
}

function Answer({ item, by, at, putAs, text, whole }: { item: NotifyItem; by: string; at: string; putAs?: string; text: string; whole: boolean }) {
  return (
    <TalkRow mark={<AgentMark item={item} by={by} />}>
      <Name name={speakerName(item, by)} at={at} />
      {putAs ? <Text testID="approval-put-as" variant="subhead" tone="secondary" selectable>{`On your question, as the agent put it: ${putAs}`}</Text> : null}
      <LongWords text={plainAnswer(text)} whole={whole}>
        {lines => (lines ? <Text testID="approval-answered" variant="body" selectable numberOfLines={lines}>{plainAnswer(text)}</Text> : <AgentWords text={text} />)}
      </LongWords>
    </TalkRow>
  );
}

/** An agent's words as Markdown, at the card's text size. The person's own are never Markdown. */
function AgentWords({ text }: { text: string }) {
  const theme = useTheme();
  const { colors } = theme;
  // No picture loads from the network, and only web links open.
  const renderer = useLinkRenderer(undefined, { linked: true });
  const line = { color: colors.text, fontSize: 16 * theme.uiScale, lineHeight: 24 * theme.uiScale };
  const title = { ...line, fontWeight: '600' as const, marginVertical: 0, paddingBottom: 0, borderBottomWidth: 0 };
  const fill = colors.skeleton;
  const words = useMarkdown(answerMarkdown(text), { colorScheme: theme.scheme, renderer, styles: {
    text: line, li: line, strong: line, em: line, strikethrough: line,
    link: { ...line, color: colors.accentText, fontStyle: 'normal' },
    codespan: { color: colors.text, backgroundColor: fill, fontFamily: monoFontFamily, fontSize: 14 * theme.uiScale, fontStyle: 'normal', fontWeight: '400' },
    code: { backgroundColor: fill, borderRadius: 8, padding: 10 },
    codeText: { color: colors.text, fontSize: 13 * theme.uiScale, lineHeight: 20 * theme.uiScale, fontFamily: monoFontFamily },
    paragraph: { paddingVertical: 0 },
    h1: title, h2: title, h3: title, h4: title, h5: title, h6: title,
    table: { borderColor: colors.border },
    hr: { borderBottomColor: colors.border },
  } });
  return <View testID="approval-answered" style={styles.answer}>{words}</View>;
}

/** The agent's place in the talk while the person's words wait on it. */
function Status({ line, item }: { line: TalkLine; item: NotifyItem }) {
  const { colors } = useTheme();
  const warning = line.tone === 'warning';
  return (
    <TalkRow mark={<AgentMark item={item} />}>
      <View testID="approval-talk-status" accessibilityLiveRegion="polite" style={styles.status}>
        <Text variant="rowValue" tone="secondary" style={[styles.shrink, warning && { color: colors.warning }]}>{line.text}</Text>
        <View style={styles.moving}>
          {line.moving ? <WorkingRing size={13} /> : warning ? <Icon ios="exclamationmark.circle" android="error" size={15} color={colors.warning} /> : <Icon ios="clock" android="schedule" size={15} />}
        </View>
      </View>
    </TalkRow>
  );
}

function Round({ round, item, now, whole }: { round: ApprovalRound; item: NotifyItem; now: number; whole: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {round.said ? <You approval={item.id} text={round.said} /> : null}
      <Answer item={item} by={round.by} at={rowTime(round.at, now)} putAs={round.putAs} text={round.lines.join('\n')} whole={whole} />
      {round.summary ? (
        <TalkRow small mark={<Icon ios="pencil" android="edit" size={16} />}>
          <Text testID="approval-see-changes" variant="rowValue" tone="muted" accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
            {`${round.summary} · `}<Text variant="rowValue" tone="accent">{`${open ? 'Hide' : 'See'} what changed`}</Text>
          </Text>
          {open ? <View testID="approval-diff" style={styles.changes}>{round.changes.map((change, index) => <Change key={index} change={change} />)}</View> : null}
        </TalkRow>
      ) : null}
    </>
  );
}

function Change({ change: { kind, label, was, words } }: { change: VersionChange }) {
  const { colors } = useTheme();
  return (
    <View accessible style={styles.change}>
      <Text variant="subhead" tone="muted" style={styles.kind}>{kind}</Text>
      <Text variant="subhead" tone="secondary" style={styles.fill}>
        {was !== undefined ? <><Text variant="subhead" tone="muted" style={styles.gone}>{was}</Text>{kind === 'Renamed' ? ' to ' : ' with '}</> : null}
        <Text variant="subhead" style={styles.bold}>{label}</Text>
        {words ? <>{` ${words.before}`}<Text variant="subhead" style={{ color: colors.success, backgroundColor: withAlpha(colors.success, 0.12) }}>{words.added.trim()}</Text>{` ${words.after}`}</> : null}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  bold: { fontWeight: '600' },
  lead: { width: LINE, height: 16, marginLeft: (MARK - LINE) / 2 },
  row: { flexDirection: 'row', gap: GAP },
  rail: { width: MARK, alignItems: 'center' },
  line: { flex: 1, width: LINE, minHeight: 8, marginVertical: 4 },
  mark: { width: MARK, height: MARK, alignItems: 'center', justifyContent: 'center' },
  small: { height: 22 },
  round: { borderRadius: MARK / 2 },
  words: { flex: 1, minWidth: 0, gap: 2, paddingTop: 3, paddingBottom: 16 },
  answer: { gap: 8 },
  long: { gap: 2 },
  // Outside the layout, so it never lengthens the page; a height here would also limit the lines counted.
  counted: { position: 'absolute', left: 0, right: 0, top: 0, opacity: 0 },
  smallWords: { paddingTop: 1, paddingBottom: 12 },
  you: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth * 2, paddingHorizontal: 14, paddingVertical: 10, gap: 2, marginTop: -3 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 22 },
  moving: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
  add: { flexDirection: 'row', alignItems: 'center', gap: GAP, minHeight: 44 },
  plus: { borderRadius: MARK / 2, borderWidth: 1, borderStyle: 'dashed' },
  changes: { gap: 8, marginTop: 6 },
  change: { flexDirection: 'row', gap: 12 },
  kind: { width: 84 },
  gone: { textDecorationLine: 'line-through' },
});
