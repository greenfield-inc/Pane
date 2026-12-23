import { SHARP_THEMES } from '../theme/themeCatalog';

/**
 * The stable selectors custom CSS may target: `[data-pane-part="<name>"]`.
 * Each is kept across releases; paneParts.test.ts fails, naming the part, when
 * one disappears from the frontend source. Every other selector (Tailwind
 * classes, DOM shape, data-testid) may change in any release.
 */
export const PANE_PARTS = [
  'app',
  'sidebar',
  'sidebar-pane',
  'main',
  'tab-bar',
  'tab',
  'panel',
  'terminal',
  'chat-message',
  'chat-composer',
  'button',
  'input',
  'dialog',
  'settings',
  'notify-card',
] as const;

export type PanePart = typeof PANE_PARTS[number];

/** What `runpane theme read` tells an agent before it restyles Pane. */
export const THEME_GUIDE = [
  'Restyle Pane itself only when the person asks to change how Pane looks. A request about their project\'s own styles is not about Pane.',
  'Prefer colour tokens (`--colors`) to CSS: they reach the terminal, notify cards and the window background. Values are hex, rgb() or rgba().',
  "The window's shape follows the theme's corners. Sharp themes draw the Hybrid: the sidebar and the content are flat blocks, edge to edge, told apart by tone. Rounded themes draw Layers: the sidebar and the content are rounded platforms over a faint wash of the accent. `--corners sharp` or `--corners rounded` sets the Custom theme's shape; it starts as its base theme's.",
  `Sharp themes: ${SHARP_THEMES.join(', ')}. Every other theme is rounded. When --corners differs from the base theme's shape, set --color-platform too, so the sidebar stands apart from the tab bar and the terminal.`,
  "The base's tokens: --color-window-base (behind the platforms), --color-window-wash (the accent tint of the wash), --color-platform (the sidebar's block), --color-platform-edge (a platform's faint edge), --color-column (a side column), --color-field (a text field's tint), and --color-text-secondary-on-base and --color-text-tertiary-on-base (text straight on the base). No neutral line divides the window; the borders are for cards, chips and focus.",
  'The command palette, menus, dialogs and toasts are glass: a blur of what is behind them under --color-glass, with a faint --color-glass-edge. Keep --color-glass mostly opaque (rgba() with alpha 0.85 or more) so text on it stays readable. Reduce transparency (in Settings > Appearance, or the system setting), High contrast and the High Legibility theme draw it solid in the surface colour, so --color-glass has no effect while any of them is on.',
  `In CSS, target only the stable selectors: ${PANE_PARTS.map((part) => `[data-pane-part="${part}"]`).join(', ')}. Every other class, id or structure may change in any release.`,
  'Custom CSS loads after Pane\'s own styles. When a rule has no effect, add !important.',
  'CSS cannot load files: no @import, src(), image-set() or remote url(). Use url("data:...") for images. Terminal text takes colour tokens only.',
  'You cannot see the result. Make small changes, then ask the person how it looks.',
  'Each set merges colours into the Custom theme (null removes one) and replaces its CSS when --css is given. To switch away: `runpane theme set --theme <id>`. The person can reset with Settings > Appearance > Reset, View > Reset Custom Theme on macOS, `runpane theme reset`, or by deleting the file.',
].join('\n');
