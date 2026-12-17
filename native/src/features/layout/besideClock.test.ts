import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Only `use` is faked: each context reads what the test puts on the screen.
const screen = { column: 0, reaches: true, kept: false };
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>();
  return { ...react, use: (context: unknown) => read(context) };
});
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('./statusColumn', () => ({ restsBesideColumn: () => false }));

const { BesideClock, ReachesColumn, StatusColumnWidth, useClearOfColumn } = await import('./BesideColumn');
const read = (context: unknown) => (context === StatusColumnWidth ? screen.column : context === ReachesColumn ? screen.reaches : screen.kept);
const padding = () => (BesideClock({ children: null }) as ReactElement<{ style: unknown }>).props.style;

describe('clearing the folded iPhone Duo’s status column', () => {
  beforeEach(() => Object.assign(screen, { column: 0, reaches: true, kept: false }));

  it('keeps a full-width screen’s bars clear of the clock, where iOS takes the tap', () => {
    screen.column = 84;
    expect(useClearOfColumn()).toBe(84);
    expect(padding()).toEqual({ paddingRight: 84 });
  });

  it('adds nothing on a screen that already keeps the column (a Pane, Autopilot)', () => {
    Object.assign(screen, { column: 84, kept: true });
    expect(useClearOfColumn()).toBe(0);
    expect(padding()).toBeNull();
  });

  it('adds nothing on any other phone', () => {
    expect(useClearOfColumn()).toBe(0);
    expect(padding()).toBeNull();
  });
});
