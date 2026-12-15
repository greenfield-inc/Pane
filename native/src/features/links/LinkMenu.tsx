import * as Clipboard from 'expo-clipboard';
import * as Linking from 'expo-linking';
import { cloneElement, createContext, isValidElement, use, type ReactNode } from 'react';
import { Text as RNText, type ImageStyle, type TextProps, type TextStyle, type ViewStyle } from 'react-native';
import { Renderer } from 'react-native-marked';

import type { RunpanePanelOpenRequest, RunpanePanelOpenResult } from '@shared/types/runpaneOrchestration';

import { useInvokeMutation, useReadOnlyHost } from '@/daemon';
import { ApprovalMentions, type ApprovalMentionsValue } from '@/features/approvals/ApprovalMentions';
import { qnSegments } from '@/features/approvals/sessionApprovals';
import { shareText } from '@/features/share/share';
import { useTheme } from '@/theme';
import { showActionMenu, toastFailure, type MenuAction } from '@/ui';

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
 * Markdown links that open in the phone's browser on a tap and offer the link menu on a long press.
 * In a Session, a "Q-n" in running text (plain, bold, italic, struck or a heading; never code or a
 * link's own text) opens that Session's open approval.
 */
class LinkMenuRenderer extends Renderer {
  private codeBlocks = 0;
  private mentionCount = 0;

  constructor(private readonly onLongPress: (url: string) => void, private readonly renderCode?: CodeBlockRenderer, private readonly mentions?: MentionLinks, private readonly message?: Pick<TextProps, 'accessibilityActions' | 'onAccessibilityAction'>, private readonly linked?: LinkedLook) {
    super({ selectable: !message });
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
      // Not selectable, like a link: the tap opens the approval instead of starting a selection.
      return (
        <RNText
          key={`mention-${this.mentionCount++}`}
          testID={`chat-open-approval-${segment.qn}`}
          accessibilityRole="link"
          accessibilityLabel={`${segment.qn}, open this approval`}
          selectable={false}
          style={mentions.style}
          onPress={() => mentions.open(target)}
        >
          {segment.text}
        </RNText>
      );
    });
  }

  /** A message's own accessibility actions, on each text a screen reader stops at. */
  private withActions(node: ReactNode): ReactNode {
    return this.message && isValidElement<TextProps>(node) ? cloneElement(node, this.message) : node;
  }

  override text(text: string | ReactNode[], styles?: TextStyle): ReactNode {
    return this.withActions(super.text(this.withMentions(text), styles));
  }

  override strong(children: string | ReactNode[], styles?: TextStyle): ReactNode {
    return super.strong(this.withMentions(children), styles);
  }

  override em(children: string | ReactNode[], styles?: TextStyle): ReactNode {
    return super.em(this.withMentions(children), styles);
  }

  override del(children: string | ReactNode[], styles?: TextStyle): ReactNode {
    return super.del(this.withMentions(children), styles);
  }

  override heading(text: string | ReactNode[], styles?: TextStyle): ReactNode {
    return this.withActions(super.heading(this.withMentions(text), styles));
  }

  override code(text: string, language?: string, containerStyle?: ViewStyle, textStyle?: TextStyle): ReactNode {
    if (!this.renderCode) return super.code(text, language, containerStyle, textStyle);
    return this.renderCode(text, `code-${this.codeBlocks++}`, containerStyle, textStyle);
  }

  override link(children: string | ReactNode[], href: string, styles?: TextStyle, title?: string): ReactNode {
    if (this.linked && !WEB_LINK.test(href)) return super.text(children, { ...styles, ...this.linked.text });
    const node = super.link(children, href, styles, title);
    // Not selectable, so the long press reaches the menu instead of starting a text selection.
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
 */
export function useLinkRenderer(renderCode?: CodeBlockRenderer, message?: Pick<TextProps, 'accessibilityActions' | 'onAccessibilityAction'>, linked = false): Renderer {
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
  return new LinkMenuRenderer(showMenu, renderCode, mentions ? { ...mentions, style: { color: theme.colors.accentText, textDecorationLine: 'underline' } } : undefined, message,
    linked ? { text: { color: theme.colors.text, fontSize: 16 * theme.uiScale, fontStyle: 'normal' }, link: { color: theme.colors.accentText } } : undefined);
}
