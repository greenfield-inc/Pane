import * as Clipboard from 'expo-clipboard';
import { cloneElement, createContext, createElement, isValidElement, use, useState, type ReactNode } from 'react';
import { Dimensions, Platform, Pressable, Text as RNText, ScrollView, View, type ImageStyle, type ScrollViewProps, type StyleProp, type TextProps, type TextStyle, type ViewStyle } from 'react-native';
import { Renderer } from 'react-native-marked';

import type { RunpanePanelOpenRequest, RunpanePanelOpenResult } from '@shared/types/runpaneOrchestration';

import { useInvokeMutation, useReadOnlyHost } from '@/daemon';
import { ApprovalMentions, type ApprovalMentionsValue } from '@/features/approvals/ApprovalMentions';
import { qnSegments } from '@/features/approvals/sessionApprovals';
import { shareText } from '@/features/share/share';
import { useTheme } from '@/theme';
import { SelectableText, showActionMenu, toastFailure, type MenuAction } from '@/ui';

import { LINK_ACTION_LABELS, linkActions, type LinkAction } from './linkActions';
import { openOutside } from './openOutside';

const LINK_ACTION_ICONS = {
  pane: { ios: 'rectangle.split.2x1', android: 'open_in_new' },
  browser: { ios: 'safari', android: 'open_in_browser' },
  copy: { ios: 'doc.on.doc', android: 'content_copy' },
  share: { ios: 'square.and.arrow.up', android: 'share' },
} as const satisfies Record<LinkAction, MenuAction['icon']>;

/** The Pane whose tabs are on screen: Open in Pane opens a link there. */
export const LinkPane = createContext<string | undefined>(undefined);

/** The long press of the message a document is drawn in, when the message has one. */
export const MessageLongPress = createContext<(() => void) | undefined>(undefined);

/**
 * Content wider than the screen, dragged sideways. On iOS a scroll view never scrolls while a view
 * around it holds the touch, and a message's long press holds it from the moment a finger lands, so
 * the press is taken here, inside the scroll view. Not cancelled by a scroll on iOS (the chat reports
 * one whenever it redraws, as `messageMenu` says); on Android a press that can't be cancelled stops
 * the scroll view around it.
 */
export function SidewaysScroll({ children, contentContainerStyle, testID, onLayout }: { children: ReactNode; contentContainerStyle?: StyleProp<ViewStyle>; testID?: string; onLayout?: ScrollViewProps['onLayout'] }) {
  const onLongPress = use(MessageLongPress);
  return (
    <ScrollView testID={testID} horizontal contentContainerStyle={contentContainerStyle} onLayout={onLayout}>
      {onLongPress ? <Pressable accessible={false} cancelable={Platform.OS !== 'ios'} onLongPress={onLongPress}>{children}</Pressable> : children}
    </ScrollView>
  );
}

/** A table's column: a little under half the width it has, as the library draws them, so part of a third column shows past the edge. */
const columnWidth = (width: number) => Math.floor(width * (1.3 / 3));

/** A Markdown table, the library's look, its columns sized to the width it is drawn in rather than the window's. */
function MarkdownTable({ header, rows, tableStyle, rowStyle, cellStyle }: { header: ReactNode[][]; rows: ReactNode[][][]; tableStyle?: ViewStyle; rowStyle?: ViewStyle; cellStyle?: ViewStyle }) {
  const [shown, setShown] = useState<number>();
  const width = columnWidth(shown ?? Dimensions.get('window').width);
  const borderWidth = tableStyle?.borderWidth ?? 0;
  const borderColor = tableStyle?.borderColor;
  const line = (cells: ReactNode[][], key: string) => (
    <View key={key} style={rowStyle}>
      {cells.map((cell, index) => <View key={index} style={{ width, justifyContent: 'center', borderTopWidth: borderWidth, borderRightWidth: borderWidth, borderColor }}><View style={cellStyle}>{cell}</View></View>)}
    </View>
  );
  return (
    <SidewaysScroll testID="markdown-table" onLayout={event => setShown(event.nativeEvent.layout.width)}>
      <View style={{ borderLeftWidth: borderWidth, borderBottomWidth: borderWidth, borderColor }}>
        {line(header, 'header')}
        {rows.map((row, index) => line(row, `row-${index}`))}
      </View>
    </SidewaysScroll>
  );
}

/** Draws a fenced code block in place of the library's; `key` is unique within the document. */
export type CodeBlockRenderer = (code: string, key: string, containerStyle?: ViewStyle, textStyle?: TextStyle) => ReactNode;

const WEB_LINK = /^https?:\/\//iu;
/** A picture inside the document itself. Not SVG, which can load others. */
const INLINE_PICTURE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/iu;

