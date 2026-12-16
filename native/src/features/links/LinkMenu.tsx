import * as Clipboard from 'expo-clipboard';
import * as Linking from 'expo-linking';
import { cloneElement, createContext, createElement, isValidElement, use, type ReactNode } from 'react';
import { Text as RNText, ScrollView, View, type TextProps, type TextStyle, type ViewStyle } from 'react-native';
import { Renderer } from 'react-native-marked';

import type { RunpanePanelOpenRequest, RunpanePanelOpenResult } from '@shared/types/runpaneOrchestration';

import { useInvokeMutation, useReadOnlyHost } from '@/daemon';
import { ApprovalMentions, type ApprovalMentionsValue } from '@/features/approvals/ApprovalMentions';
import { qnSegments } from '@/features/approvals/sessionApprovals';
import { shareText } from '@/features/share/share';
import { useTheme } from '@/theme';
import { SelectableText, showActionMenu, toastFailure, type MenuAction } from '@/ui';

import { LINK_ACTION_LABELS, linkActions, type LinkAction } from './linkActions';

const LINK_ACTION_ICONS = {
  pane: { ios: 'rectangle.split.2x1', android: 'open_in_new' },
  browser: { ios: 'safari', android: 'open_in_browser' },
  copy: { ios: 'doc.on.doc', android: 'content_copy' },
  share: { ios: 'square.and.arrow.up', android: 'share' },
} as const satisfies Record<LinkAction, MenuAction['icon']>;

/** The Pane whose tabs are on screen: Open in Pane opens a link there. */
export const LinkPane = createContext<string | undefined>(undefined);

/** Draws a fenced code block in place of the library's; `key` is unique within the document. */
export type CodeBlockRenderer = (code: string, key: string, containerStyle?: ViewStyle, textStyle?: TextStyle) => ReactNode;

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
 * Markdown whose text the person can select part of (unless `select` is off), with links that open in the phone's browser on a tap and offer the link menu on a long press.
 * In a Session, a "Q-n" in running text (plain, bold, italic, struck or a heading; never code or a
 * link's own text) opens that Session's open approval.
 */
class LinkMenuRenderer extends Renderer {
  private codeBlocks = 0;
  private mentionCount = 0;

  constructor(private readonly onLongPress: (url: string) => void, private readonly select: boolean, private readonly renderCode?: CodeBlockRenderer, private readonly mentions?: MentionLinks) {
    super();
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

  override text(text: string | ReactNode[], styles?: TextStyle): ReactNode {
    return this.drawn(super.text(this.withMentions(text), styles));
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
    return this.drawn(super.heading(this.withMentions(text), styles));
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
    return <ScrollView key={key} horizontal contentContainerStyle={containerStyle}><View><SelectableText selectable style={textStyle}>{text}</SelectableText></View></ScrollView>;
  }

  override link(children: string | ReactNode[], href: string, styles?: TextStyle, title?: string): ReactNode {
    const node = this.drawn(super.link(children, href, styles, title));
    // A link's long press is the menu's: it never starts a text selection (`selectable: false` says so to Android's Text).
    return isValidElement<TextProps>(node) ? cloneElement(node, { selectable: false, accessibilityHint: 'Long press for more options', onLongPress: () => this.onLongPress(href) }) : node;
  }
}

/**
 * A `useMarkdown` renderer whose links offer Open in Pane, Open in browser, Copy link and Share
 * link on a long press, as the desktop's link popover does (Share is the phone's own). Open in Pane opens the link as a browser tab
 * beside the person's tab; the phone follows the host to it. `renderCode` draws its fenced code blocks.
 * Inside a Session's tabs (`ApprovalMentions`), a Q-n of an open approval of that Session opens it.
 * With `selectable: false` its text is React Native's own, copied a whole block at a time.
 */
export function useLinkRenderer(renderCode?: CodeBlockRenderer, { selectable = true }: { selectable?: boolean } = {}): Renderer {
  const pane = use(LinkPane);
  const mentions = use(ApprovalMentions);
  const theme = useTheme();
  // Opening a tab there would change it.
  const paneId = useReadOnlyHost() ? undefined : pane;
  const open = useInvokeMutation<[RunpanePanelOpenRequest], RunpanePanelOpenResult>('runpane:panels:open', { invalidates: ['panels:list'] });
  const run = (action: LinkAction, url: string) => {
    if (action === 'pane' && paneId) {
      open.mutate([{ paneId, url, placement: 'split', source: 'user' }], { onError: error => toastFailure('Couldn’t open the link in Pane', error) });
    } else if (action === 'browser') {
      // The link itself stays out of the toast: it can be long, or carry a token.
      Linking.openURL(url).catch(() => toastFailure('Couldn’t open the link', 'No app on this phone opens it.'));
    } else if (action === 'copy') {
      void Clipboard.setStringAsync(url);
    } else if (action === 'share') {
      shareText({ url });
    }
  };
  const showMenu = (url: string) => {
    showActionMenu({ title: url, actions: linkActions(url, paneId).map(action => ({ label: LINK_ACTION_LABELS[action], icon: LINK_ACTION_ICONS[action], onPress: () => run(action, url) })) });
  };
  return new LinkMenuRenderer(showMenu, selectable, renderCode, mentions ? { ...mentions, style: { color: theme.colors.accentText, textDecorationLine: 'underline' } } : undefined);
}
