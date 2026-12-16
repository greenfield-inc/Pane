import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { DEFAULT_APPEARANCE, resolveAppearanceTheme, themeBase, THEME_CLASSES } from '../../../../shared/types/appearance';
import { CUSTOM_THEME_CLASS, CUSTOM_THEME_ID, paletteForChoice, themeChoiceClasses } from '../../../../shared/types/customTheme';
import { applyCustomThemeStyles, getCustomThemeState, subscribeCustomTheme } from '../../utils/customTheme';
import { readAppearanceCache } from '../../utils/appearanceCache';
import { sendNotify, subscribeNotify, useNotifyStore } from '../../stores/notifyStore';
import { DictationLayer } from '../../controller/ControllerDictation';
import { POPUP_DICTATION } from '../../stores/dictationStore';
import { NotifyShelf } from './NotifyShelf';
import { CARD_FOCUS_TARGET } from './NotifyCard';
import { NotifyRound } from './NotifyRound';

/**
 * The floating Notify windows: `notify.html?view=shelf` (the shelf: one fixed window over other
 * apps, never takes focus until asked) and `notify.html?view=round[&id=...]` (Answer all with
 * "Show outside Pane" off, takes focus). Main sizes the round to the card it reports.
 */

/** Room around the round for its shadow; included in the size sent to main. */
const SHADOW_PADDING = 32;

const ALL_THEME_CLASSES = [...new Set([...Object.values(THEME_CLASSES).flat(), CUSTOM_THEME_CLASS])];

/** The same theme the main window shows: main passes its appearance in argv, as it does there. */
function applyTheme(prefersDark: boolean): void {
  const appearance = window.electronAPI?.appearanceSnapshot ?? readAppearanceCache() ?? DEFAULT_APPEARANCE;
  const choice = resolveAppearanceTheme(appearance, prefersDark);
  const custom = getCustomThemeState();
  const slotDefault = appearance.appearanceMode === 'system' && prefersDark ? DEFAULT_APPEARANCE.systemDarkTheme : DEFAULT_APPEARANCE.systemLightTheme;
  const theme = paletteForChoice(choice, custom.base, slotDefault);
  applyCustomThemeStyles(choice === CUSTOM_THEME_ID ? custom.theme : null);
  for (const element of [document.documentElement, document.body]) {
    element.classList.remove(...ALL_THEME_CLASSES);
    element.classList.add(...themeChoiceClasses(choice, custom.base, slotDefault));
    element.classList.toggle('high-contrast', localStorage.getItem('high-contrast') === 'true');
    // The window is transparent; the card draws its own background and shadow.
    element.style.setProperty('background', 'transparent', 'important');
  }
  document.documentElement.style.colorScheme = themeBase(theme);
}

function watchTheme(): () => void {
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  applyTheme(query.matches);
  const refresh = () => applyTheme(query.matches);
  query.addEventListener('change', refresh);
  const unsubscribe = window.electronAPI?.events?.onNativeAppearanceUpdated?.(({ prefersDark }) => applyTheme(prefersDark));
  const unsubscribeCustom = subscribeCustomTheme(refresh);
  return () => {
    query.removeEventListener('change', refresh);
    unsubscribe?.();
    unsubscribeCustom();
  };
}

/** Reports the round's outer box (plus the open menu, plus shadow room) whenever it changes. */
function useReportSize(rootRef: React.RefObject<HTMLDivElement | null>, report: boolean): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !report) return;
    let last = '';
    const measure = () => {
      const boxes = Array.from(root.querySelectorAll('[data-testid="notify-card"], [data-testid="notify-round"], [data-notify-menu]'))
        .map((element) => element.getBoundingClientRect());
      if (boxes.length === 0) return;
      const left = Math.min(...boxes.map((box) => box.left));
      const top = Math.min(...boxes.map((box) => box.top));
      const right = Math.max(...boxes.map((box) => box.right));
      const bottom = Math.max(...boxes.map((box) => box.bottom));
      const size = {
        width: Math.ceil(right - left + SHADOW_PADDING * 2),
        height: Math.ceil(bottom - top + SHADOW_PADDING * 2),
      };
      const key = `${size.width}x${size.height}`;
      if (key === last) return;
      last = key;
      window.electronAPI.notify.resizeWindow(size);
    };
    const resizeObserver = new ResizeObserver(measure);
    const observeAll = () => {
      resizeObserver.disconnect();
      resizeObserver.observe(root);
      root.querySelectorAll('[data-testid="notify-card"], [data-testid="notify-round"], [data-notify-menu]')
        .forEach((element) => resizeObserver.observe(element));
    };
    const mutationObserver = new MutationObserver(() => {
      observeAll();
      measure();
    });
    mutationObserver.observe(root, { childList: true, subtree: true });
    observeAll();
    measure();
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [rootRef, report]);
}

/**
 * Dismiss (or an answer) removes the card that held the focus: it goes to the card shown next,
 * else to the window, never to the page's body.
 */
function useFocusAfterCard(rootRef: React.RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let held: Element | null = null;
    const focusIn = (event: FocusEvent) => { held = event.target instanceof Element ? event.target : null; };
    const observer = new MutationObserver(() => {
      if (!held || held.isConnected) return;
      held = null;
      const active = document.activeElement;
      if (active && active !== document.body) return;
      // The card shown next, whatever it is; the window only when none is left.
      (root.querySelector<HTMLElement>(CARD_FOCUS_TARGET) ?? root).focus();
    });
    root.addEventListener('focusin', focusIn);
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      root.removeEventListener('focusin', focusIn);
      observer.disconnect();
    };
  }, [rootRef]);
}

export function NotifyWindow({ view, startId }: { view: 'shelf' | 'round'; startId?: string }) {
  const snapshot = useNotifyStore((state) => state.snapshot);
  const rootRef = useRef<HTMLDivElement>(null);
  // Before the first paint, so the card never shows in the wrong theme.
  useLayoutEffect(() => watchTheme(), []);
  useEffect(() => subscribeNotify(), []);
  useReportSize(rootRef, view === 'round');
  useFocusAfterCard(rootRef);

  if (view === 'shelf') {
    return (
      <div ref={rootRef} tabIndex={-1} data-testid="notify-window" className="fixed inset-0 outline-none">
        <DictationLayer transport={POPUP_DICTATION} />
        {snapshot && <NotifyShelf snapshot={snapshot} />}
      </div>
    );
  }
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-testid="notify-window"
      style={{ padding: SHADOW_PADDING }}
      // Cards keep their natural height so the window can grow to fit them instead of clipping.
      className="fixed inset-0 flex flex-col items-center justify-start outline-none [&>*]:shrink-0"
    >
      <DictationLayer transport={POPUP_DICTATION} />
      {snapshot && <NotifyRound snapshot={snapshot} startId={startId} onCommand={sendNotify} />}
    </div>
  );
}
