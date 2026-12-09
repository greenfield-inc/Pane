import { useEffect } from 'react';
import { X } from 'lucide-react';
import { MOVED_DEFAULT_KEYS } from '../../../shared/constants/keyboardShortcuts';
import { useConfigStore } from '../stores/configStore';
import { rendererKeyPlatform, useHotkeyStore } from '../stores/hotkeyStore';
import { resolveEffectiveChord, normalizeKeyboardShortcutOverrides } from '../../../shared/utils/keyboardBindings';
import { formatKeyDisplay } from '../utils/hotkeyUtils';
import { Button, IconButton } from './ui/Button';
import { Kbd } from './ui/Kbd';

interface KeymapNoticeProps {
  onOpenKeyboardShortcuts: () => void;
  /** Another dialog is open, or Pane hasn't yet decided whether to show onboarding or Welcome: wait. */
  suppressed: boolean;
  /** Onboarding opened by itself on this launch: a new user, with no old keys to unlearn. */
  firstRun: boolean;
}

/**
 * The one-time notice for people who used Pane before the VS Code keymap
 * (D-236): which keys moved, and where to change them back. It shows at most
 * once, only to a config Pane saved before the keymap (see
 * `keymapNoticeForUnmarkedConfig` in main's configManager), and never on top
 * of onboarding or another dialog. A launch that opens onboarding by itself
 * marks it seen without showing it.
 */
export function KeymapNotice({ onOpenKeyboardShortcuts, suppressed, firstRun }: KeymapNoticeProps) {
  const config = useConfigStore((state) => state.config);
  const updateConfig = useConfigStore((state) => state.updateConfig);
  // Re-render when the registry rebuilds, so a key changed from here shows at once.
  useHotkeyStore((state) => state.hotkeys);
  const pending = config?.keymapNotice === 'pending';
  useEffect(() => {
    if (pending && firstRun) void updateConfig({ keymapNotice: 'seen' }).catch(() => undefined);
  }, [pending, firstRun, updateConfig]);
  if (!pending || suppressed || firstRun) return null;

  const { overrides } = normalizeKeyboardShortcutOverrides(config.keyboardShortcutOverrides);
  const platform = rendererKeyPlatform();
  const dismiss = () => { void updateConfig({ keymapNotice: 'seen' }).catch(() => undefined); };

  return (
    <section
      aria-labelledby="keymap-notice-title"
      data-testid="keymap-notice"
      className="fixed bottom-4 left-1/2 z-fixed w-[380px] max-w-[calc(100vw-2rem)] -translate-x-1/2 pane-glass p-3 text-text-primary"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 id="keymap-notice-title" className="text-sm font-semibold">Some keys moved to match VS Code</h2>
        <IconButton aria-label="Dismiss" size="sm" variant="ghost" icon={<X className="h-4 w-4" />} onClick={dismiss} />
      </div>
      <ul className="mt-2 space-y-1 text-xs text-text-secondary">
        {MOVED_DEFAULT_KEYS.map((moved) => {
          const now = moved.ids.map((id) => resolveEffectiveChord(id, overrides, platform)).filter((chord): chord is string => Boolean(chord));
          return (
            <li key={moved.label} className="flex items-center justify-between gap-2">
              <span>{moved.label}</span>
              <span className="flex items-center gap-1 whitespace-nowrap">
                <span className="text-text-tertiary line-through">{moved.before.map(keys => formatKeyDisplay(keys)).join(' ')}</span>
                <span aria-hidden="true">→</span>
                <span className="sr-only">now</span>
                {now.map((chord) => <Kbd key={chord} size="xs">{formatKeyDisplay(chord)}</Kbd>)}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={dismiss}>Got it</Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => { dismiss(); onOpenKeyboardShortcuts(); }}
        >
          Keyboard Shortcuts
        </Button>
      </div>
    </section>
  );
}
