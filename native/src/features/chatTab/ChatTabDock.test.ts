import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import { draw } from '@/testing/miniReact';

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Linking: {}, Pressable: 'Pressable', TextInput: 'TextInput', View: 'View', StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 } }));
vi.mock('react-native-marked', () => ({ useMarkdown: () => null }));
vi.mock('expo-haptics', () => ({ impactAsync: async () => undefined, ImpactFeedbackStyle: {} }));
vi.mock('@/features/panes/RowTouch', () => ({ RowTouch: 'RowTouch' }));
vi.mock('@/theme', () => ({ monoFontFamily: '', scaleType: <T>(style: T) => style, useTheme: () => ({ uiScale: 1, chat: {}, colors: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text' }));
vi.mock('../links/LinkMenu', () => ({ useLinkRenderer: () => null }));

const { QueueList } = await import('./ChatTabDock');

function queue(props: Partial<Parameters<typeof QueueList>[0]>) {
  const pressed: string[] = [];
  const drawn = draw(createElement(QueueList, {
    agent: 'Claude', queue: [{ operationId: 'a', text: 'First', queuedAt: '' }, { operationId: 'b', text: 'Second', queuedAt: '' }],
    working: true, steers: true, takingBack: [], disabled: false, onSendNow: id => pressed.push(id), onRemove: () => undefined, onEdit: () => undefined, ...props,
  }));
  const all = (testID: string) => drawn.filter(element => element.props.testID === testID);
  return { pressed, buttons: all('chat-send-now'), removes: all('chat-unqueue'), edits: all('chat-edit-queued'), warning: all('chat-send-now-effect') };
}

it('offers Send now on each waiting message only while a turn runs', () => {
  const { buttons, pressed } = queue({});
  expect(buttons).toHaveLength(2);
  // SAFETY: a Pressable's onPress.
  (buttons[1].props.onPress as () => void)();
  expect(pressed).toEqual(['b']);
  expect(queue({ working: false }).buttons).toHaveLength(0);
});

it('says before the tap when Send now would stop the turn', () => {
  expect(queue({ steers: undefined }).warning[0].props.children).toEqual(['Send now ', 'stops this turn, then sends your message', '.']);
  expect(queue({ steers: true }).warning).toHaveLength(0);
  expect(queue({ steers: undefined, working: false }).warning).toHaveLength(0);
});

it('takes no second press while one is going, and none for a message the computer does not have yet', () => {
  const going = queue({ sendingNow: 'a' });
  expect(going.buttons.map(button => button.props.disabled)).toEqual([true, true]);
  expect(going.removes.map(button => button.props.disabled)).toEqual([true, false]);
  expect(queue({ sending: 'b' }).buttons.map(button => button.props.disabled)).toEqual([false, true]);
});

it('sends a message to the agent or takes its words back to the box, never both', () => {
  const off = (buttons: { props: Record<string, unknown> }[]) => buttons.map(button => button.props.disabled);
  expect(off(queue({}).edits)).toEqual([false, false]);
  expect(off(queue({ sendingNow: 'a' }).edits)).toEqual([true, false]);
  expect(off(queue({ takingBack: ['a'] }).buttons)).toEqual([true, false]);
});
