import { memo, useEffect, useState, type ReactNode } from 'react';
import * as Clipboard from 'expo-clipboard';
import { ActivityIndicator, Image, Pressable, StyleSheet, View, type AccessibilityActionEvent, type TextStyle, type ViewStyle } from 'react-native';
import { useMarkdown } from 'react-native-marked';

import { splitAttached } from '@shared/attachedFiles';
import { referenceSegments } from '@shared/composerMentions';
import { deviceMarkerOf } from '@shared/deviceMarker';
import type { PlanEntry, StepGroup, WorkerNote } from '@shared/chatTabPresentation';
import { describeChatContent } from '@shared/agentChatPresentation';
import { pictureBox, picturesOf, sentParts, type ChatPicture } from '@shared/chatPictures';
import { planEntryKeys } from '@shared/chatTabPresentation';
import { userMarkdown } from '@shared/chatTabMarkdown';
import type { ApprovalLineSaid } from '@shared/notifyTabLines';
import type { AgentChatMessage } from '@shared/types/agentChat';
import type { NotifyItem } from '@shared/types/notify';
import type { SessionFile } from '@shared/types/sessionFiles';

import { monoFontFamily, useTheme } from '@/theme';
import { Icon, pressedOpacity, SelectableText, Skeleton, Text } from '@/ui';

import { CommentFiles } from '../approvals/CommentFiles';
import { MessageLongPress, SidewaysScroll, useLinkRenderer } from '../links/LinkMenu';

import { CHAT_LINE_HEIGHT, MARKDOWN_LINES } from './chatLine';
import { fingerMoved } from './fingerMoved';
import { messageMenu } from './messageMenu';

import type { ChatRow } from './chatRows';

export interface ChatRowActions {
  onEditMessage?: (message: AgentChatMessage) => void;
  /** Opens or closes a turn, by its ID, or a step, by its row's key. */
  onToggle: (key: string) => void;
  /** Opens the phone's Diff view; a diff never renders in the thread by itself. */
  onViewDiff?: (path: string) => void;
  onOpenWorker?: (paneId: string) => void;
  /** Opens the approval a line is about. */
  onOpenApproval?: (itemId: string) => void;
  /** Opens a device tab, from a device_open step's Open. */
  onOpenDevice?: (panelId: string) => void;
  /** The agent's skills, marked in sent messages. */
  skills?: ReadonlySet<string>;
  /** The computer can't be reached: nothing here is shown as still running. */
  offline?: boolean;
  /** Opens a file a sent message names. */
  onOpenFile?: (path: string) => void;
  /** Opens one of a message's pictures full screen, the others a swipe away. */
  onOpenPicture: (pictures: readonly ChatPicture[], at: number) => void;
  /** Opens a message's text to select part of it. */
  onSelectText: (text: string) => void;
  /** Draws a `block` row (a fenced block in a language the screen registered). */
  renderBlock?: (language: string, content: string) => ReactNode;
  /** Draws an `approval` row: a Session's approval, answered in place. */
  renderApproval?: (item: NotifyItem) => ReactNode;
  /** Draws a `files` row: cards of files added to a Session, and how many more there are. */
  renderFiles?: (files: readonly SessionFile[], more: number) => ReactNode;
}

