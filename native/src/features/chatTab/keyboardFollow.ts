import { Keyboard } from 'react-native';

/** What this asks of the chat's list (`LegendListRef`). */
export interface FollowedList {
  getState(): { isWithinMaintainScrollAtEndThreshold: boolean };
  scrollToEnd(options: { animated: boolean }): unknown;
}

/**
 * Keeps a chat at its end through a movement of the iPhone's keyboard. The list gives up following a
 * reply that gets more than 5% of its height ahead, and a fast one does: opening the keyboard holds
 * JavaScript up, and two lines then arrive at once. A chat nobody scrolled up is taken back to its end
 * until the keyboard has landed. One the person scrolled up, or is dragging (which also puts the
 * keyboard away), stays where they have it. Android says nothing as its keyboard sets off.
 */
export function keyboardFollow(list: () => FollowedList | null) {
  let following = false;
  let dragging = false;
  let scrolledUp = false;
  let last = 0;
  const catchUp = () => {
    if (following && !list()?.getState().isWithinMaintainScrollAtEndThreshold) void list()?.scrollToEnd({ animated: false });
  };
  const setOff = () => {
    following = !dragging && !scrolledUp;
  };
  const landed = () => {
    catchUp();
    following = false;
  };
  return {
    /** Whether the person has the conversation where they want it: scrolled up, or under their finger. */
    held: () => dragging || scrolledUp,
    /** The conversation opened where the person had left it scrolled up. */
    openedUp: () => {
      scrolledUp = true;
    },
    /** The conversation grew. */
    grew: catchUp,
    /** The conversation moved to `y`. A reply running ahead never moves it up, so only a person does. */
    scrolled: (y: number) => {
      if (list()?.getState().isWithinMaintainScrollAtEndThreshold) scrolledUp = false;
      else if (y < last) scrolledUp = true;
      last = y;
    },
    dragStart: () => {
      dragging = true;
      following = false;
    },
    dragEnd: () => {
      dragging = false;
    },
    listen: () => {
      const heard = [
        Keyboard.addListener('keyboardWillShow', setOff), Keyboard.addListener('keyboardWillHide', setOff),
        Keyboard.addListener('keyboardDidShow', landed), Keyboard.addListener('keyboardDidHide', landed),
      ];
      return () => heard.forEach(listener => listener.remove());
    },
  };
}
