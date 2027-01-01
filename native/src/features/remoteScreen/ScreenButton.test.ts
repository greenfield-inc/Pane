import { describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ affordances: undefined as { remoteScreen?: boolean } | undefined }));

vi.mock('react-native', () => ({ Pressable: 'Pressable', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: { accent: '#000', textSecondary: '#000' } }), withAlpha: (color: string) => color }));
vi.mock('@/ui', () => ({ Icon: 'Icon', pressedOpacity: () => 1 }));
vi.mock('./screenStore', () => ({ pressScreenButton: () => undefined, useRemoteScreen: () => false }));
vi.mock('@/features/hosts/hostSettings', () => ({ useAffordances: () => ({ data: host.affordances }) }));

const { ScreenButton } = await import('./ScreenButton');

describe('screen button', () => {
  it.each([
    ['a computer on older Pane, which says nothing about its screen', {}],
    ['a computer with the setting off', { remoteScreen: false }],
    ['a computer not answered yet', undefined],
  ])('is hidden for %s', (_case, affordances) => {
    host.affordances = affordances;
    expect(ScreenButton({ name: 'studio-mac' })).toBeNull();
  });

  it('shows for a computer that offers its screen', () => {
    host.affordances = { remoteScreen: true };
    expect(ScreenButton({ name: 'studio-mac' })).toMatchObject({ props: { testID: 'duo-screen', accessibilityLabel: 'Show studio-mac’s screen' } });
  });
});