/** A reply's Markdown; `copy` is what its menu copies. */
function Markdown({ text, copy = text, actions }: { text: string; copy?: string; actions: ChatRowActions }) {
  const theme = useTheme();
  const menu = messageMenu(copy, actions.onSelectText);
  const renderer = useLinkRenderer(renderCodeBlock, { message: menu.accessibility });
  const content = useMarkdown(text, { colorScheme: theme.scheme, renderer, styles: {
    ...MARKDOWN_LINES,
    text: { color: theme.chat.foreground, fontSize: 16 * theme.uiScale, lineHeight: CHAT_LINE_HEIGHT * theme.uiScale },
    link: { ...MARKDOWN_LINES.link, color: theme.chat.foreground, textDecorationLine: 'underline' },
    codespan: { ...MARKDOWN_LINES.codespan, color: theme.chat.foreground, backgroundColor: theme.chat.muted, fontFamily: monoFontFamily, fontSize: 14 * theme.uiScale, fontStyle: 'normal', fontWeight: '400' },
    code: { backgroundColor: theme.chat.muted, borderRadius: 8, padding: 10 },
    codeText: { ...MARKDOWN_LINES.codeText, color: theme.chat.foreground, fontSize: 12 * theme.uiScale, fontFamily: monoFontFamily },
    // The parts of a reply stand apart by the list's own gap, and add none above or below it.
    paragraph: { paddingVertical: 0 },
    h1: { ...MARKDOWN_LINES.h1, marginVertical: 0 }, h2: { ...MARKDOWN_LINES.h2, marginVertical: 0 }, h3: { ...MARKDOWN_LINES.h3, marginVertical: 0 },
    h4: { ...MARKDOWN_LINES.h4, marginVertical: 0 }, h5: { ...MARKDOWN_LINES.h5, marginVertical: 0 }, h6: { ...MARKDOWN_LINES.h6, marginVertical: 0 },
  } });
  // Not one element to a screen reader: its links are reached on their own.
  // A table or code block takes the long press itself, inside the part that scrolls sideways.
  return <Pressable testID="chat-reply" accessible={false} cancelable={menu.cancelable} onLongPress={menu.onLongPress} style={styles.reply}>
    <MessageLongPress value={menu.onLongPress}>{content}</MessageLongPress>
  </Pressable>;
}

const renderCodeBlock = (code: string, key: string, containerStyle?: ViewStyle, textStyle?: TextStyle) => <CodeBlock key={key} code={code} containerStyle={containerStyle} textStyle={textStyle} />;

/** A fenced code block with Copy in its top right corner; long lines scroll sideways under it. */
function CodeBlock({ code, containerStyle, textStyle }: { code: string; containerStyle?: ViewStyle; textStyle?: TextStyle }) {
  const theme = useTheme();
  return <View testID="chat-code-block" style={[styles.codeBlock, { borderRadius: containerStyle?.borderRadius }]}>
    <SidewaysScroll contentContainerStyle={[containerStyle, styles.codeContent]}>
      {/* The library's own wrapper: a Text straight inside a horizontal ScrollView can't be measured. */}
      <View><SelectableText selectable style={textStyle}>{code}</SelectableText></View>
    </SidewaysScroll>
    <View style={[styles.codeCopy, { backgroundColor: theme.chat.muted }]}>
      <CopyAction testID="chat-copy-code" label="Copy code" text={code} />
    </View>
  </View>;
}

/** Copies a code block; the icon turns into a check for a moment (D-140). */
function CopyAction({ label, text, testID }: { label: string; text: string; testID: string }) {
  const theme = useTheme();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 1500);
    return () => clearTimeout(timer);
  }, [state]);
  const done = state === 'copied';
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={done ? 'Copied' : undefined}
    onPress={() => { Clipboard.setStringAsync(text).then(() => setState('copied'), () => setState('failed')); }} hitSlop={6}
    android_ripple={{ color: theme.chat.border, borderless: true, radius: 22 }} style={({ pressed }) => [styles.copy, { opacity: pressedOpacity(pressed) }]}>
    <Icon ios={done ? 'checkmark' : state === 'failed' ? 'xmark' : 'doc.on.doc'} android={done ? 'check' : state === 'failed' ? 'close' : 'content_copy'} size={15}
      color={done ? theme.colors.success : state === 'failed' ? theme.colors.danger : theme.chat.mutedForeground} />
  </Pressable>;
}

/**
 * The person's message. A tap shows when it was sent for a moment (D-202), or opens the picture it is on;
 * a long press opens Copy and Select text (`messageMenu`), when it has any.
 */
