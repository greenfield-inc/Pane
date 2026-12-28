import { Keyboard } from 'react-native';

/** What this asks of the chat's list (`LegendListRef`). */
export interface FollowedList {
  scrollToEnd(options: { animated: boolean }): unknown;
}

/** Where a chat stands, as its scroll events say it. */
export interface ChatScroll {
  contentOffset: { y: number };
  contentSize: { height: number };
  layoutMeasurement: { height: number };
}

/** How far from its end a chat still counts as at it, as a share of its height. The list follows its end within the same distance. */
export const AT_END = 0.05;

/**
 * Keeps a chat at its end until the person scrolls it up. The list follows its end by itself, but gives up
 * once the end gets more than 5% of its height ahead. A fast reply does that while the iPhone's keyboard opens
 * and holds JavaScript up. On Android one message does, sent from the short chat above the keyboard: the list
 * goes to the end before Android has the taller conversation, so it stops at the old one. A chat nobody scrolled
 * up is then taken to its end. One the person scrolled up, or is dragging (which also puts the keyboard away),
 * stays where they have it.
 */
export function keyboardFollow(list: () => FollowedList | null) {
  let dragging = false;
  let scrolledUp = false;
  let last: { y: number; below: number } | undefined;
  const held = () => dragging || scrolledUp;
  const toEnd = () => void list()?.scrollToEnd({ animated: false });
  const landed = () => {
    if (!held()) toEnd();
  };
  const standsAt = ({ contentOffset: { y }, contentSize, layoutMeasurement: { height } }: ChatScroll) => {
    const below = contentSize.height - y - height;
    const before = last;
    last = { y, below };
    return { atEnd: below <= height * AT_END, wentUp: !!before && y < before.y && below > before.below };
  };
  return {
    /** Whether the person has the conversation where they want it: scrolled up, or under their finger. */
    held,
    /** A conversation came on screen, maybe in place of another: where the person had left it scrolled `up`, or at its end. */
    opened: (up: boolean) => {
      last = undefined;
      dragging = false;
      scrolledUp = up;
    },
    /** The person sent a message: what they look at next is at the end. Android doesn't tell the end of a drag it cancels. */
    sent: () => {
      dragging = false;
      scrolledUp = false;
    },
    /**
     * The conversation changed height; the list believes it stands `at`. Where the phone last said it stood counts
     * instead: the list believes a move to the end as it asks for it, also one Android stops at the old end.
     */
    grew: (at: ChatScroll) => {
      const { atEnd } = standsAt(last ? { ...at, contentOffset: { y: last.y } } : at);
      if (!held() && !atEnd) toEnd();
    },
    /**
     * The conversation moved. Only a person takes it up from its end: Android also moves a chat up as the keyboard
     * leaves, to fill the screen, and the list does when a row above gets shorter, but both keep it as near its end.
     * The event's own numbers say so; the list still has the height from before the keyboard moved.
     */
    scrolled: (at: ChatScroll) => {
      const { atEnd, wentUp } = standsAt(at);
      if (atEnd) scrolledUp = false;
      else if (wentUp) scrolledUp = true;
    },
    /** A finger moves the conversation, or it glides on from one. */
    dragStart: () => {
      dragging = true;
    },
    /** The finger or the glide left the conversation where the person wants it. An animated move ends this way too, with no start. */
    dragEnd: (at: ChatScroll) => {
      if (!dragging) return;
      dragging = false;
      scrolledUp = !standsAt(at).atEnd;
    },
    /** What is under the chat changed height, and the chat with it. */
    landed,
    /** With the keyboard up or gone, the chat has its new height. */
    listen: () => {
      const heard = [Keyboard.addListener('keyboardDidShow', landed), Keyboard.addListener('keyboardDidHide', landed)];
      return () => heard.forEach(listener => listener.remove());
    },
  };
}
