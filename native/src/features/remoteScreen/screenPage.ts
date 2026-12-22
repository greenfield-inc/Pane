import type { Modifier } from './screenKeys';

/** What the app and the screen's web page (screen-web/page.ts) say to each other. */

export type PageCommand =
  | { t: 'open'; url: string; sharpness: 'full' | 'half'; debug: boolean; route: string }
  | { t: 'sharpness'; value: 'full' | 'half' }
  | { t: 'text'; text: string }
  | { t: 'rightClick' }
  | { t: 'whole' }
  | { t: 'mini'; on: boolean }
  | { t: 'debug'; on: boolean; route: string }
  /** Bring the phone's keyboard up, or put it away. */
  | { t: 'keyboard'; on: boolean }
  /** A key on the row above the keyboard. */
  | { t: 'press'; code: string }
  /** ⌘ ⌥ ⌃ on that row: on for the next key. */
  | { t: 'sticky'; modifier: Modifier }
  /** How much of the window's bottom the keyboard and its row cover, so the whole screen fits above them. */
  | { t: 'covered'; bottom: number }
  | { t: 'close' };

export type PageEvent =
  | { t: 'open' }
  | { t: 'line'; line: unknown }
  | { t: 'picture' }
  | { t: 'closed'; code: number }
  | { t: 'zoom'; level: number }
  /** The typing box got or lost focus, so the phone's keyboard is up or going away. */
  | { t: 'typing'; on: boolean }
  /** The Mac's focus went into a text field or out of one; the app answers with `keyboard`, which iOS lets raise the keyboard. */
  | { t: 'focus'; text: boolean }
  | { t: 'sticky'; modifiers: Modifier[] };