function UserBubble({ message, at, sending, actions }: { message: AgentChatMessage; at?: string; sending?: boolean; actions: ChatRowActions }) {
  const theme = useTheme();
  const parts = sentParts(message);
  const pictures = picturesOf(parts);
  const text = userMarkdown({ id: message.id, user: message, items: [], running: false });
  const edit = message.editable && actions.onEditMessage ? () => actions.onEditMessage?.(message) : undefined;
  const menu = text ? messageMenu(text, actions.onSelectText, edit) : undefined;
  const [shown, setShown] = useState(false);
  const [finger] = useState(fingerMoved);
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(false), 3000);
    return () => clearTimeout(timer);
  }, [shown]);
  const open = (picture: ChatPicture) => { if (!finger.moved()) actions.onOpenPicture(pictures, pictures.indexOf(picture)); };
  // A screen reader takes the bubble as one element, so its pictures open from its actions.
  const accessibility = pictures.length === 0 ? menu?.accessibility : {
    accessibilityActions: [{ name: 'pictures', label: pictures.length > 1 ? 'Open pictures' : 'Open picture' }, ...menu?.accessibility.accessibilityActions ?? []],
    onAccessibilityAction: (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === 'pictures') actions.onOpenPicture(pictures, 0);
      else menu?.accessibility.onAccessibilityAction(event);
    },
  };
  return <Pressable testID={sending ? 'chat-sending-message' : 'chat-user-message'} accessibilityValue={sending ? { text: 'Sending' } : undefined} accessibilityHint={at ? 'Tap to see when it was sent' : undefined} disabled={!at && !menu && pictures.length === 0} onPress={at ? () => { if (!finger.moved()) setShown(!shown); } : undefined} {...finger.touch} cancelable={menu?.cancelable} onLongPress={menu?.onLongPress} {...accessibility} style={styles.userRow}>
    <View style={[styles.user, { backgroundColor: theme.colors.bubble, opacity: sending ? 0.6 : 1 }]}>{parts.map((part, index) => 'text' in part
      ? <UserText key={index} text={part.text} actions={actions} />
      : <UserPictures key={index} pictures={part.pictures} onOpen={open} onLongPress={menu?.onLongPress} />)}</View>
    {shown && <Text accessibilityLiveRegion="polite" variant="footnote" style={{ color: theme.chat.mutedForeground, textAlign: 'right' }}>{at}</Text>}
  </Pressable>;
}

/** One picture whole; several as equal squares in rows that fill the bubble, with no measuring. */
function UserPictures({ pictures, onOpen, onLongPress }: { pictures: readonly ChatPicture[]; onOpen: (picture: ChatPicture) => void; onLongPress?: () => void }) {
  const { chat } = useTheme();
  const count = pictures.length;
  const box = count === 1 ? pictureBox(pictures[0], LARGEST_PICTURE) : undefined;
  const drawn = pictures.map((picture, index) => <Pressable key={index} testID={`chat-picture-${index}`} cancelable={false} onPress={() => onOpen(picture)} onLongPress={onLongPress}
    style={({ pressed }) => [box ? { width: box.width, maxWidth: '100%', aspectRatio: box.width / box.height } : styles.thumbnail, { opacity: pressedOpacity(pressed) }]}>
    <Image accessibilityLabel={count === 1 ? 'Attached image' : `Attached image ${index + 1} of ${count}`} source={{ uri: picture.src }} style={[styles.picture, { resizeMode: box ? 'contain' : 'cover', backgroundColor: chat.muted }]} />
  </Pressable>);
  if (box) return drawn[0];
  return <View style={[styles.thumbnails, { width: thumbnailsWidth(count) }]}>
    {drawn}
    {/* Empty places, so the last row's pictures stay the others' size; a row of only these has no height. */}
    {Array.from({ length: Math.min(count, MOST_PER_ROW) - 1 }, (_, index) => <View key={`place-${index}`} style={styles.place} />)}
  </View>;
}

/**
 * What the person did on an approval, as the desktop draws it: a quiet line with the card's title,
 * which a tap opens, and their words under it. Copy takes the line as the agent got it.
 */
function ApprovalSaid({ said, text, actions }: { said: ApprovalLineSaid; text: string; actions: ChatRowActions }) {
  const theme = useTheme();
  const menu = messageMenu(text, actions.onSelectText);
  const [finger] = useState(fingerMoved);
  const color = theme.chat.mutedForeground;
  const { itemId } = said;
  const { onOpenApproval } = actions;
  const open = itemId && onOpenApproval ? () => { if (!finger.moved()) onOpenApproval(itemId); } : undefined;
  const { words, files } = splitAttached(said.words);
  const picked = said.picked && `Picked ${said.picked}`;
  const line = <Pressable testID="chat-approval-said" accessibilityRole={open && 'button'} accessibilityLabel={[`${said.lead} ${said.title}`, words, ...files.map(file => file.name), picked].filter(Boolean).join('. ')} accessibilityHint={open && 'Opens the approval'}
    onPress={open} {...finger.touch} cancelable={menu.cancelable} onLongPress={menu.onLongPress} {...menu.accessibility}>
    <View style={styles.saidHead}>
      <View style={styles.stepIcon}><Icon ios="arrowshape.turn.up.left" android="reply" size={15} color={color} /></View>
      <Text variant="rowDetail" numberOfLines={1} style={{ color, flexShrink: 1 }}>{said.lead} <Text variant="rowDetail" style={{ color, fontWeight: '600' }}>{said.title}</Text></Text>
    </View>
    {(words || picked) && <View style={[styles.saidBody, { borderLeftColor: theme.chat.border }]}>
      {words ? <Text variant="subhead" style={{ color: theme.chat.foreground, opacity: 0.85 }}>{words}</Text> : null}
      {picked && <Text variant="rowDetail" style={{ color }}>{picked}</Text>}
    </View>}
  </Pressable>;
  if (files.length === 0) return line;
  // Beside the line, not inside it: a chip has a tap of its own.
  return <View>{line}<View style={[styles.saidBody, { borderLeftColor: theme.chat.border }]}><CommentFiles approval={itemId} files={files} /></View></View>;
}