/** How a linked document's words are drawn where a picture or another app's link would be. */
interface LinkedLook {
  text: TextStyle;
  link: TextStyle;
}

/** A Session's open Q-n, and how a mention of one is drawn. */
interface MentionLinks extends ApprovalMentionsValue {
  style: TextStyle;
}

/**
 * The library draws every piece of text as a React Native `Text`, which on iOS only offers Copy for
 * the whole block. Swapped for `SelectableText`, a long press selects part of it.
 */
function toSelectable(node: ReactNode): ReactNode {
  return isValidElement<TextProps>(node) && node.type === RNText ? createElement(SelectableText, { ...node.props, key: node.key }) : node;
}

/**
 * Markdown whose text the person can select part of (`select`), with links that open in the phone's browser on a tap and offer the link menu on a long press.
 * In a Session, a "Q-n" in running text (plain, bold, italic, struck or a heading; never code or a
 * link's own text) opens that Session's open approval.
 */
class LinkMenuRenderer extends Renderer {
  private codeBlocks = 0;
  private mentionCount = 0;

  /** Draws text as `SelectableText`: neither a message with its own long-press menu nor a file preview. */
  private readonly select: boolean;

  constructor(private readonly onLongPress: (url: string) => void, private readonly renderCode?: CodeBlockRenderer, private readonly mentions?: MentionLinks, private readonly message?: Pick<TextProps, 'accessibilityActions' | 'onAccessibilityAction'>, private readonly linked?: LinkedLook, selectable = true, private readonly windowTables = false) {
    super({ selectable: !message });
    this.select = selectable && !message;
  }

  /** A node of the library's, made selectable in part when `select` is on. */
  private drawn(node: ReactNode): ReactNode {
    return this.select ? toSelectable(node) : node;
  }

  /** A string's Q-n mentions as links; anything else (already drawn children, text naming none) as it came. */
  private withMentions(children: string | ReactNode[]): string | ReactNode[] {
    const mentions = this.mentions;
    if (!mentions || typeof children !== 'string') return children;
    const segments = qnSegments(children, mentions.targets);
    if (!segments.some(segment => segment.qn)) return children;
    return segments.map(segment => {
      const target = segment.qn ? mentions.targets.get(segment.qn) : undefined;
      if (!target) return segment.text;
      // A tap opens the approval; a long press starts a selection, as on the words around it.
      const MentionText = this.select ? SelectableText : RNText;
      return (
        <MentionText
          key={`mention-${this.mentionCount++}`}
          testID={`chat-open-approval-${segment.qn}`}
          accessibilityRole="link"
          accessibilityLabel={`${segment.qn}, open this approval`}
          selectable={this.select ? undefined : false}
          style={mentions.style}
          onPress={() => mentions.open(target)}
        >
          {segment.text}
        </MentionText>
      );
    });
  }

  /** A message's own accessibility actions, on each text a screen reader stops at. */
  private withActions(node: ReactNode): ReactNode {
    return this.message && isValidElement<TextProps>(node) ? cloneElement(node, this.message) : node;
  }

  override text(text: string | ReactNode[], styles?: TextStyle): ReactNode {
    return this.withActions(this.drawn(super.text(this.withMentions(text), styles)));
  }

  override strong(children: string | ReactNode[], styles?: TextStyle): ReactNode {
    return this.drawn(super.strong(this.withMentions(children), styles));
  }

  override em(children: string | ReactNode[], styles?: TextStyle): ReactNode {
    return this.drawn(super.em(this.withMentions(children), styles));
  }

  override del(children: string | ReactNode[], styles?: TextStyle): ReactNode {
    return this.drawn(super.del(this.withMentions(children), styles));
  }

  override heading(text: string | ReactNode[], styles?: TextStyle): ReactNode {
    return this.withActions(this.drawn(super.heading(this.withMentions(text), styles)));
  }

  override codespan(text: string, styles?: TextStyle): ReactNode {
    return this.drawn(super.codespan(text, styles));
  }

  override escape(text: string, styles?: TextStyle): ReactNode {
    return this.drawn(super.escape(text, styles));
  }

  override html(text: string | ReactNode[], styles?: TextStyle): ReactNode {
    return this.drawn(super.html(text, styles));
  }

  override br(): ReactNode {
    return this.drawn(super.br());
  }

  override code(text: string, language?: string, containerStyle?: ViewStyle, textStyle?: TextStyle): ReactNode {
    const key = `code-${this.codeBlocks++}`;
    if (this.renderCode) return this.renderCode(text, key, containerStyle, textStyle);
    if (!this.select) return super.code(text, language, containerStyle, textStyle);
    // The library's block, with its text selectable in part. The View lets the Text be measured inside a horizontal ScrollView.
    return <SidewaysScroll key={key} contentContainerStyle={containerStyle}><View><SelectableText selectable style={textStyle}>{text}</SelectableText></View></SidewaysScroll>;
  }

