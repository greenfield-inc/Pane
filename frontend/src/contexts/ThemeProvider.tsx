import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_APPEARANCE,
  isThemeChoice,
  normalizeAppearance,
  resolveAppearanceTheme,
  themeBase,
  type AppearanceConfig,
  type ThemeChoice,
} from '../../../shared/types/appearance';
import { windowBaseFor } from '../../../shared/theme/themeCatalog';
import { CUSTOM_THEME_CLASS, CUSTOM_THEME_ID, paletteForChoice, themeChoiceClasses } from '../../../shared/types/customTheme';
import { applyCustomThemeStyles, useCustomThemeState } from '../utils/customTheme';
import { useConfigStore } from '../stores/configStore';
import { readAppearanceCache, readLegacyThemeAsFixed, writeAppearanceCache } from '../utils/appearanceCache';
import { isWindowControlsOverlayEnabled, readThemeTokenHex, readTitleBarOverlayColors } from '../utils/titleBarOverlay';
import { isLaunchIntroPlaying } from '../launchIntro/launchIntroState';
import { THEME_CLASSES, ThemeContext, type ThemeContextType } from './themeContextValue';

const ALL_THEME_CLASSES = [...new Set([...Object.values(THEME_CLASSES).flat(), CUSTOM_THEME_CLASS])];
const mediaQuery = (): MediaQueryList => window.matchMedia('(prefers-color-scheme: dark)');
const initialAppearance = (): AppearanceConfig =>
  window.electronAPI?.appearanceSnapshot
  ?? readAppearanceCache()
  ?? readLegacyThemeAsFixed()
  ?? DEFAULT_APPEARANCE;

