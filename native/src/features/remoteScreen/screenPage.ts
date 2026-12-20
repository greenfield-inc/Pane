/** What the app and the screen's web page (screen-web/page.ts) say to each other. */

export type PageCommand =
  | { t: 'open'; url: string; sharpness: 'full' | 'half'; debug: boolean; route: string }
  | { t: 'sharpness'; value: 'full' | 'half' }
  | { t: 'text'; text: string }
  | { t: 'rightClick' }
  | { t: 'whole' }
  | { t: 'mini'; on: boolean }
  | { t: 'debug'; on: boolean; route: string }
  | { t: 'close' };

export type PageEvent =
  | { t: 'open' }
  | { t: 'line'; line: unknown }
  | { t: 'picture' }
  | { t: 'closed'; code: number }
  | { t: 'zoom'; level: number };
