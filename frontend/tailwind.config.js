import defaultTheme from 'tailwindcss/defaultTheme.js';

/**
 * A status dot that stays on screen (a blocked agent, a running script) pulses
 * this many times when it appears, then holds steady. An endless pulse keeps the
 * GPU display clock ticking for as long as the window is in front, about 300
 * wakeups a second.
 */
const ATTENTION_PULSES = 3;

/**
 * A working agent's spinner turns this many times when the agent starts working,
 * then holds still. 6 turns of 1 s settle at the same moment as the attention
 * pulse (3 x 2 s), so every status dot on a surface rests together.
 */
const WORKING_TURNS = 6;

/** @type {import('tailwindcss').Config} */
const config = {
  darkMode: 'class',
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  safelist: [
    'text-text-on-interactive',
    'text-text-on-primary',
    'text-text-on-secondary',
    'text-text-on-surface',
    'text-text-on-status-success',
    'text-text-on-status-warning',
    'text-text-on-status-error',
    'text-text-on-status-info',
    'text-text-on-navigation',
  ],
  theme: {
    extend: {
      colors: {
        // Git-specific colors from main branch
        'git-synced': {
          DEFAULT: '#22C55E',
          dark: '#16A34A',
        },
        'git-merge': {
          DEFAULT: '#10B981',
          dark: '#059669',
        },
        'git-active': {
          DEFAULT: '#F59E0B',
          dark: '#D97706',
        },
        'git-ahead': {
          DEFAULT: '#3B82F6',
          dark: '#2563EB',
        },
        'git-behind': {
          DEFAULT: '#D97706',
          dark: '#EA580C',
        },
        'git-diverged': {
          DEFAULT: '#8B5CF6',
          dark: '#7C3AED',
        },
        'git-conflict': {
          DEFAULT: '#DC2626',
          dark: '#EF4444',
        },
        'git-untracked': {
          DEFAULT: '#1E3A8A',
          dark: '#1E40AF',
        },
        'git-unknown': {
          DEFAULT: '#9CA3AF',
          dark: '#6B7280',
        },
        // Design token colors
        // Background colors
        'device': {
          'bezel': 'var(--color-device-bezel)',
          'screen': 'var(--color-device-screen)',
          'screen-text': 'var(--color-device-screen-text)',
          'bone': 'var(--color-device-bone)',
        },
        'bg': {
          'primary': 'var(--color-bg-primary)',
          'secondary': 'var(--color-bg-secondary)',
          'tertiary': 'var(--color-bg-tertiary)',
          'hover': 'var(--color-bg-hover)',
          'active': 'var(--color-bg-active)',
          'chrome': 'var(--color-bg-chrome)',
          'editor': 'var(--color-bg-editor)',
        },
        // Surface colors
        'surface': {
          'primary': 'var(--color-surface-primary)',
          'secondary': 'var(--color-surface-secondary)',
          'tertiary': 'var(--color-surface-tertiary)',
          'hover': 'var(--color-surface-hover)',
          'selected': 'var(--color-surface-selected)',
          'interactive': 'var(--color-surface-interactive)',
          'interactive-hover': 'var(--color-surface-interactive-hover)',
        },
        // Text colors
        'text': {
          'primary': 'var(--color-text-primary)',
          'secondary': 'var(--color-text-secondary)',
          'tertiary': 'var(--color-text-tertiary)',
          'muted': 'var(--color-text-muted)',
          'disabled': 'var(--color-text-disabled)',
          'interactive-muted': 'var(--color-text-interactive-muted)',
          'interactive-on-dark': 'var(--color-text-interactive-on-dark)',
          'interactive-on-dark-hover': 'var(--color-text-interactive-on-dark-hover)',
          'interactive-on-dark-active': 'var(--color-text-interactive-on-dark-active)',
        },
        // Border colors
        'border': {
          'primary': 'var(--color-border-primary)',
          'secondary': 'var(--color-border-secondary)',
          'hover': 'var(--color-border-hover)',
          'focus': 'var(--color-border-focus)',
          'interactive-subtle': 'var(--color-border-interactive-subtle)',
          'interactive': 'var(--color-border-interactive)',
        },
        // Interactive colors
        'interactive': {
          'DEFAULT': 'var(--color-interactive-primary)',
          'hover': 'var(--color-interactive-hover)',
          'active': 'var(--color-interactive-active)',
          'text': 'var(--color-interactive-text)',
          'on-dark': 'var(--color-text-interactive-on-dark)',
          'on-dark-hover': 'var(--color-text-interactive-on-dark-hover)',
          'on-dark-active': 'var(--color-text-interactive-on-dark-active)',
          'on-dark-focus': 'var(--color-text-interactive-on-dark-focus)',
          'surface': 'var(--color-interactive-surface)',
          'surface-hover': 'var(--color-interactive-surface-hover)',
          'on-tint': 'var(--color-interactive-on-tint)',
          'border': 'var(--color-interactive-border)',
          'border-hover': 'var(--color-interactive-border-hover)',
        },
        // Context-aware text colors (moved to root for proper generation)
        'text-on-primary': 'var(--color-text-on-primary)',
        'text-on-secondary': 'var(--color-text-on-secondary)',
        'text-on-tertiary': 'var(--color-text-on-tertiary)',
        'text-on-surface': 'var(--color-text-on-surface)',
        'text-on-interactive': 'var(--color-text-on-interactive)',
        'text-on-status-success': 'var(--color-text-on-status-success)',
        'text-on-status-warning': 'var(--color-text-on-status-warning)',
        'text-on-status-error': 'var(--color-text-on-status-error)',
        'text-on-status-info': 'var(--color-text-on-status-info)',
        'text-on-navigation': 'var(--color-text-on-navigation)',
        // Status colors
        'status': {
          'success': 'var(--color-status-success)',
          'success-hover': 'var(--color-status-success-hover)',
          'warning': 'var(--color-status-warning)',
          'warning-hover': 'var(--color-status-warning-hover)',
          'error': 'var(--color-status-error)',
          'error-hover': 'var(--color-status-error-hover)',
          'info': 'var(--color-status-info)',
          'success-on-tint': 'var(--color-status-success-on-tint)',
          'warning-on-tint': 'var(--color-status-warning-on-tint)',
          'error-on-tint': 'var(--color-status-error-on-tint)',
          'info-on-tint': 'var(--color-status-info-on-tint)',
          'neutral': 'var(--color-status-neutral)',
          // Snoozed to-dos (round 9): violet, derived per theme.
          'snoozed': 'var(--color-status-snoozed)',
          'snoozed-subtle': 'var(--color-status-snoozed-subtle)',
          'snoozed-border': 'var(--color-status-snoozed-border)',
          'snoozed-on-tint': 'var(--color-status-snoozed-on-tint)',
        },
        // Autopilot's accent (violet)
        'autopilot': {
          'DEFAULT': 'var(--color-autopilot)',
          'subtle': 'var(--color-autopilot-subtle)',
          'border': 'var(--color-autopilot-border)',
          'on-tint': 'var(--color-autopilot-on-tint)',
        },
        // Brand colors
        'discord': {
          'DEFAULT': 'var(--discord-primary, #5865F2)',
          'hover': 'var(--discord-hover, #4752C4)',
          'secondary': 'var(--discord-secondary, #7289DA)',
          'foreground': 'var(--discord-foreground, #FFFFFF)',
        },
        // Modal colors
        'modal': {
          'overlay': 'var(--color-modal-overlay)',
        },
        // Navigation-specific colors
        'surface-navigation': {
          'DEFAULT': 'var(--color-surface-navigation)',
          'hover': 'var(--color-surface-navigation-hover)',
          'active': 'var(--color-surface-navigation-active)',
          'selected': 'var(--color-surface-navigation-selected)',
          'selected-hover': 'var(--color-surface-navigation-selected-hover)',
        },
        'navigation': {
          'primary': 'var(--color-text-navigation-primary)',
          'secondary': 'var(--color-text-navigation-secondary)',
          'muted': 'var(--color-text-navigation-muted)',
          'selected': 'var(--color-text-navigation-selected)',
          'hover': 'var(--color-text-navigation-hover)',
          'section': 'var(--color-text-navigation-section)',
          'brand': 'var(--color-text-navigation-brand)',
        },
        'border-navigation': 'var(--color-border-navigation)',
        'divider-navigation': {
          'DEFAULT': 'var(--color-divider-navigation)',
          'subtle': 'var(--color-divider-navigation-subtle)',
        },
      },
      spacing: {
        // Component spacing
        'button-x': 'var(--button-padding-x)',
        'button-y': 'var(--button-padding-y)',
        'button-x-sm': 'var(--button-padding-x-sm)',
        'button-y-sm': 'var(--button-padding-y-sm)',
        'button-x-lg': 'var(--button-padding-x-lg)',
        'button-y-lg': 'var(--button-padding-y-lg)',
        'card': 'var(--card-padding)',
        'card-sm': 'var(--card-padding-sm)',
        'card-lg': 'var(--card-padding-lg)',
        'input-x': 'var(--input-padding-x)',
        'input-y': 'var(--input-padding-y)',
        'modal': 'var(--modal-padding)',
        'view-header': 'var(--view-header-height)',
      },
      width: {
        'settings-control': 'var(--settings-control-width)',
      },
      maxWidth: {
        '1/2': '50%',
      },
      borderRadius: {
        // Tailwind's own scale, read from the radius tokens (effects.css holds the same values), so
        // Soft surfaces (styles/tokens/softSurfaces.css) can rescale every corner at once.
        'sm': 'var(--radius-sm)',
        'DEFAULT': 'var(--radius-default)',
        'md': 'var(--radius-md)',
        'lg': 'var(--radius-lg)',
        'xl': 'var(--radius-xl)',
        '2xl': 'var(--radius-2xl)',
        '3xl': 'var(--radius-3xl)',
        'button': 'var(--button-radius)',
        'card': 'var(--card-radius)',
        'input': 'var(--input-radius)',
        'modal': 'var(--modal-radius)',
        'badge': 'var(--badge-radius)',
      },
      fontSize: {
        'heading-1': ['var(--heading-1-size)', { lineHeight: 'var(--heading-1-line-height)', fontWeight: 'var(--heading-1-weight)' }],
        'heading-2': ['var(--heading-2-size)', { lineHeight: 'var(--heading-2-line-height)', fontWeight: 'var(--heading-2-weight)' }],
        'heading-3': ['var(--heading-3-size)', { lineHeight: 'var(--heading-3-line-height)', fontWeight: 'var(--heading-3-weight)' }],
        'body': ['var(--body-size)', { lineHeight: 'var(--body-line-height)', fontWeight: 'var(--body-weight)' }],
        'body-sm': ['var(--body-sm-size)', { lineHeight: 'var(--body-sm-line-height)', fontWeight: 'var(--body-sm-weight)' }],
        'button': ['var(--button-size)', { fontWeight: 'var(--button-weight)' }],
        'label': ['var(--label-size)', { fontWeight: 'var(--label-weight)' }],
        'caption': ['var(--caption-size)', { fontWeight: 'var(--caption-weight)' }],
      },
      boxShadow: {
        'button': 'var(--button-shadow)',
        'button-hover': 'var(--button-shadow-hover)',
        'card': 'var(--card-shadow)',
        'modal': 'var(--modal-shadow)',
        'dropdown': 'var(--dropdown-shadow)',
        'dropdown-enhanced': 'var(--shadow-dropdown-enhanced)',
        'tactile': 'var(--shadow-tactile)',
        'tactile-hover': 'var(--shadow-tactile-hover)',
        'tactile-active': 'var(--shadow-tactile-active)',
        'dropdown-item': 'var(--shadow-dropdown-item)',
        'glow-interactive': 'var(--glow-interactive)',
        'glow-interactive-hover': 'var(--glow-interactive-hover)',
        'toggle-zone': 'var(--shadow-toggle-zone)',
        'toggle-zone-subtle': 'var(--shadow-toggle-zone-subtle)',
      },
      transitionDuration: {
        'fast': 'var(--duration-75)',
        'normal': 'var(--duration-150)',
        'slow': 'var(--duration-300)',
        'press': 'var(--duration-press)',
        'press-release': 'var(--duration-press-release)',
        'enter': 'var(--duration-enter)',
        'reveal': 'var(--duration-reveal)',
        'modal': 'var(--duration-modal)',
        'sheet': 'var(--duration-sheet)',
        'sheet-exit': 'var(--duration-sheet-exit)',
      },
      transitionTimingFunction: {
        'out-strong': 'var(--ease-out-strong)',
        'in-out-strong': 'var(--ease-in-out-strong)',
        'drawer': 'var(--ease-drawer)',
      },
      zIndex: {
        'dropdown-backdrop': 'var(--z-dropdown-backdrop)',
        'dropdown': 'var(--z-dropdown)',
        'sticky': 'var(--z-sticky)',
        'fixed': 'var(--z-fixed)',
        'modal-backdrop': 'var(--z-modal-backdrop)',
        'modal': 'var(--z-modal)',
        'popover': 'var(--z-popover)',
        'tooltip': 'var(--z-tooltip)',
      },
      borderColor: {
        'navigation': 'var(--color-border-navigation)',
        'divider-navigation': {
          'DEFAULT': 'var(--color-divider-navigation)',
          'subtle': 'var(--color-divider-navigation-subtle)',
        },
      },
      animation: {
        // Tailwind's `animate-pulse`, run a set number of times instead of forever.
        'attention-pulse': defaultTheme.animation.pulse.replace('infinite', String(ATTENTION_PULSES)),
        // Tailwind's `animate-spin`, run a set number of turns instead of forever.
        'working-spin': defaultTheme.animation.spin.replace('infinite', String(WORKING_TURNS)),
        'status-working': 'status-working-sweep 1.4s ease-in-out infinite alternate',
        'in': 'in 0.2s ease-out',
        'fade-in': 'fade-in 0.2s ease-out',
        'zoom-in-95': 'zoom-in-95 0.2s ease-out',
        'dropdown-enter': 'dropdown-enter var(--duration-enter) var(--ease-out-strong)',
        'dropdown-enter-up': 'dropdown-enter-up var(--duration-enter) var(--ease-out-strong)',
        'modal-enter': 'modal-enter var(--duration-modal) var(--ease-out-strong)',
        'title-pill-enter': 'title-pill-enter var(--duration-150) var(--ease-out-strong)',
        'modal-overlay-enter': 'fade-in var(--duration-modal) var(--ease-out-strong)',
        // A just-created to-do's row lights up once and fades to its own background.
        'todo-flash': 'todo-flash 1.6s ease-out',
      },
      keyframes: {
        'todo-flash': {
          '0%': { backgroundColor: 'color-mix(in srgb, var(--color-interactive-primary) 22%, transparent)' },
        },
        // Vertical "loading" light that sweeps up and down the working status bar.
        'status-working-sweep': {
          '0%': { transform: 'translateY(-120%)' },
          '100%': { transform: 'translateY(120%)' },
        },
        'in': {
          '0%': { opacity: 0, transform: 'scale(0.95)' },
          '100%': { opacity: 1, transform: 'scale(1)' },
        },
        'fade-in': {
          '0%': { opacity: 0 },
          '100%': { opacity: 1 },
        },
        'zoom-in-95': {
          '0%': { transform: 'scale(0.95)' },
          '100%': { transform: 'scale(1)' },
        },
        'modal-enter': {
          '0%': { opacity: 0, transform: 'scale(0.97)' },
          '100%': { opacity: 1, transform: 'scale(1)' },
        },
        // Grows out of the end of the pane name it hangs off (the element sets
        // `transform-origin: left center`), so the pill reads as something the
        // title gained rather than something dropped next to it.
        'title-pill-enter': {
          '0%': { opacity: 0, transform: 'translateX(-4px) scale(0.9)' },
          '100%': { opacity: 1, transform: 'translateX(0) scale(1)' },
        },
        // Paired with `transform-origin` at the trigger (see Dropdown.tsx), so
        // the scale does most of the spatial work and the translate is only the
        // small nudge that gives the entrance a direction.
        'dropdown-enter': {
          '0%': { opacity: 0, transform: 'translateY(-4px) scale(0.96)' },
          '100%': { opacity: 1, transform: 'translateY(0) scale(1)' },
        },
        'dropdown-enter-up': {
          '0%': { opacity: 0, transform: 'translateY(4px) scale(0.96)' },
          '100%': { opacity: 1, transform: 'translateY(0) scale(1)' },
        },
      },
      ringColor: {
        'focus-ring-subtle': 'var(--color-focus-ring-subtle)',
      },
      ringWidth: {
        // `ring-status`: the halo that marks a status dot needing the person
        // (a blocked agent, a waiting Notify question). It stays inside the
        // dot's fixed box, so adding it never shifts the row.
        status: '3px',
      },
    },
  },
  plugins: [],
}

// Theme colors are CSS variables, which Tailwind cannot fade on its own, so an
// opacity modifier such as bg-status-error/10 would emit no CSS at all. A class
// with a modifier mixes the variable with transparent; every other class keeps
// the bare variable, so computed colors still read back as rgb().
const withAlpha = (value) => {
  if (typeof value !== 'string') {
    return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, withAlpha(nested)]));
  }
  if (!value.startsWith('var(')) return value;
  return ({ opacityValue }) => opacityValue === undefined || String(opacityValue).startsWith('var(')
    ? value
    : `color-mix(in srgb, ${value} calc(${opacityValue} * 100%), transparent)`;
};

config.theme.extend.colors = withAlpha(config.theme.extend.colors);
config.theme.extend.ringColor = withAlpha(config.theme.extend.ringColor);

export default config;