/** A line about an approval whose record doesn't give it in parts: one quiet line, its text as typed. */
function PaneLine({ text, actions }: { text: string; actions: ChatRowActions }) {
  const theme = useTheme();
  const menu = messageMenu(text, actions.onSelectText);
  const color = theme.chat.mutedForeground;
  return <Pressable testID="chat-pane-line" accessibilityLabel={`Pane: ${text}`} cancelable={menu.cancelable} onLongPress={menu.onLongPress} {...menu.accessibility} style={styles.paneLine}>
    <View style={styles.stepIcon}><Icon ios="arrowshape.turn.up.left" android="reply" size={15} color={color} /></View>
    <Text variant="rowDetail" style={{ color, flexShrink: 1 }}><Text variant="rowDetail" style={{ color, fontWeight: '600' }}>Pane </Text>{text}</Text>
  </Pressable>;
}

/** Pane's notice that events wait: the same quiet line, and nothing to copy, since the agent got other text. */
function NewsLine({ text }: { text: string }) {
  const color = useTheme().chat.mutedForeground;
  return <View testID="chat-news-line" accessible accessibilityLabel={`Pane ${text}`} style={styles.paneLine}>
    <View style={styles.stepIcon}><Icon ios="bell" android="notifications" size={15} color={color} /></View>
    <Text variant="rowDetail" style={{ color, flexShrink: 1 }}><Text variant="rowDetail" style={{ color, fontWeight: '600' }}>Pane </Text>{text}</Text>
  </View>;
}

const NO_SKILLS: ReadonlySet<string> = new Set();

/** A sent message's text with its references marked; a tap on a file opens it. */
function UserText({ text, actions }: { text: string; actions: ChatRowActions }) {
  const theme = useTheme();
  const tint = { color: theme.chat.foreground, backgroundColor: theme.chat.mark };
  return <Text style={{ color: theme.chat.foreground, lineHeight: CHAT_LINE_HEIGHT }}>{referenceSegments(text, actions.skills ?? NO_SKILLS).map(segment => {
    const { reference } = segment;
    if (!reference) return segment.text;
    if (reference.kind !== 'file' || !actions.onOpenFile) return <Text key={segment.start} style={tint}>{segment.text}</Text>;
    return <Text key={segment.start} testID={`chat-open-file-${reference.path}`} accessibilityRole="link" style={tint} onPress={() => actions.onOpenFile!(reference.path)}>{segment.text}</Text>;
  })}</Text>;
}

const STEP_ICONS = {
  explore: { ios: 'eye', android: 'visibility' },
  edit: { ios: 'pencil', android: 'edit' },
  run: { ios: 'apple.terminal', android: 'terminal' },
  think: { ios: 'brain', android: 'psychology' },
  other: { ios: 'wrench.and.screwdriver', android: 'build' },
} as const;
const VERBS = { explore: ['Exploring', 'Explored'], edit: ['Edit', 'Edited'], run: ['Run', 'Ran'], think: ['Thinking', 'Thought'], other: ['Using', 'Used'] } as const;