function validatePatch(patch: Partial<AppearanceConfig>): void {
  if (patch.theme !== undefined && !isThemeChoice(patch.theme)) throw new Error('theme must be a valid palette');
  if (patch.systemLightTheme !== undefined && !isThemeChoice(patch.systemLightTheme)) {
    throw new Error('systemLightTheme must be a valid palette');
  }
  if (patch.systemDarkTheme !== undefined && !isThemeChoice(patch.systemDarkTheme)) {
    throw new Error('systemDarkTheme must be a valid palette');
  }
}

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { config, updateConfig } = useConfigStore();
  const [appearance, setAppearanceState] = useState<AppearanceConfig>(initialAppearance);
  const appearanceRef = useRef(appearance);
  const deferConfigAppearanceSyncRef = useRef(false);
  const [prefersDark, setPrefersDark] = useState(() => mediaQuery().matches);
  const [highContrast, setHighContrast] = useState(() => localStorage.getItem('high-contrast') === 'true');
  const [reduceTransparency, setReduceTransparency] = useState(() => localStorage.getItem('reduce-transparency') === 'true');
  const customTheme = useCustomThemeState();
  const themeChoice = resolveAppearanceTheme(appearance, prefersDark);
  const slotDefault = appearance.appearanceMode === 'system' && prefersDark ? DEFAULT_APPEARANCE.systemDarkTheme : DEFAULT_APPEARANCE.systemLightTheme;
  // Custom shows as its base palette, so everything that reads `theme` keeps working; the revision changes with its contents.
  const resolvedTheme = paletteForChoice(themeChoice, customTheme.base, slotDefault);
  const shownCustomTheme = themeChoice === CUSTOM_THEME_ID ? customTheme.theme : null;
  const themeRevision = useMemo(() => `${resolvedTheme}:${shownCustomTheme ? JSON.stringify(shownCustomTheme) : ''}`, [resolvedTheme, shownCustomTheme]);
  const themeClasses = themeChoiceClasses(themeChoice, customTheme.base, slotDefault).join(' ');
  const activeSystemSlot = appearance.appearanceMode === 'system' ? (prefersDark ? 'dark' : 'light') : undefined;
  const configAppearanceMode = config?.appearanceMode;
  const configTheme = config?.theme;
  const configSystemLightTheme = config?.systemLightTheme;
  const configSystemDarkTheme = config?.systemDarkTheme;
  const hasConfig = config !== null;
  const configAppearance = useMemo(() => hasConfig ? {
    appearanceMode: configAppearanceMode,
    theme: configTheme,
    systemLightTheme: configSystemLightTheme,
    systemDarkTheme: configSystemDarkTheme,
  } : undefined, [hasConfig, configAppearanceMode, configTheme, configSystemLightTheme, configSystemDarkTheme]);

  useEffect(() => { appearanceRef.current = appearance; }, [appearance]);

  useEffect(() => {
    const query = mediaQuery();
    const refresh = (): void => {
      if (appearanceRef.current.appearanceMode === 'system') setPrefersDark(query.matches);
    };
    query.addEventListener('change', refresh);
    const unsubscribe = window.electronAPI?.events.onNativeAppearanceUpdated(({ prefersDark: next }) => {
      if (appearanceRef.current.appearanceMode === 'system') setPrefersDark(next);
    });
    return () => {
      query.removeEventListener('change', refresh);
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (!configAppearance || deferConfigAppearanceSyncRef.current) return;
    const normalized = normalizeAppearance(configAppearance).appearance;
    setAppearanceState(normalized);
    writeAppearanceCache(normalized);
  }, [configAppearance]);

  useEffect(() => {
    if (config?.highContrast !== undefined) {
      setHighContrast(config.highContrast);
      localStorage.setItem('high-contrast', String(config.highContrast));
    }
  }, [config?.highContrast]);

  useEffect(() => {
    if (config?.reduceTransparency !== undefined) {
      setReduceTransparency(config.reduceTransparency);
      localStorage.setItem('reduce-transparency', String(config.reduceTransparency));
    }
  }, [config?.reduceTransparency]);

  // Layout effect (not passive): descendants read the stamped classes and color-scheme via
  // getComputedStyle in their own effects (terminal palette, log ANSI colours), while the
  // passive background-colour and overlay-colour readers need current tokens; a passive
  // effect here would leave them one theme behind.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const body = document.body;
    root.classList.remove(...ALL_THEME_CLASSES);
    body.classList.remove(...ALL_THEME_CLASSES);
    root.classList.add(...themeClasses.split(' '));
    body.classList.add(...themeClasses.split(' '));
    root.style.colorScheme = themeBase(resolvedTheme);
    // In the same effect as the classes, so no frame pairs one theme with the other's base.
    root.setAttribute('data-pane-base', windowBaseFor(resolvedTheme));
    root.classList.toggle('high-contrast', highContrast);
    body.classList.toggle('high-contrast', highContrast);
    // Floating glass turns solid (index.css, "Floating glass"); the system setting does the same through a media query.
    root.classList.toggle('reduce-transparency', reduceTransparency);
    applyCustomThemeStyles(shownCustomTheme);
  }, [themeClasses, resolvedTheme, shownCustomTheme, highContrast, reduceTransparency]);

  useEffect(() => {
    const color = readThemeTokenHex('--color-bg-primary');
    if (!color) return;
    void window.electronAPI?.setBackgroundColor({ theme: themeChoice, color })
      .then((response) => {
        if (!response.success) {
          console.error('Failed to apply window background colour:', response.error);
        }
      })
      .catch((error) => {
        console.error('Failed to apply window background colour:', error);
      });
  }, [themeChoice, themeRevision, highContrast]);

  useEffect(() => {
    if (!isWindowControlsOverlayEnabled()) return;
    // The launch animation wears its own dark plate and hands back the theme's when it leaves.
    if (isLaunchIntroPlaying()) return;
    const colors = readTitleBarOverlayColors();
    if (!colors) return;
    void window.electronAPI?.setTitleBarOverlay(colors)
      .then((response) => {
        if (!response.success) {
          console.error('Failed to apply title bar overlay colors:', response.error);
        }
      })
      .catch((error) => {
        console.error('Failed to apply title bar overlay colors:', error);
      });
  }, [themeRevision, highContrast]);

  const setAppearance = useCallback(async (patch: Partial<AppearanceConfig>): Promise<void> => {
    validatePatch(patch);
    const previous = appearanceRef.current;
    const next = { ...previous, ...patch };
    const switchingToSystem = previous.appearanceMode === 'fixed' && patch.appearanceMode === 'system';
    deferConfigAppearanceSyncRef.current = switchingToSystem;
    if (!switchingToSystem) {
      appearanceRef.current = next;
      setAppearanceState(next);
      writeAppearanceCache(next);
    }
    try {
      await updateConfig(patch);
      if (switchingToSystem) {
        await new Promise<void>((resolve) => {
          const query = mediaQuery();
          const finish = (): void => {
            query.removeEventListener('change', finish);
            unsubscribeNative?.();
            window.clearTimeout(timeout);
            resolve();
          };
          query.addEventListener('change', finish);
          const unsubscribeNative = window.electronAPI?.events.onNativeAppearanceUpdated(finish);
          const timeout = window.setTimeout(finish, 250);
        });
        setPrefersDark(mediaQuery().matches);
        appearanceRef.current = next;
        setAppearanceState(next);
        writeAppearanceCache(next);
        deferConfigAppearanceSyncRef.current = false;
      }
    } catch (error) {
      deferConfigAppearanceSyncRef.current = false;
      appearanceRef.current = previous;
      setAppearanceState(previous);
      writeAppearanceCache(previous);
      throw error;
    }
  }, [updateConfig]);

  const setTheme = useCallback((theme: ThemeChoice): Promise<void> => {
    if (appearanceRef.current.appearanceMode === 'fixed') return setAppearance({ theme });
    return setAppearance(prefersDark ? { systemDarkTheme: theme } : { systemLightTheme: theme });
  }, [prefersDark, setAppearance]);

  const value = useMemo((): ThemeContextType => ({
    theme: resolvedTheme, themeChoice, themeRevision, customTheme, appearance, prefersDark, activeSystemSlot,
    setTheme, setAppearance, highContrast,
  }), [resolvedTheme, themeChoice, themeRevision, customTheme, appearance, prefersDark, activeSystemSlot, setTheme, setAppearance, highContrast]);

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
};