  /** The library's table, in a `SidewaysScroll` so a message's long press doesn't stop it scrolling. */
  override table(header: ReactNode[][], rows: ReactNode[][][], tableStyle?: ViewStyle, rowStyle?: ViewStyle, cellStyle?: ViewStyle): ReactNode {
    if (this.windowTables) return super.table(header, rows, tableStyle, rowStyle, cellStyle);
    return <MarkdownTable key={this.getKey()} header={header} rows={rows} tableStyle={tableStyle} rowStyle={rowStyle} cellStyle={cellStyle} />;
  }

  override link(children: string | ReactNode[], href: string, styles?: TextStyle, title?: string): ReactNode {
    if (this.linked && !WEB_LINK.test(href)) return super.text(children, { ...styles, ...this.linked.text });
    const node = this.drawn(super.link(children, href, styles, title));
    // A link's long press is the menu's: it never starts a text selection (`selectable: false` says so to Android's Text).
    return isValidElement<TextProps>(node) ? cloneElement(node, { selectable: false, accessibilityHint: 'Long press for more options', onLongPress: () => this.onLongPress(href) }) : node;
  }

  override image(uri: string, alt?: string, style?: ImageStyle, title?: string): ReactNode {
    return this.linked && !INLINE_PICTURE.test(uri) ? super.text(alt || title || 'Picture', this.linked.text) : super.image(uri, alt, style, title);
  }

  override linkImage(href: string, imageUrl: string, alt?: string, style?: ImageStyle, title?: string): ReactNode {
    return this.linked ? this.link(alt || title || 'Picture', href, { ...this.linked.text, ...this.linked.link }) : super.linkImage(href, imageUrl, alt, style, title);
  }
}

/**
 * A `useMarkdown` renderer whose links offer Open in Pane, Open in browser, Copy link and Share
 * link on a long press, as the desktop's link popover does (Share is the phone's own). Open in Pane opens the link as a browser tab
 * beside the person's tab; the phone follows the host to it. `renderCode` draws its fenced code blocks.
 * Inside a Session's tabs (`ApprovalMentions`), a Q-n of an open approval of that Session opens it.
 * `message`: the accessibility actions of a message that opens its own menu on a long press. Its text is then not
 * selectable, which would take the press.
 * `linked`: the document came from an agent, so no picture loads from the network and only http(s) links open.
 * Otherwise its text is selectable in part (`SelectableText`); with `selectable: false` it is React Native's own,
 * copied a whole block at a time.
 * `windowTables`: the library's own tables, each column a share of the window. For a box of capped height, where
 * columns sized to the box would wrap cells onto more lines and push rows out of sight.
 */
export function useLinkRenderer(renderCode?: CodeBlockRenderer, { message, linked = false, selectable = true, windowTables = false }: { message?: Pick<TextProps, 'accessibilityActions' | 'onAccessibilityAction'>; linked?: boolean; selectable?: boolean; windowTables?: boolean } = {}): Renderer {
  const pane = use(LinkPane);
  const mentions = use(ApprovalMentions);
  const theme = useTheme();
  // Opening a tab there would change it.
  const paneId = useReadOnlyHost() ? undefined : pane;
  // Only `mutate`, which keeps its identity: a new renderer draws a whole chat's text again.
  const { mutate } = useInvokeMutation<[RunpanePanelOpenRequest], RunpanePanelOpenResult>('runpane:panels:open', { invalidates: ['panels:list'] });
  const run = (action: LinkAction, url: string) => {
    if (action === 'pane' && paneId) {
      mutate([{ paneId, url, placement: 'split', source: 'user' }], { onError: error => toastFailure('Couldn’t open the link in Pane', error) });
    } else if (action === 'browser') {
      openOutside(url);
    } else if (action === 'copy') {
      void Clipboard.setStringAsync(url);
    } else if (action === 'share') {
      shareText({ url });
    }
  };
  const showMenu = (url: string) => {
    showActionMenu({ title: url, actions: linkActions(url, paneId).map(action => ({ label: LINK_ACTION_LABELS[action], icon: LINK_ACTION_ICONS[action], onPress: () => run(action, url) })) });
  };
  return new LinkMenuRenderer(showMenu, renderCode, mentions ? { ...mentions, style: { color: theme.colors.accentText, textDecorationLine: 'underline' } } : undefined, message,
    linked ? { text: { color: theme.colors.text, fontSize: 16 * theme.uiScale, fontStyle: 'normal' }, link: { color: theme.colors.accentText } } : undefined, selectable, windowTables);
}