function StepLine({ group, open, onToggle, actions }: { group: StepGroup; open: boolean; onToggle: () => void; actions: ChatRowActions }) {
  const theme = useTheme();
  const running = group.steps.some(step => step.status === 'pending' || step.status === 'in_progress');
  const failed = group.steps.some(step => step.status === 'failed');
  const single = group.steps.length === 1 ? group.steps[0] : undefined;
  const label = group.kind === 'run' && single ? single.command ?? group.label : group.label;
  const output = single?.output;
  const icon = STEP_ICONS[group.kind];
  const device = single?.status === 'completed' ? deviceMarkerOf(output) : undefined;
  if (device) {
    return <View testID="chat-step-device" style={styles.stepLine}>
      <View style={styles.stepIcon}><Icon ios="iphone" android="smartphone" size={15} color={theme.chat.mutedForeground} /></View>
      <Text variant="subhead" style={[styles.verb, { color: theme.chat.foreground }]}>Opened</Text>
      <Text variant="subhead" numberOfLines={1} style={[styles.stepLabel, { color: theme.chat.mutedForeground }]}>{[device.name, device.os, device.machine].filter(Boolean).join(' · ')}</Text>
      {actions.onOpenDevice && <Pressable testID="chat-open-device" accessibilityRole="button" onPress={() => actions.onOpenDevice!(device.panelId)} hitSlop={10}><Text variant="footnote" style={{ color: theme.colors.accentText }}>Open</Text></Pressable>}
    </View>;
  }
  return <View testID={`chat-step-${group.kind}`}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${VERBS[group.kind][running ? 0 : 1]} ${label}`} accessibilityState={{ expanded: open }} disabled={!output && group.steps.length < 2} onPress={onToggle} style={styles.stepLine}>
      <View style={styles.stepIcon}><Icon ios={failed ? 'xmark.circle' : icon.ios} android={failed ? 'cancel' : icon.android} size={15} color={failed ? theme.colors.danger : theme.chat.mutedForeground} /></View>
      <Text variant="subhead" style={[styles.verb, { color: theme.chat.foreground }]}>{VERBS[group.kind][running ? 0 : 1]}</Text>
      <Text variant="subhead" numberOfLines={1} style={[styles.stepLabel, { color: theme.chat.mutedForeground, fontFamily: group.kind === 'run' || group.kind === 'edit' ? monoFontFamily : undefined }]}>{label}</Text>
      {group.kind === 'edit' && (group.added > 0 || group.removed > 0) && <Text variant="footnote" style={{ color: theme.colors.success }}>+{group.added} <Text variant="footnote" style={{ color: theme.colors.danger }}>−{group.removed}</Text></Text>}
      {group.kind === 'edit' && group.steps[0].path && actions.onViewDiff && <Pressable testID="chat-view-diff" accessibilityRole="button" onPress={() => actions.onViewDiff!(group.steps[0].path!)} hitSlop={10}><Text variant="footnote" style={{ color: theme.colors.accentText }}>View diff</Text></Pressable>}
    </Pressable>
    {(running && output) || open ? <View style={styles.details}>
      {group.steps.length > 1 && group.steps.map(step => <Text key={step.id} variant="footnote" numberOfLines={1} style={{ color: theme.chat.mutedForeground, fontFamily: monoFontFamily }}>{step.kind === 'run' ? step.command : step.path ?? step.title}</Text>)}
      {output ? <Text selectParts variant="caption" style={[styles.output, { color: theme.chat.foreground, backgroundColor: theme.chat.muted, fontFamily: monoFontFamily }]}>{running ? output.split('\n').slice(-8).join('\n') : output.slice(0, 8000)}</Text> : null}
    </View> : null}
  </View>;
}

function Todo({ entries }: { entries: PlanEntry[] }) {
  const theme = useTheme();
  const keys = planEntryKeys(entries);
  return <View testID="chat-todo" style={[styles.card, { borderColor: theme.chat.border }]}>
    <Text variant="subhead" style={{ color: theme.chat.foreground, fontWeight: '600' }}>To-do · {entries.filter(entry => entry.status === 'completed').length} of {entries.length} done</Text>
    {entries.map((entry, position) => <View key={keys[position]} style={styles.todoRow}>
      <Icon ios={entry.status === 'completed' ? 'checkmark.circle' : 'circle'} android={entry.status === 'completed' ? 'check_circle' : 'radio_button_unchecked'} size={16} color={theme.chat.mutedForeground} />
      <Text variant="subhead" style={{ color: entry.status === 'completed' ? theme.chat.mutedForeground : theme.chat.foreground, textDecorationLine: entry.status === 'completed' ? 'line-through' : 'none', flex: 1 }}>{entry.content}</Text>
    </View>)}
  </View>;
}

/** A worker the latest turn has news of, as one compact line with Open (D-201). */
function WorkerNoteRow({ note, onOpen }: { note: WorkerNote; onOpen?: (paneId: string) => void }) {
  const theme = useTheme();
  const { worker } = note;
  return <View testID={`chat-worker-${worker.paneId}`} style={styles.stepLine}>
    <Text variant="subhead" numberOfLines={1} style={{ color: worker.state === 'waiting' ? theme.colors.warning : theme.chat.mutedForeground, flexShrink: 1 }}>{note.text}</Text>
    {onOpen && worker.state !== 'missing' && <Pressable testID={`chat-worker-open-${worker.paneId}`} accessibilityRole="button" accessibilityLabel={`Open ${worker.name}`} onPress={() => onOpen(worker.paneId)} hitSlop={10}><Text variant="subhead" style={{ color: theme.colors.accentText }}>Open</Text></Pressable>}
  </View>;
}

/** Memoized: an unchanged row object (chatRows keeps them per turn) skips rendering. */
export const ChatRowView = memo(function ChatRowView({ row, actions }: { row: ChatRow; actions: ChatRowActions }) {
  const theme = useTheme();
  switch (row.kind) {
    case 'user': {
      return <UserBubble message={row.message} at={row.at} sending={row.sending} actions={actions} />;
    }
    case 'pane': return row.said ? <ApprovalSaid said={row.said} text={row.text} actions={actions} /> : <PaneLine text={row.text} actions={actions} />;
    case 'news': return <NewsLine text={row.text} />;
    case 'text': return <Markdown text={row.text} copy={row.copy} actions={actions} />;
    case 'time': return <Text testID="chat-turn-time" accessibilityLabel={row.full} variant="footnote" style={{ color: theme.chat.mutedForeground }}>{row.short}</Text>;
    case 'thought': return <Text variant="footnote" style={{ color: theme.chat.mutedForeground }} numberOfLines={3}>Thinking: {row.text}</Text>;
    case 'image': return <Image accessibilityLabel="Image from the agent" source={{ uri: `data:${row.mimeType};base64,${row.data}` }} style={styles.image} />;
    case 'steps': return <StepLine group={row.group} open={row.open} onToggle={() => actions.onToggle(row.key)} actions={actions} />;
    case 'fold': return <Pressable testID="chat-fold" accessibilityRole="button" accessibilityState={{ expanded: row.open }} disabled={!row.expandable} hitSlop={FOLD_SLOP} onPress={() => actions.onToggle(row.turnId)} style={styles.fold}>
      {/* On the replies' left edge, and the same size whatever it shows, so the summary never shifts. */}
      <View style={styles.stepIcon}>{row.waiting
        ? <Icon ios="exclamationmark.shield" android="shield" size={15} color={theme.colors.warning} />
        : row.running && !actions.offline ? <ActivityIndicator size="small" color={theme.chat.mutedForeground} style={styles.spinner} />
        : <Icon ios="sparkle" android="auto_awesome" size={16} color={theme.chat.mutedForeground} />}</View>
      <Text variant="rowDetail" numberOfLines={1} style={{ color: theme.chat.mutedForeground, flexShrink: 1 }}>{row.summary}</Text>
      {row.expandable && <Icon ios={row.open ? 'chevron.down' : 'chevron.right'} android={row.open ? 'expand_more' : 'chevron_right'} size={13} color={theme.chat.mutedForeground} />}
    </Pressable>;
    case 'plan': return <Todo entries={row.entries} />;
    case 'stopped': return <Text variant="footnote" style={{ color: theme.chat.mutedForeground, fontStyle: 'italic' }}>{row.text}</Text>;
    case 'worker': return <WorkerNoteRow note={row.note} onOpen={actions.onOpenWorker} />;
    case 'block': return actions.renderBlock?.(row.language, row.content) ?? <Markdown actions={actions} text={`\`\`\`${row.language}\n${row.content}\`\`\``} />;
    case 'notice': return <Text testID="chat-notice" variant="footnote" style={[styles.notice, { color: theme.chat.mutedForeground }]}>{row.text}</Text>;
    case 'approval': return actions.renderApproval?.(row.item) ?? null;
    case 'files': return actions.renderFiles?.(row.files, row.more) ?? null;
    case 'content': return <Text variant="footnote" numberOfLines={2} style={{ color: theme.chat.mutedForeground }}>{describeChatContent(row.content).label}</Text>;
  }
});

/**
 * Two turns of bones in the transcript's footprint while a conversation it never showed loads:
 * a user bubble (the bubble's radius and height for one line), then the reply's text lines.
 */
export function ChatRowsSkeleton() {
  const { chat } = useTheme();
  const bubble = (width: `${number}%`) => <Skeleton width={width} height={USER_BUBBLE_HEIGHT} radius={styles.user.borderRadius} style={[styles.boneBubble, { backgroundColor: chat.muted }]} />;
  const reply = (widths: `${number}%`[]) => <View>
    {widths.map((width, index) => <Skeleton key={index} width={width} height={14} radius={4} style={[styles.boneLine, { backgroundColor: chat.muted }]} />)}
  </View>;
  return <>
    {bubble('62%')}
    {reply(['100%', '94%', '58%'])}
    {bubble('44%')}
    {reply(['100%', '46%'])}
  </>;
}

/** One line of body text (24) inside the user bubble's vertical padding (9 + 9). */
const USER_BUBBLE_HEIGHT = 42;

/** The approved drawing's measures (round 2): the conversation's side margin and top, and the one gap between everything in it. */
export const CHAT_LIST = { side: 18, top: 14, gap: 13 } as const;

/** A fold's line is as tall as its text; with the gaps around it a thumb still has 44 pt. */
const FOLD_SLOP = CHAT_LIST.gap;

const LARGEST_PICTURE = { width: 220, height: 220 };
/** Three thumbnails fit the bubble of a 360 pt phone. */
const THUMBNAIL = 76;
const THUMBNAIL_GAP = 4;
/** What a thumbnail grows to when one row holds them all. */
const THUMBNAIL_ROOMY = 116;
/** The widest bubble, a tablet's, holds no more. */
const MOST_PER_ROW = 12;

/** The width `count` thumbnails would take in one row, short of room for one more: a narrower bubble wraps them. */
function thumbnailsWidth(count: number): number {
  return Math.min(count * THUMBNAIL_ROOMY, (count + 1) * THUMBNAIL) + (count - 1) * THUMBNAIL_GAP;
}

const styles = StyleSheet.create({
  userRow: { alignSelf: 'flex-end', alignItems: 'flex-end', maxWidth: '84%', gap: 2 },
  user: { borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9, gap: 6 },
  reply: { gap: CHAT_LIST.gap },
  copy: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start' },
  // The block clips its corners, so the code scrolling under Copy never shows past them.
  codeBlock: { overflow: 'hidden' },
  // Room for Copy at the end of the longest line, and for its whole touch target on a one-line block.
  codeContent: { paddingRight: 44, minHeight: 44 },
  codeCopy: { position: 'absolute', top: 0, right: 0, borderBottomLeftRadius: 8 },
  // The bottom margin makes up for the last row's.
  thumbnails: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', maxWidth: '100%', columnGap: THUMBNAIL_GAP, marginBottom: -THUMBNAIL_GAP },
  thumbnail: { flexGrow: 1, flexBasis: THUMBNAIL, aspectRatio: 1, marginBottom: THUMBNAIL_GAP },
  place: { flexGrow: 1, flexBasis: THUMBNAIL },
  picture: { width: '100%', height: '100%', borderRadius: 10 },
  image: { width: 220, height: 160, borderRadius: 10, resizeMode: 'cover' },
  saidHead: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 24 },
  // The rule runs down from the middle of the 16 pt icon; the words start under the title.
  saidBody: { marginLeft: 7.5, paddingLeft: 14.5, borderLeftWidth: 1 },
  paneLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 7 },
  fold: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 20 },
  // UIKit's small spinner is 20 pt.
  spinner: { transform: [{ scale: 0.8 }] },
  stepLine: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 },
  stepIcon: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
  verb: { fontWeight: '600' },
  stepLabel: { flexShrink: 1 },
  details: { marginLeft: 26, gap: 4, paddingBottom: 6 },
  output: { padding: 8, borderRadius: 8, overflow: 'hidden' },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 12, gap: 6 },
  todoRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  notice: { alignSelf: 'center', textAlign: 'center', paddingVertical: 2 },
  // A user bubble sits on the right.
  boneBubble: { alignSelf: 'flex-end' },
  // 14 pt bars on the reply's 24 pt lines.
  boneLine: { marginVertical: 5 },
});
